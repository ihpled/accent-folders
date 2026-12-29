/* SPDX-License-Identifier: GPL-3.0-or-later
 * lib/colorMath.js — Perceptual OKLCH color math and SVG recoloring for Adwaita folders.
 *
 * Pure ES module with zero GI dependencies so it runs identically inside GNOME Shell
 * (GJS) and Node.js unit tests.
 */

export const ACCENT_COLORS = Object.freeze([
    'blue',
    'teal',
    'green',
    'yellow',
    'orange',
    'red',
    'pink',
    'purple',
    'slate',
]);

// Official GNOME Libadwaita Adw.AccentColor sRGB values (verified via Adw.AccentColor.*.to_rgba()).
export const ADW_ACCENT_HEX = Object.freeze({
    blue: '#3584e4',
    teal: '#2190a4',
    green: '#3a944a',
    yellow: '#c88800',
    orange: '#ed5b00',
    red: '#e62d42',
    pink: '#d56199',
    purple: '#9141ac',
    slate: '#6f8396',
});

// The 5 blue hex stops shared by all Adwaita scalable folder icons:
//   #438de6 — back tab & front emblem glyph
//   #62a0ea — body gradient base
//   #a4caee — front flap
//   #afd4ff — left specular highlight
//   #c0d5ea — right specular highlight
export const ADWAITA_FOLDER_BLUES = Object.freeze([
    '#438de6',
    '#62a0ea',
    '#a4caee',
    '#afd4ff',
    '#c0d5ea',
]);

const FOLDER_BLUE_REGEX = /#(?:438de6|62a0ea|a4caee|afd4ff|c0d5ea)(?![0-9a-fA-F])/gi;

/**
 * Return true if `svgContent` uses the core Adwaita default-blue folder stops
 * (#438de6, #62a0ea, #a4caee). Used to distinguish default-blue Adwaita/Crest
 * folders from intentionally custom-colored folders (e.g. red/green/orange).
 *
 * @param {string} svgContent
 * @returns {boolean}
 */
export function hasAdwaitaFolderBlues(svgContent) {
    const lower = String(svgContent).toLowerCase();
    return (
        lower.includes('#438de6') &&
        lower.includes('#62a0ea') &&
        lower.includes('#a4caee')
    );
}

function srgbChannelToLinear(value255) {
    const c = value255 / 255.0;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(linear) {
    const c = Math.max(0.0, Math.min(1.0, linear));
    return c <= 0.0031308
        ? 12.92 * c
        : 1.055 * Math.pow(c, 1.0 / 2.4) - 0.055;
}

/**
 * Parse a #RRGGBB hex string into [r, g, b] integers (0–255).
 *
 * @param {string} hex
 * @returns {[number, number, number]}
 */
export function hexToRgb(hex) {
    const clean = String(hex).trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean))
        throw new Error(`Invalid hex color: ${hex}`);
    return [
        parseInt(clean.slice(0, 2), 16),
        parseInt(clean.slice(2, 4), 16),
        parseInt(clean.slice(4, 6), 16),
    ];
}

/**
 * Format [r, g, b] integers (0–255) as lowercase #rrggbb.
 *
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {string}
 */
export function rgbToHex(r, g, b) {
    const toByte = v => Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, '0');
    return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

/**
 * Convert sRGB (0–255) to OKLCH { L, C, h } where L in [0,1], C >= 0, h in [0,360).
 * Uses Björn Ottosson's exact Oklab matrices.
 *
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {{ L: number, C: number, h: number }}
 */
export function rgbToOklch(r, g, b) {
    const rl = srgbChannelToLinear(r);
    const gl = srgbChannelToLinear(g);
    const bl = srgbChannelToLinear(b);

    const l = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl;
    const m = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl;
    const s = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl;

    const lCbrt = Math.cbrt(l);
    const mCbrt = Math.cbrt(m);
    const sCbrt = Math.cbrt(s);

    const L = 0.2104542553 * lCbrt + 0.7936177850 * mCbrt - 0.0040720468 * sCbrt;
    const a = 1.9779984951 * lCbrt - 2.4285922050 * mCbrt + 0.4505937099 * sCbrt;
    const bLab = 0.0259040371 * lCbrt + 0.7827717662 * mCbrt - 0.8086757660 * sCbrt;

    const C = Math.hypot(a, bLab);
    let h = Math.atan2(bLab, a) * (180.0 / Math.PI);
    if (h < 0)
        h += 360.0;

    return { L, C, h };
}

/**
 * Convert OKLCH { L, C, h } to linear sRGB [r, g, b] (may lie outside [0, 1]).
 *
 * @param {number} L
 * @param {number} C
 * @param {number} h
 * @returns {[number, number, number]}
 */
