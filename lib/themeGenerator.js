/* SPDX-License-Identifier: GPL-3.0-or-later
 * lib/themeGenerator.js — Filesystem generator for Adwaita-Accent-* micro-themes.
 *
 * Reads the real Adwaita scalable folder SVGs installed on the host, recolors
 * their 5 blue hex stops in OKLCH for all 9 official GNOME accent colors, and
 * writes lightweight icon themes into ~/.local/share/icons/Adwaita-Accent-<color>/.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { ACCENT_COLORS, buildAccentPalette, recolorSvg } from './colorMath.js';
import {
    PLACES_FOLDER_ICONS,
    STATUS_FOLDER_ICONS,
    buildIndexTheme,
    computeSignature,
    sanitizeBaseTheme,
    themeNameForAccent,
} from './themePlan.js';

export const DEFAULT_ADWAITA_DIR = '/usr/share/icons/Adwaita';

const DECODER = new TextDecoder('utf-8');
const ENCODER = new TextEncoder();

/**
 * Return the user's XDG icon directory (~/.local/share/icons).
 *
 * @returns {string}
 */
export function getUserIconsDir() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'icons']);
}

function ensureDir(path) {
    if (GLib.mkdir_with_parents(path, 0o755) !== 0)
        throw new Error(`Failed to create directory: ${path}`);
}

function readTextFile(path) {
    const file = Gio.File.new_for_path(path);
    const [, bytes] = file.load_contents(null);
    return DECODER.decode(bytes);
}

function writeTextFile(path, text) {
    const file = Gio.File.new_for_path(path);
    file.replace_contents(
        ENCODER.encode(text),
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION,
        null
    );
}

function deleteIfExists(path) {
    const file = Gio.File.new_for_path(path);
    if (!file.query_exists(null))
        return;
    try {
        file.delete(null);
    } catch (_e) {
        // Ignore race if already removed
    }
}

function removeDirectoryRecursive(path) {
    const dir = Gio.File.new_for_path(path);
    if (!dir.query_exists(null))
        return false;

    const info = dir.query_info(
        'standard::type',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        null
    );

    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        const enumerator = dir.enumerate_children(
            'standard::name,standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null
        );
        try {
            let childInfo;
            while ((childInfo = enumerator.next_file(null)) !== null) {
                const childPath = GLib.build_filenamev([path, childInfo.get_name()]);
                removeDirectoryRecursive(childPath);
            }
        } finally {
            enumerator.close(null);
        }
    }

    dir.delete(null);
    return true;
}

/**
 * Discover all scalable folder SVGs present in the Adwaita source directory.
 * Always includes any `folder*.svg` in scalable/places plus user-home, user-desktop,
 * and user-bookmarks, as well as scalable/status/folder-open.svg.
 *
 * @param {string} sourceDir
 * @returns {{ places: string[], status: string[] }}
 */
export function discoverSourceIcons(sourceDir = DEFAULT_ADWAITA_DIR) {
    const placesSet = new Set();
    const placesDirPath = GLib.build_filenamev([sourceDir, 'scalable', 'places']);
    const placesDir = Gio.File.new_for_path(placesDirPath);

    if (placesDir.query_exists(null)) {
        const enumerator = placesDir.enumerate_children(
            'standard::name',
            Gio.FileQueryInfoFlags.NONE,
            null
        );
        try {
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (name.startsWith('folder') && name.endsWith('.svg'))
                    placesSet.add(name);
            }
        } finally {
            enumerator.close(null);
        }
    }

    for (const canonical of PLACES_FOLDER_ICONS) {
        const fullPath = GLib.build_filenamev([placesDirPath, canonical]);
        if (GLib.file_test(fullPath, GLib.FileTest.EXISTS))
            placesSet.add(canonical);
    }

    const status = [];
    const statusDirPath = GLib.build_filenamev([sourceDir, 'scalable', 'status']);
    for (const name of STATUS_FOLDER_ICONS) {
        const fullPath = GLib.build_filenamev([statusDirPath, name]);
        if (GLib.file_test(fullPath, GLib.FileTest.EXISTS))
            status.push(name);
    }

    return {
        places: Array.from(placesSet).sort(),
        status: status.sort(),
    };
}

/**
 * Build a lightweight fingerprint of source SVG paths, sizes, and modification times
 * so upstream Adwaita package updates automatically trigger regeneration.
 *
 * @param {string} sourceDir
 * @param {{ places: string[], status: string[] }} [icons]
 * @returns {string}
 */
export function computeSourceFingerprint(sourceDir = DEFAULT_ADWAITA_DIR, icons = null) {
    const discovered = icons ?? discoverSourceIcons(sourceDir);
    const parts = [];

    const inspect = (subdir, name) => {
        const fullPath = GLib.build_filenamev([sourceDir, 'scalable', subdir, name]);
        try {
            const info = Gio.File.new_for_path(fullPath).query_info(
                'standard::size,time::modified',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            parts.push(
                `${subdir}/${name}:${info.get_size()}:${info.get_attribute_uint64('time::modified')}`
            );
        } catch (_e) {
            parts.push(`${subdir}/${name}:missing`);
        }
    };

    for (const name of discovered.places)
        inspect('places', name);
    for (const name of discovered.status)
        inspect('status', name);

    return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, parts.join('\n'), -1);
}

