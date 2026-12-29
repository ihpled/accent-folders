/* SPDX-License-Identifier: GPL-3.0-or-later
 * lib/themePlan.js — Pure planning helpers for Accent Folders micro-themes.
 *
 * Zero GI dependencies so all naming, inheritance, index.theme formatting,
 * and icon-theme resolution rules are directly testable with `node --test`.
 */

import { ACCENT_COLORS } from './colorMath.js';

export const THEME_PREFIX = 'Adwaita-Accent-';
export const DEFAULT_BASE_THEME = 'Adwaita';
export const GENERATOR_VERSION = 1;

// Canonical Adwaita scalable folder icons (all 14 in scalable/places + folder-open in scalable/status).
export const PLACES_FOLDER_ICONS = Object.freeze([
    'folder.svg',
    'folder-documents.svg',
    'folder-download.svg',
    'folder-drag-accept.svg',
    'folder-music.svg',
    'folder-pictures.svg',
    'folder-projects.svg',
    'folder-publicshare.svg',
    'folder-remote.svg',
    'folder-templates.svg',
    'folder-videos.svg',
    'user-bookmarks.svg',
    'user-desktop.svg',
    'user-home.svg',
]);

export const STATUS_FOLDER_ICONS = Object.freeze([
    'folder-open.svg',
]);

const ACCENT_SET = new Set(ACCENT_COLORS);

const ACCENT_DISPLAY_NAMES = Object.freeze({
    blue: 'Blue',
    teal: 'Teal',
    green: 'Green',
    yellow: 'Yellow',
    orange: 'Orange',
    red: 'Red',
    pink: 'Pink',
    purple: 'Purple',
    slate: 'Slate',
});

/**
 * Return true if the accent name is one of the 9 official GNOME accent colors.
 *
 * @param {string} accent
 * @returns {boolean}
 */
export function isValidAccent(accent) {
    return typeof accent === 'string' && ACCENT_SET.has(accent);
}

/**
 * Return true if `themeName` is a micro-theme created and managed by Accent Folders.
 *
 * @param {string} themeName
 * @returns {boolean}
 */
export function isManagedTheme(themeName) {
    if (typeof themeName !== 'string' || !themeName.startsWith(THEME_PREFIX))
        return false;
    const suffix = themeName.slice(THEME_PREFIX.length);
    return ACCENT_SET.has(suffix);
}

/**
 * Build the micro-theme directory/theme name for a GNOME accent color.
 *
 * @param {string} accent
 * @returns {string}
 */
export function themeNameForAccent(accent) {
    if (!isValidAccent(accent))
        throw new Error(`Invalid accent color: ${accent}`);
    return `${THEME_PREFIX}${accent}`;
}

/**
 * Sanitize a candidate base icon theme name so it is never empty or recursive.
 *
 * @param {string} themeName
 * @returns {string}
 */
export function sanitizeBaseTheme(themeName) {
    const trimmed = typeof themeName === 'string' ? themeName.trim() : '';
    if (!trimmed || isManagedTheme(trimmed))
        return DEFAULT_BASE_THEME;
    return trimmed;
}

/**
 * Build a deduplicated freedesktop Inherits chain starting with `baseTheme` and
 * ending with Adwaita, AdwaitaLegacy, hicolor. This preserves local user overrides
 * under ~/.local/share/icons/<baseTheme>/ (such as google-drive.svg in Adwaita).
 *
 * @param {string} baseTheme
 * @returns {string}
 */
export function buildInheritsList(baseTheme) {
    const cleanBase = sanitizeBaseTheme(baseTheme);
    const ordered = [cleanBase, 'Adwaita', 'AdwaitaLegacy', 'hicolor'];
    const seen = new Set();
    const result = [];
    for (const entry of ordered) {
        if (entry && !seen.has(entry)) {
            seen.add(entry);
            result.push(entry);
        }
    }
    return result.join(',');
}

/**
 * Render the `index.theme` file for a generated micro-theme.
 * Declares MinSize=16 on scalable/places and scalable/status so GTK4 / Nautilus
 * uses the recolored SVGs even at 16px (list view) instead of parent 16x16 PNGs.
 *
 * @param {{ accent: string, baseTheme?: string }} options
 * @returns {string}
 */
export function buildIndexTheme({ accent, baseTheme = DEFAULT_BASE_THEME }) {
    if (!isValidAccent(accent))
        throw new Error(`Invalid accent color: ${accent}`);

    const displayName = ACCENT_DISPLAY_NAMES[accent] ?? accent;
    const inherits = buildInheritsList(baseTheme);

    return [
        '[Icon Theme]',
        `Name=Adwaita Accent (${displayName})`,
        `Comment=Adwaita folder icons tinted to GNOME ${accent} accent (managed by Accent Folders)`,
        'Example=folder',
        `Inherits=${inherits}`,
        'Hidden=true',
        '',
        'Directories=scalable/places,scalable/status',
        '',
        '[scalable/places]',
        'Context=Places',
        'Size=128',
        'MinSize=16',
        'MaxSize=512',
        'Type=Scalable',
        '',
        '[scalable/status]',
        'Context=Status',
        'Size=128',
        'MinSize=16',
        'MaxSize=512',
        'Type=Scalable',
        '',
    ].join('\n');
}

/**
 * Decide which icon-theme name should be active given extension settings and
 * the current GNOME accent color.
 *
 * @param {{
 *   enabled: boolean,
 *   accent: string,
 *   baseTheme: string,
 *   useBaseForBlue?: boolean,
 * }} state
 * @returns {string}
 */
export function resolveTargetIconTheme({
    enabled,
    accent,
    baseTheme,
    useBaseForBlue = true,
}) {
    const cleanBase = sanitizeBaseTheme(baseTheme);
    if (!enabled)
        return cleanBase;

    if (!isValidAccent(accent))
        return cleanBase;

    if (accent === 'blue' && useBaseForBlue)
        return cleanBase;

    return themeNameForAccent(accent);
}

/**
 * Decide whether `disable()` should revert `icon-theme` and Crest SVGs back to
 * the original blue base theme.
 *
 * Temporary disables triggered by locking the screen (`unlock-dialog`), session
 * shutdown/logout, or GNOME Shell's extension-order rebase must keep the active
 * accent theme intact so unlocking or logging back in never flashes blue folders.
 *
 * @param {{
 *   isLocked?: boolean,
 *   currentMode?: string,
 *   isShuttingDown?: boolean,
 *   isRebasing?: boolean,
 * }} [context]
 * @returns {boolean}
 */
export function shouldRestoreOnDisable({
    isLocked = false,
    currentMode = 'user',
    isShuttingDown = false,
    isRebasing = false,
} = {}) {
    if (isLocked || currentMode === 'unlock-dialog')
        return false;

    if (isShuttingDown || isRebasing)
        return false;

    return true;
}

/**
 * Compute a deterministic signature string identifying the current generated output.
 *
 * @param {{ baseTheme: string, sourceFingerprint: string }} params
 * @returns {string}
 */
export function computeSignature({ baseTheme, sourceFingerprint }) {
    return `v${GENERATOR_VERSION}|base=${sanitizeBaseTheme(baseTheme)}|src=${sourceFingerprint}`;
}