export function oklchToLinearRgb(L, C, h) {
    const rad = (h * Math.PI) / 180.0;
    const a = C * Math.cos(rad);
    const bLab = C * Math.sin(rad);

    const lCbrt = L + 0.3963377774 * a + 0.2158037573 * bLab;
    const mCbrt = L - 0.1055613458 * a - 0.0638541728 * bLab;
    const sCbrt = L - 0.0894841775 * a - 1.2914855480 * bLab;

    const l = lCbrt * lCbrt * lCbrt;
    const m = mCbrt * mCbrt * mCbrt;
    const s = sCbrt * sCbrt * sCbrt;

    return [
        +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ];
}

function isInLinearSrgbGamut(r, g, b) {
    const eps = 1e-6;
    return (
        r >= -eps && r <= 1.0 + eps &&
        g >= -eps && g <= 1.0 + eps &&
        b >= -eps && b <= 1.0 + eps
    );
}

/**
 * Convert OKLCH to an in-gamut #rrggbb hex string by reducing chroma via binary
 * search at fixed lightness and hue (preserving hue accuracy and shading contrast).
 *
 * @param {number} L
 * @param {number} C
 * @param {number} h
 * @returns {string}
 */
export function oklchToHexGamut(L, C, h) {
    const clampedL = Math.max(0.0, Math.min(1.0, L));
    let targetC = Math.max(0.0, C);

    let [r, g, b] = oklchToLinearRgb(clampedL, targetC, h);
    if (!isInLinearSrgbGamut(r, g, b)) {
        let lo = 0.0;
        let hi = targetC;
        for (let i = 0; i < 24; i++) {
            const mid = (lo + hi) * 0.5;
            const [mr, mg, mb] = oklchToLinearRgb(clampedL, mid, h);
            if (isInLinearSrgbGamut(mr, mg, mb))
                lo = mid;
            else
                hi = mid;
        }
        targetC = lo;
        [r, g, b] = oklchToLinearRgb(clampedL, targetC, h);
    }

    return rgbToHex(
        linearChannelToSrgb(r) * 255.0,
        linearChannelToSrgb(g) * 255.0,
        linearChannelToSrgb(b) * 255.0
    );
}

const _baseBlueOklch = rgbToOklch(...hexToRgb(ADW_ACCENT_HEX.blue));
const _sourceStopOklch = Object.fromEntries(
    ADWAITA_FOLDER_BLUES.map(hex => [hex, rgbToOklch(...hexToRgb(hex))])
);
const _refDarkL = _sourceStopOklch['#438de6'].L;
const _paletteCache = new Map();

/**
 * Build the 5-stop hex replacement map for a given GNOME accent color name.
 *
 * Maps each original Adwaita folder blue stop to the target accent hue in OKLCH,
 * scaling chroma proportionally to the target accent's chroma relative to Adwaita
 * blue and gently blending lightness so dark/light accents retain crisp 3D depth
 * and emblem contrast on the front flap.
 *
 * @param {string} accentName
 * @returns {Record<string, string>}
 */
export function buildAccentPalette(accentName) {
    if (!Object.prototype.hasOwnProperty.call(ADW_ACCENT_HEX, accentName))
        throw new Error(`Unknown GNOME accent color: ${accentName}`);

    if (_paletteCache.has(accentName))
        return _paletteCache.get(accentName);

    const target = rgbToOklch(...hexToRgb(ADW_ACCENT_HEX[accentName]));
    const chromaRatio = target.C / _baseBlueOklch.C;
    const deltaL = (target.L - _baseBlueOklch.L) * 0.5;

    const palette = {};
    for (const srcHex of ADWAITA_FOLDER_BLUES) {
        const src = _sourceStopOklch[srcHex];
        // Dampen lightness shift toward white highlights so specular edges don't clip.
        const weight = Math.max(0.0, Math.min(1.0, (0.95 - src.L) / (0.95 - _refDarkL)));
        const newL = Math.max(0.15, Math.min(0.96, src.L + deltaL * weight));
        const newC = src.C * chromaRatio;
        palette[srcHex] = oklchToHexGamut(newL, newC, target.h);
    }

    const frozen = Object.freeze(palette);
    _paletteCache.set(accentName, frozen);
    return frozen;
}

/**
 * Recolor an Adwaita folder SVG string toward the given accent name or palette map.
 * Performs a single-pass case-insensitive replacement of only the 5 Adwaita folder
 * blue hex stops, leaving neutral grays (such as folder-remote.svg's globe/bar) intact.
 *
 * @param {string} svgContent
 * @param {string|Record<string, string>} accentOrPalette
 * @returns {string}
 */
export function recolorSvg(svgContent, accentOrPalette) {
    const palette = typeof accentOrPalette === 'string'
        ? buildAccentPalette(accentOrPalette)
        : accentOrPalette;

    return String(svgContent).replace(FOLDER_BLUE_REGEX, match => {
        const mapped = palette[match.toLowerCase()];
        return mapped ?? match;
    });
}
