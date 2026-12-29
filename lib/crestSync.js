/* SPDX-License-Identifier: GPL-3.0-or-later
 * lib/crestSync.js — Lossless OKLCH synchronization for Crest custom folder icons.
 *
 * Crest assigns custom folder icons via GIO `metadata::custom-icon` pointing to
 * `~/.local/share/crest/icons/<hash>.svg`, which bypasses GTK icon-theme lookup.
 *
 * For every default-blue Adwaita SVG in `~/.local/share/crest/icons/`, this module:
 *   1. Saves a pristine backup in `~/.local/share/accent-folders/crest-originals/`.
 *   2. Recolors from the pristine backup (never from an already-tinted file) so
 *      there is zero color drift across repeated accent switches.
 *   3. Leaves intentionally custom-colored Crest icons (red/green/orange, etc.)
 *      completely untouched.
 *   4. Restores the exact original blue SVGs whenever syncing is paused, disabled,
 *      or switched back to blue (with use-base-for-blue enabled).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    buildAccentPalette,
    hasAdwaitaFolderBlues,
    recolorSvg,
} from './colorMath.js';
import { isValidAccent } from './themePlan.js';

const DECODER = new TextDecoder('utf-8');
const ENCODER = new TextEncoder();

export function getDefaultCrestIconsDir() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'crest', 'icons']);
}

export function getDefaultCrestOriginalsDir() {
    return GLib.build_filenamev([
        GLib.get_user_data_dir(),
        'accent-folders',
        'crest-originals',
    ]);
}

function ensureDir(path) {
    if (GLib.mkdir_with_parents(path, 0o755) !== 0)
        throw new Error(`Failed to create directory: ${path}`);
}

function listSvgFiles(dirPath) {
    const dir = Gio.File.new_for_path(dirPath);
    if (!dir.query_exists(null))
        return null;

    const names = [];
    const enumerator = dir.enumerate_children(
        'standard::name,standard::type',
        Gio.FileQueryInfoFlags.NONE,
        null
    );
    try {
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            const name = info.get_name();
            if (name.endsWith('.svg') && info.get_file_type() === Gio.FileType.REGULAR)
                names.push(name);
        }
    } finally {
        enumerator.close(null);
    }
    return names.sort();
}

function readTextFile(path) {
    const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
    return DECODER.decode(bytes);
}

function writeTextFile(path, text) {
    Gio.File.new_for_path(path).replace_contents(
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
        // Ignore if already removed
    }
}

/**
 * Inspect the user's Crest icons directory without modifying any files.
 *
 * @param {{ crestDir?: string, originalsDir?: string }} [options]
 * @returns {{ available: boolean, total: number, tracked: number, customColored: number }}
 */
export function inspectCrestIcons({
    crestDir = getDefaultCrestIconsDir(),
    originalsDir = getDefaultCrestOriginalsDir(),
} = {}) {
    const crestFiles = listSvgFiles(crestDir);
    if (crestFiles === null)
        return { available: false, total: 0, tracked: 0, customColored: 0 };

    const backups = new Set(listSvgFiles(originalsDir) ?? []);
    let tracked = 0;

    for (const name of crestFiles) {
        if (backups.has(name)) {
            tracked++;
            continue;
        }
        try {
            const svg = readTextFile(GLib.build_filenamev([crestDir, name]));
            if (hasAdwaitaFolderBlues(svg))
                tracked++;
        } catch (_e) {
            // Skip unreadable file
        }
    }

    return {
        available: crestFiles.length > 0,
        total: crestFiles.length,
        tracked,
        customColored: Math.max(0, crestFiles.length - tracked),
    };
}

/**
 * Synchronize all default-blue Crest icons in `crestDir` toward `accent` (or
 * restore pristine blue originals when disabled / blue-base).
 *
 * @param {{
 *   accent: string,
 *   enabled: boolean,
 *   useBaseForBlue?: boolean,
 *   crestDir?: string,
 *   originalsDir?: string,
 * }} options
 * @returns {{
 *   available: boolean,
 *   total: number,
 *   tracked: number,
 *   updated: number,
 *   restored: number,
 * }}
 */
export function syncCrestIcons({
    accent,
    enabled,
    useBaseForBlue = true,
    crestDir = getDefaultCrestIconsDir(),
    originalsDir = getDefaultCrestOriginalsDir(),
}) {
    const crestFiles = listSvgFiles(crestDir);
    if (crestFiles === null) {
        return {
            available: false,
            total: 0,
            tracked: 0,
            updated: 0,
            restored: 0,
        };
    }

    const crestSet = new Set(crestFiles);
    const existingBackups = listSvgFiles(originalsDir) ?? [];

    // Prune orphan backups for Crest icons that were deleted by the user.
    for (const backupName of existingBackups) {
        if (!crestSet.has(backupName))
            deleteIfExists(GLib.build_filenamev([originalsDir, backupName]));
    }

    const trackedFiles = [];
    let originalsDirCreated = false;

    for (const name of crestFiles) {
        const crestPath = GLib.build_filenamev([crestDir, name]);
        const backupPath = GLib.build_filenamev([originalsDir, name]);

        if (GLib.file_test(backupPath, GLib.FileTest.IS_REGULAR)) {
            trackedFiles.push(name);
            continue;
        }

        let currentSvg;
        try {
            currentSvg = readTextFile(crestPath);
        } catch (_e) {
            continue;
        }

        if (!hasAdwaitaFolderBlues(currentSvg))
            continue;

        if (!originalsDirCreated) {
            ensureDir(originalsDir);
            originalsDirCreated = true;
        }
        writeTextFile(backupPath, currentSvg);
        trackedFiles.push(name);
    }

    const shouldRestore = !enabled || !isValidAccent(accent) ||
        (accent === 'blue' && useBaseForBlue);
    const palette = shouldRestore ? null : buildAccentPalette(accent);

    let updated = 0;
    let restored = 0;

    for (const name of trackedFiles) {
        const crestPath = GLib.build_filenamev([crestDir, name]);
        const backupPath = GLib.build_filenamev([originalsDir, name]);

        let originalSvg;
        let currentSvg;
        try {
            originalSvg = readTextFile(backupPath);
            currentSvg = readTextFile(crestPath);
        } catch (_e) {
            continue;
        }

        const desiredSvg = shouldRestore
            ? originalSvg
            : recolorSvg(originalSvg, palette);

        if (currentSvg !== desiredSvg) {
            writeTextFile(crestPath, desiredSvg);
            updated++;
            if (shouldRestore)
                restored++;
        }
    }

    return {
        available: crestFiles.length > 0,
        total: crestFiles.length,
        tracked: trackedFiles.length,
        updated,
        restored,
    };
}

/**
 * Restore all tracked Crest icons to their pristine blue originals.
 *
 * @param {{ crestDir?: string, originalsDir?: string }} [options]
 * @returns {number} Number of icons restored.
 */
export function restoreCrestIcons({
    crestDir = getDefaultCrestIconsDir(),
    originalsDir = getDefaultCrestOriginalsDir(),
} = {}) {
    const res = syncCrestIcons({
        accent: 'blue',
        enabled: false,
        useBaseForBlue: true,
        crestDir,
        originalsDir,
    });
    return res.restored;
}
