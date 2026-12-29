// Run with: node --test tests/accentFolders.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
    ACCENT_COLORS,
    ADW_ACCENT_HEX,
    ADWAITA_FOLDER_BLUES,
    buildAccentPalette,
    hasAdwaitaFolderBlues,
    hexToRgb,
    oklchToHexGamut,
    recolorSvg,
    rgbToHex,
    rgbToOklch,
} from '../lib/colorMath.js';
import {
    DEFAULT_BASE_THEME,
    PLACES_FOLDER_ICONS,
    STATUS_FOLDER_ICONS,
    buildIndexTheme,
    buildInheritsList,
    computeSignature,
    isManagedTheme,
    isValidAccent,
    resolveTargetIconTheme,
    sanitizeBaseTheme,
    shouldRestoreOnDisable,
    themeNameForAccent,
} from '../lib/themePlan.js';

function angularDistanceDeg(a, b) {
    const diff = Math.abs(((a - b) % 360 + 540) % 360 - 180);
    return diff;
}

test('hexToRgb and rgbToHex round-trip and validate input', () => {
    assert.deepEqual(hexToRgb('#438de6'), [0x43, 0x8d, 0xe6]);
    assert.deepEqual(hexToRgb('62A0EA'), [0x62, 0xa0, 0xea]);
    assert.equal(rgbToHex(0x43, 0x8d, 0xe6), '#438de6');
    assert.equal(rgbToHex(-10, 300, 127.6), '#00ff80');
    assert.throws(() => hexToRgb('#123'), /Invalid hex color/);
});

test('OKLCH round-trip preserves all official GNOME accent colors and Adwaita blues', () => {
    const samples = [...Object.values(ADW_ACCENT_HEX), ...ADWAITA_FOLDER_BLUES];
    for (const hex of samples) {
        const [r, g, b] = hexToRgb(hex);
        const { L, C, h } = rgbToOklch(r, g, b);
        const roundTripped = oklchToHexGamut(L, C, h);
        const [r2, g2, b2] = hexToRgb(roundTripped);
        assert.ok(Math.abs(r - r2) <= 1, `R mismatch for ${hex}: ${r} vs ${r2}`);
        assert.ok(Math.abs(g - g2) <= 1, `G mismatch for ${hex}: ${g} vs ${g2}`);
        assert.ok(Math.abs(b - b2) <= 1, `B mismatch for ${hex}: ${b} vs ${b2}`);
    }
});