/**
 * Check whether all 9 micro-theme directories and their index.theme + folder.svg exist.
 *
 * @param {string} targetRoot
 * @returns {{ installed: number, total: number, missing: string[] }}
 */
export function inspectGeneratedThemes(targetRoot = getUserIconsDir()) {
    const missing = [];
    for (const accent of ACCENT_COLORS) {
        const themeDir = GLib.build_filenamev([targetRoot, themeNameForAccent(accent)]);
        const indexPath = GLib.build_filenamev([themeDir, 'index.theme']);
        const folderPath = GLib.build_filenamev([themeDir, 'scalable', 'places', 'folder.svg']);
        if (!GLib.file_test(indexPath, GLib.FileTest.IS_REGULAR) ||
            !GLib.file_test(folderPath, GLib.FileTest.IS_REGULAR))
            missing.push(accent);
    }
    return {
        installed: ACCENT_COLORS.length - missing.length,
        total: ACCENT_COLORS.length,
        missing,
    };
}

/**
 * Generate (or update) all 9 `Adwaita-Accent-<color>` micro-themes in `targetRoot`.
 * Skips disk writes when `force` is false, all 9 themes already exist, and the
 * computed signature matches `currentSignature`.
 *
 * @param {{
 *   baseTheme?: string,
 *   sourceDir?: string,
 *   targetRoot?: string,
 *   force?: boolean,
 *   currentSignature?: string,
 * }} [options]
 * @returns {{
 *   generated: boolean,
 *   signature: string,
 *   themeCount: number,
 *   iconCount: number,
 * }}
 */
export function ensureThemesGenerated({
    baseTheme = 'Adwaita',
    sourceDir = DEFAULT_ADWAITA_DIR,
    targetRoot = getUserIconsDir(),
    force = false,
    currentSignature = '',
} = {}) {
    const cleanBase = sanitizeBaseTheme(baseTheme);
    const icons = discoverSourceIcons(sourceDir);
    const totalIconsPerTheme = icons.places.length + icons.status.length;

    if (totalIconsPerTheme === 0)
        throw new Error(`No Adwaita folder SVGs found in ${sourceDir}`);

    const sourceFingerprint = computeSourceFingerprint(sourceDir, icons);
    const signature = computeSignature({ baseTheme: cleanBase, sourceFingerprint });

    if (!force && currentSignature === signature) {
        const status = inspectGeneratedThemes(targetRoot);
        if (status.missing.length === 0) {
            return {
                generated: false,
                signature,
                themeCount: ACCENT_COLORS.length,
                iconCount: totalIconsPerTheme,
            };
        }
    }

    // Read every source SVG once into memory before generating all 9 themes.
    const placesSources = icons.places.map(name => ({
        name,
        svg: readTextFile(GLib.build_filenamev([sourceDir, 'scalable', 'places', name])),
    }));
    const statusSources = icons.status.map(name => ({
        name,
        svg: readTextFile(GLib.build_filenamev([sourceDir, 'scalable', 'status', name])),
    }));

    ensureDir(targetRoot);

    for (const accent of ACCENT_COLORS) {
        const themeName = themeNameForAccent(accent);
        const themeDir = GLib.build_filenamev([targetRoot, themeName]);
        const placesOutDir = GLib.build_filenamev([themeDir, 'scalable', 'places']);
        const statusOutDir = GLib.build_filenamev([themeDir, 'scalable', 'status']);

        ensureDir(placesOutDir);
        ensureDir(statusOutDir);

        // Remove any stale icon-theme.cache so GTK always reads the freshly written SVGs.
        deleteIfExists(GLib.build_filenamev([themeDir, 'icon-theme.cache']));

        const indexContent = buildIndexTheme({ accent, baseTheme: cleanBase });
        writeTextFile(GLib.build_filenamev([themeDir, 'index.theme']), indexContent);

        const palette = buildAccentPalette(accent);

        for (const { name, svg } of placesSources)
            writeTextFile(GLib.build_filenamev([placesOutDir, name]), recolorSvg(svg, palette));

        for (const { name, svg } of statusSources)
            writeTextFile(GLib.build_filenamev([statusOutDir, name]), recolorSvg(svg, palette));
    }

    return {
        generated: true,
        signature,
        themeCount: ACCENT_COLORS.length,
        iconCount: totalIconsPerTheme,
    };
}

/**
 * Remove all 9 `Adwaita-Accent-*` micro-theme directories from `targetRoot`.
 *
 * @param {string} [targetRoot]
 * @returns {number} Number of theme directories removed.
 */
export function removeGeneratedThemes(targetRoot = getUserIconsDir()) {
    let removed = 0;
    for (const accent of ACCENT_COLORS) {
        const themeDir = GLib.build_filenamev([targetRoot, themeNameForAccent(accent)]);
        if (removeDirectoryRecursive(themeDir))
            removed++;
    }
    return removed;
}