test('oklchToHexGamut clamps out-of-gamut chroma without losing hue', () => {
    const outHex = oklchToHexGamut(0.7, 0.5, 145);
    assert.match(outHex, /^#[0-9a-f]{6}$/);
    const { L, h } = rgbToOklch(...hexToRgb(outHex));
    assert.ok(Math.abs(L - 0.7) < 0.02, `Expected L near 0.7, got ${L}`);
    assert.ok(angularDistanceDeg(h, 145) < 2.0, `Expected hue near 145°, got ${h}`);
});

test('buildAccentPalette produces valid, well-contrasted 5-stop palettes for all 9 accents', () => {
    assert.equal(ACCENT_COLORS.length, 9);

    for (const accent of ACCENT_COLORS) {
        const palette = buildAccentPalette(accent);
        const targetOklch = rgbToOklch(...hexToRgb(ADW_ACCENT_HEX[accent]));

        const mappedOklch = {};
        for (const src of ADWAITA_FOLDER_BLUES) {
            const mapped = palette[src];
            assert.match(mapped, /^#[0-9a-f]{6}$/, `${accent}/${src} must be valid hex`);
            mappedOklch[src] = rgbToOklch(...hexToRgb(mapped));
        }

        // Preserve 3D shading order: back/emblem < body < front flap < highlights
        const lBack = mappedOklch['#438de6'].L;
        const lBody = mappedOklch['#62a0ea'].L;
        const lFlap = mappedOklch['#a4caee'].L;
        const lSpecL = mappedOklch['#afd4ff'].L;
        const lSpecR = mappedOklch['#c0d5ea'].L;

        assert.ok(lBack < lBody, `${accent}: back tab must be darker than body`);
        assert.ok(lBody < lFlap, `${accent}: body must be darker than front flap`);
        assert.ok(lFlap < lSpecL, `${accent}: front flap must be darker than left specular`);
        assert.ok(lFlap < lSpecR, `${accent}: front flap must be darker than right specular`);

        // Emblem (#438de6) drawn on top of front flap (#a4caee) must stay legible
        assert.ok(
            lFlap - lBack >= 0.15,
            `${accent}: emblem-to-flap lightness delta too small (${(lFlap - lBack).toFixed(3)})`
        );

        // Hue fidelity on primary dark/body stops (slate is near-neutral so allow slightly more rounding)
        const maxHueErr = accent === 'slate' ? 4.0 : 2.5;
        assert.ok(
            angularDistanceDeg(mappedOklch['#438de6'].h, targetOklch.h) <= maxHueErr,
            `${accent}: back stop hue drifted from ${targetOklch.h.toFixed(1)}° to ${mappedOklch['#438de6'].h.toFixed(1)}°`
        );
    }

    assert.throws(() => buildAccentPalette('chartreuse'), /Unknown GNOME accent color/);
});

test('recolorSvg replaces only the 5 Adwaita blues in a single pass and keeps grays intact', () => {
    const sample = '<svg><stop stop-color="#438DE6"/><path fill="#62a0ea"/><path fill="#a4caee"/><path fill="#afd4ff"/><path fill="#c0d5ea"/><path fill="#9a9996"/><path fill="#313133"/></svg>';
    const recolored = recolorSvg(sample, 'orange');
    const orangePalette = buildAccentPalette('orange');

    for (const src of ADWAITA_FOLDER_BLUES) {
        assert.ok(
            !recolored.toLowerCase().includes(src),
            `Original blue ${src} should be replaced in orange SVG`
        );
        assert.ok(
            recolored.includes(orangePalette[src]),
            `Mapped orange stop ${orangePalette[src]} should be present`
        );
    }

    // Neutral gray details must remain untouched
    assert.ok(recolored.includes('#9a9996'));
    assert.ok(recolored.includes('#313133'));

    // Guard against chained replacement when a target color equals another source key
    const swapPalette = {
        '#438de6': '#62a0ea',
        '#62a0ea': '#112233',
        '#a4caee': '#a4caee',
        '#afd4ff': '#afd4ff',
        '#c0d5ea': '#c0d5ea',
    };
    assert.equal(
        recolorSvg('<path fill="#438de6"/><path fill="#62a0ea"/>', swapPalette),
        '<path fill="#62a0ea"/><path fill="#112233"/>'
    );
});

test('hasAdwaitaFolderBlues distinguishes default-blue folders from custom-colored SVGs', () => {
    const blueSvg = '<svg><stop stop-color="#62A0EA"/><path fill="#438de6"/><path fill="#a4caee"/></svg>';
    const customRedSvg = '<svg><stop stop-color="#f36b70"/><path fill="#ed4754"/><path fill="#f8afb5"/></svg>';
    assert.equal(hasAdwaitaFolderBlues(blueSvg), true);
    assert.equal(hasAdwaitaFolderBlues(recolorSvg(blueSvg, 'teal')), false);
    assert.equal(hasAdwaitaFolderBlues(customRedSvg), false);
});

test('recolorSvg works cleanly on real host Adwaita folder SVGs including folder-remote.svg', () => {
    const adwaitaRoot = '/usr/share/icons/Adwaita';
    if (!existsSync(join(adwaitaRoot, 'scalable', 'places', 'folder.svg')))
        return; // Skip only in headless CI containers without Adwaita installed

    for (const name of PLACES_FOLDER_ICONS) {
        const path = join(adwaitaRoot, 'scalable', 'places', name);
        assert.ok(existsSync(path), `Expected Adwaita icon: ${path}`);
        const original = readFileSync(path, 'utf8');
        const tinted = recolorSvg(original, 'teal');
        assert.notEqual(tinted, original, `${name} should change when tinted to teal`);
        for (const src of ADWAITA_FOLDER_BLUES)
            assert.ok(!tinted.toLowerCase().includes(src), `${name} still contains ${src}`);
    }

    for (const name of STATUS_FOLDER_ICONS) {
        const path = join(adwaitaRoot, 'scalable', 'status', name);
        assert.ok(existsSync(path), `Expected Adwaita status icon: ${path}`);
        const original = readFileSync(path, 'utf8');
        const tinted = recolorSvg(original, 'purple');
        assert.notEqual(tinted, original, `${name} should change when tinted to purple`);
    }

    // Verify folder-remote.svg keeps every neutral gray hex stop untouched
    const remotePath = join(adwaitaRoot, 'scalable', 'places', 'folder-remote.svg');
    const remoteOriginal = readFileSync(remotePath, 'utf8');
    const remoteRed = recolorSvg(remoteOriginal, 'red');
    for (const gray of ['#313133', '#77767b', '#9a9996', '#aeadab', '#c0bfbc'])
        assert.ok(remoteRed.includes(gray), `folder-remote.svg must preserve neutral gray ${gray}`);
});

test('themePlan naming, sanitization, and Inherits chain deduplication', () => {
    assert.equal(isValidAccent('teal'), true);
    assert.equal(isValidAccent('cyan'), false);

    assert.equal(themeNameForAccent('orange'), 'Adwaita-Accent-orange');
    assert.equal(isManagedTheme('Adwaita-Accent-orange'), true);
    assert.equal(isManagedTheme('Adwaita-Accent-bogus'), false);
    assert.equal(isManagedTheme('Adwaita'), false);

    assert.equal(sanitizeBaseTheme(''), DEFAULT_BASE_THEME);
    assert.equal(sanitizeBaseTheme('   '), DEFAULT_BASE_THEME);
    assert.equal(sanitizeBaseTheme('Adwaita-Accent-teal'), DEFAULT_BASE_THEME);
    assert.equal(sanitizeBaseTheme('MoreWaita'), 'MoreWaita');

    assert.equal(buildInheritsList('Adwaita'), 'Adwaita,AdwaitaLegacy,hicolor');
    assert.equal(buildInheritsList('MoreWaita'), 'MoreWaita,Adwaita,AdwaitaLegacy,hicolor');
    assert.equal(buildInheritsList('Adwaita-Accent-red'), 'Adwaita,AdwaitaLegacy,hicolor');
});

test('buildIndexTheme emits valid freedesktop index.theme with MinSize=16 and Inherits', () => {
    const content = buildIndexTheme({ accent: 'green', baseTheme: 'CustomBase' });
    assert.ok(content.includes('[Icon Theme]'));
    assert.ok(content.includes('Name=Adwaita Accent (Green)'));
    assert.ok(content.includes('Inherits=CustomBase,Adwaita,AdwaitaLegacy,hicolor'));
    assert.ok(content.includes('Hidden=true'));
    assert.ok(content.includes('Directories=scalable/places,scalable/status'));

    const placesSection = content.slice(content.indexOf('[scalable/places]'), content.indexOf('[scalable/status]'));
    assert.ok(placesSection.includes('Context=Places'));
    assert.ok(placesSection.includes('MinSize=16'));
    assert.ok(placesSection.includes('Type=Scalable'));

    const statusSection = content.slice(content.indexOf('[scalable/status]'));
    assert.ok(statusSection.includes('Context=Status'));
    assert.ok(statusSection.includes('MinSize=16'));
    assert.ok(statusSection.includes('Type=Scalable'));
});

test('resolveTargetIconTheme handles enabled/disabled, blue base option, and fallbacks', () => {
    // Blue uses base theme by default
    assert.equal(
        resolveTargetIconTheme({ enabled: true, accent: 'blue', baseTheme: 'Adwaita', useBaseForBlue: true }),
        'Adwaita'
    );
    // Blue uses managed variant when useBaseForBlue is false
    assert.equal(
        resolveTargetIconTheme({ enabled: true, accent: 'blue', baseTheme: 'Adwaita', useBaseForBlue: false }),
        'Adwaita-Accent-blue'
    );
    // Non-blue accents resolve to Adwaita-Accent-<color>
    assert.equal(
        resolveTargetIconTheme({ enabled: true, accent: 'teal', baseTheme: 'MoreWaita', useBaseForBlue: true }),
        'Adwaita-Accent-teal'
    );
    // Disabled always restores base theme
    assert.equal(
        resolveTargetIconTheme({ enabled: false, accent: 'orange', baseTheme: 'MoreWaita', useBaseForBlue: false }),
        'MoreWaita'
    );
    // Unknown accent safely falls back to base theme
    assert.equal(
        resolveTargetIconTheme({ enabled: true, accent: 'unknown', baseTheme: 'Adwaita', useBaseForBlue: true }),
        'Adwaita'
    );
    // Managed base theme is never returned recursively
    assert.equal(
        resolveTargetIconTheme({ enabled: false, accent: 'red', baseTheme: 'Adwaita-Accent-red', useBaseForBlue: true }),
        'Adwaita'
    );
});

test('computeSignature changes when base theme or source fingerprint changes', () => {
    const s1 = computeSignature({ baseTheme: 'Adwaita', sourceFingerprint: 'abc' });
    const s2 = computeSignature({ baseTheme: 'Adwaita', sourceFingerprint: 'abc' });
    const s3 = computeSignature({ baseTheme: 'Papirus', sourceFingerprint: 'abc' });
    const s4 = computeSignature({ baseTheme: 'Adwaita', sourceFingerprint: 'def' });
    assert.equal(s1, s2);
    assert.notEqual(s1, s3);
    assert.notEqual(s1, s4);
});

test('shouldRestoreOnDisable skips temporary disables and restores on explicit disable', () => {
    // Explicit user disable or uninstall in normal user session
    assert.equal(shouldRestoreOnDisable(), true);
    assert.equal(
        shouldRestoreOnDisable({
            isLocked: false,
            currentMode: 'user',
            isShuttingDown: false,
            isRebasing: false,
        }),
        true
    );

    // Screen lock / unlock-dialog must preserve tinted theme and Crest SVGs
    assert.equal(shouldRestoreOnDisable({ isLocked: true, currentMode: 'unlock-dialog' }), false);
    assert.equal(shouldRestoreOnDisable({ isLocked: false, currentMode: 'unlock-dialog' }), false);
    assert.equal(shouldRestoreOnDisable({ isLocked: true, currentMode: 'user' }), false);

    // Session logout/shutdown must preserve tinted theme for next login
    assert.equal(shouldRestoreOnDisable({ isShuttingDown: true }), false);

    // Extension-order rebase while disabling an unrelated extension must not flash blue
    assert.equal(shouldRestoreOnDisable({ isRebasing: true }), false);
});
