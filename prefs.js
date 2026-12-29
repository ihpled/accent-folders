/* SPDX-License-Identifier: GPL-3.0-or-later
 * prefs.js — GTK4 / Libadwaita Preferences for Accent Folders
 */

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {
    ExtensionPreferences,
    gettext as _,
} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    ACCENT_COLORS,
    buildAccentPalette,
    hexToRgb,
} from './lib/colorMath.js';
import {
    inspectCrestIcons,
    restoreCrestIcons,
    syncCrestIcons,
} from './lib/crestSync.js';
import {
    DEFAULT_ADWAITA_DIR,
    ensureThemesGenerated,
    getUserIconsDir,
    inspectGeneratedThemes,
    removeGeneratedThemes,
} from './lib/themeGenerator.js';
import {
    buildInheritsList,
    isManagedTheme,
    sanitizeBaseTheme,
} from './lib/themePlan.js';

const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';

function esc(text) {
    return GLib.markup_escape_text(String(text ?? ''), -1);
}

function getAccentLabel(accent) {
    switch (accent) {
        case 'blue':
            return _('Blue');
        case 'teal':
            return _('Teal');
        case 'green':
            return _('Green');
        case 'yellow':
            return _('Yellow');
        case 'orange':
            return _('Orange');
        case 'red':
            return _('Red');
        case 'pink':
            return _('Pink');
        case 'purple':
            return _('Purple');
        case 'slate':
            return _('Slate');
        default:
            return accent;
    }
}

function setCairoHex(cr, hex, alpha = 1.0) {
    const [r, g, b] = hexToRgb(hex);
    cr.setSourceRGBA(r / 255, g / 255, b / 255, alpha);
}

function drawRoundedRect(cr, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, (3 * Math.PI) / 2);
    cr.closePath();
}

/**
 * Create a crisp Cairo-rendered mini Adwaita folder preview widget for `accent`.
 */
function createFolderPreviewWidget(accent, size = 32) {
    const palette = buildAccentPalette(accent);
    const backColor = palette['#438de6'];
    const bodyColor = palette['#62a0ea'];
    const flapColor = palette['#a4caee'];

    const area = new Gtk.DrawingArea({
        content_width: size,
        content_height: size,
        valign: Gtk.Align.CENTER,
        halign: Gtk.Align.CENTER,
    });

    area.set_draw_func((_widget, cr, width, height) => {
        const s = Math.min(width, height);
        const ox = (width - s) / 2;
        const oy = (height - s) / 2;
        const pad = s * 0.08;
        const w = s - pad * 2;
        const h = s * 0.78;
        const top = oy + s * 0.12;
        const rad = s * 0.09;

        // Back folder plate with top-left tab
        setCairoHex(cr, backColor);
        drawRoundedRect(cr, ox + pad, top, w * 0.46, h * 0.32, rad * 0.8);
        cr.fill();
        drawRoundedRect(cr, ox + pad, top + h * 0.13, w, h * 0.87, rad);
        cr.fill();

        // Mid shadow edge
        setCairoHex(cr, bodyColor);
        drawRoundedRect(cr, ox + pad, top + h * 0.28, w, h * 0.72, rad);
        cr.fill();

        // Front flap
        setCairoHex(cr, flapColor);
        drawRoundedRect(cr, ox + pad, top + h * 0.24, w, h * 0.70, rad);
        cr.fill();
    });

    return area;
}

export default class AccentFoldersPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const interfaceSettings = new Gio.Settings({ schema_id: INTERFACE_SCHEMA });

        window._settings = settings;
        window.set_default_size(600, 620);

        this._window = window;
        this._settings = settings;
        this._interfaceSettings = interfaceSettings;
        this._extSignalIds = [];
        this._ifaceSignalIds = [];
        this._swatchButtons = new Map();

        window.connect('close-request', () => {
            if (this._settings) {
                for (const id of this._extSignalIds)
                    this._settings.disconnect(id);
            }
            if (this._interfaceSettings) {
                for (const id of this._ifaceSignalIds)
                    this._interfaceSettings.disconnect(id);
            }
            this._extSignalIds = [];
            this._ifaceSignalIds = [];
            this._swatchButtons?.clear();
            this._swatchButtons = null;
            this._statusRow = null;
            this._statusPreviewBox = null;
            this._crestRow = null;
            this._baseThemeRow = null;
            this._restoreBtn = null;
            this._themesRow = null;
            this._removeBtn = null;
            this._window = null;
            this._settings = null;
            this._interfaceSettings = null;
            window._settings = null;
            return false;
        });

        const page = new Adw.PreferencesPage({
            title: _('Accent Folders'),
            icon_name: 'folder-symbolic',
        });
        window.add(page);

        this._buildStatusGroup(page);
        this._buildBehaviorGroup(page);
        this._buildMaintenanceGroup(page);

        this._refreshStatus();

        this._ifaceSignalIds.push(
            interfaceSettings.connect('changed::accent-color', () => this._refreshStatus()),
            interfaceSettings.connect('changed::icon-theme', () => this._refreshStatus())
        );

        this._extSignalIds.push(
            settings.connect('changed::enabled', () => this._refreshStatus()),
            settings.connect('changed::base-icon-theme', () => this._refreshStatus()),
            settings.connect('changed::use-base-for-blue', () => this._refreshStatus()),
            settings.connect('changed::sync-crest-icons', () => this._refreshStatus()),
            settings.connect('changed::themes-signature', () => this._refreshStatus())
        );
    }

    _showToast(title) {
        this._window?.add_toast(new Adw.Toast({ title, timeout: 3 }));
    }

    _buildStatusGroup(page) {
        const group = new Adw.PreferencesGroup({
            title: _('Current Status'),
            description: _('Folder icons automatically follow the GNOME accent color from Settings → Appearance.'),
        });
        page.add(group);

        this._statusRow = new Adw.ActionRow({
            title: _('Active Accent Color'),
            subtitle: '',
        });
        this._statusPreviewBox = new Gtk.Box({
            valign: Gtk.Align.CENTER,
            halign: Gtk.Align.CENTER,
        });
        this._statusRow.add_prefix(this._statusPreviewBox);
        group.add(this._statusRow);

        // Visual palette strip of all 9 GNOME accent folder colors (clickable to preview)
        const paletteBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 12,
            margin_end: 12,
        });

        const paletteCaption = new Gtk.Label({
            label: _('Click any folder to switch GNOME accent color and preview it live'),
            halign: Gtk.Align.START,
            wrap: true,
            css_classes: ['dim-label', 'caption'],
        });
        paletteBox.append(paletteCaption);

        const strip = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            homogeneous: true,
            hexpand: true,
        });

        for (const accent of ACCENT_COLORS) {
            const btn = new Gtk.Button({
                child: createFolderPreviewWidget(accent, 28),
                tooltip_text: getAccentLabel(accent),
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
            });
            btn.connect('clicked', () => {
                this._interfaceSettings.set_string('accent-color', accent);
            });
            this._swatchButtons.set(accent, btn);
            strip.append(btn);
        }

        paletteBox.append(strip);

        const paletteRow = new Adw.PreferencesRow({
            activatable: false,
            selectable: false,
        });
        paletteRow.set_child(paletteBox);
        group.add(paletteRow);
    }

    _buildBehaviorGroup(page) {
        const group = new Adw.PreferencesGroup({
            title: _('Behavior'),
        });
        page.add(group);

        const enabledRow = new Adw.SwitchRow({
            title: _('Sync Folder Icons'),
            subtitle: _('Automatically switch the icon theme when the GNOME accent color changes'),
        });
        this._settings.bind('enabled', enabledRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(enabledRow);

        const blueBaseRow = new Adw.SwitchRow({
            title: _('Use Original Theme for Blue'),
            subtitle: _('Keep the saved base icon theme when accent color is blue instead of Adwaita-Accent-blue'),
        });
        this._settings.bind('use-base-for-blue', blueBaseRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        this._settings.bind('enabled', blueBaseRow, 'sensitive', Gio.SettingsBindFlags.GET);
        group.add(blueBaseRow);

        this._crestRow = new Adw.SwitchRow({
            title: _('Sync Crest Custom Folder Icons'),
            subtitle: '',
        });
        this._settings.bind('sync-crest-icons', this._crestRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        this._settings.bind('enabled', this._crestRow, 'sensitive', Gio.SettingsBindFlags.GET);
        group.add(this._crestRow);

        this._baseThemeRow = new Adw.ActionRow({
            title: _('Base Icon Theme'),
            subtitle: '',
        });

        this._restoreBtn = new Gtk.Button({
            label: _('Restore Original'),
            tooltip_text: _('Pause synchronization and restore the original icon theme'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        this._restoreBtn.connect('clicked', () => this._handleRestoreBaseTheme());
        this._baseThemeRow.add_suffix(this._restoreBtn);
        group.add(this._baseThemeRow);
    }

    _buildMaintenanceGroup(page) {
        const group = new Adw.PreferencesGroup({
            title: _('Generated Icon Themes'),
            description: esc(_('Micro-themes are generated from %s into ~/.local/share/icons/ preserving local icon overrides.').format(DEFAULT_ADWAITA_DIR)),
        });
        page.add(group);

        this._themesRow = new Adw.ActionRow({
            title: _('Adwaita-Accent Micro-Themes'),
            subtitle: '',
        });

        const regenBtn = new Gtk.Button({
            label: _('Regenerate Icons'),
            tooltip_text: _('Rebuild all 9 Adwaita-Accent-* micro-themes from system Adwaita SVGs'),
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        regenBtn.connect('clicked', () => this._handleRegenerate());
        this._themesRow.add_suffix(regenBtn);
        group.add(this._themesRow);

        const removeRow = new Adw.ActionRow({
            title: _('Remove Generated Themes'),
            subtitle: _('Pause syncing, restore the base icon theme, and delete Adwaita-Accent-* folders from ~/.local/share/icons/'),
        });
        this._removeBtn = new Gtk.Button({
            label: _('Remove'),
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        this._removeBtn.connect('clicked', () => this._handleRemoveThemes());
        removeRow.add_suffix(this._removeBtn);
        group.add(removeRow);
    }

    _refreshStatus() {
        if (!this._settings || !this._interfaceSettings || !this._statusPreviewBox)
            return;

        const accent = this._interfaceSettings.get_string('accent-color') || 'blue';
        const currentTheme = this._interfaceSettings.get_string('icon-theme') || 'Adwaita';
        const baseTheme = sanitizeBaseTheme(this._settings.get_string('base-icon-theme'));
        const enabled = this._settings.get_boolean('enabled');
        const inherits = buildInheritsList(baseTheme);

        // Update status row preview icon
        let child;
        while ((child = this._statusPreviewBox.get_first_child()) !== null)
            this._statusPreviewBox.remove(child);

        const safeAccent = ACCENT_COLORS.includes(accent) ? accent : 'blue';
        this._statusPreviewBox.append(createFolderPreviewWidget(safeAccent, 32));

        const stateLabel = enabled ? _('Active') : _('Paused');
        this._statusRow.title = esc(`${getAccentLabel(safeAccent)} · ${stateLabel}`);
        this._statusRow.subtitle = esc(_('Current icon theme: %s').format(currentTheme));

        // Highlight active accent in swatch strip
        for (const [color, btn] of this._swatchButtons.entries()) {
            if (color === safeAccent) {
                btn.remove_css_class('flat');
                btn.add_css_class('suggested-action');
            } else {
                btn.remove_css_class('suggested-action');
                btn.add_css_class('flat');
            }
        }

        // Update Crest custom icons status
        const crestStatus = inspectCrestIcons();
        if (!crestStatus.available) {
            this._crestRow.subtitle = esc(
                _('Tint default-blue SVGs in ~/.local/share/crest/icons/ (no Crest icons found)')
            );
        } else if (crestStatus.customColored > 0) {
            this._crestRow.subtitle = esc(
                _('%d default-blue Crest icons synced (%d custom-colored untouched)').format(
                    crestStatus.tracked,
                    crestStatus.customColored
                )
            );
        } else {
            this._crestRow.subtitle = esc(
                _('%d default-blue Crest icons synced').format(crestStatus.tracked)
            );
        }

        // Update base theme row
        this._baseThemeRow.subtitle = esc(
            _('Saved theme: %s (Inherits: %s)').format(baseTheme, inherits)
        );
        this._restoreBtn.sensitive = enabled || isManagedTheme(currentTheme);

        // Update generated micro-themes status
        const status = inspectGeneratedThemes(getUserIconsDir());
        this._themesRow.subtitle = esc(
            _('%d of %d micro-themes installed in ~/.local/share/icons/').format(
                status.installed,
                status.total
            )
        );
        this._removeBtn.sensitive = status.installed > 0;
    }

    _handleRestoreBaseTheme() {
        if (!this._settings || !this._interfaceSettings)
            return;
        const baseTheme = sanitizeBaseTheme(this._settings.get_string('base-icon-theme'));
        this._settings.set_boolean('enabled', false);
        try {
            restoreCrestIcons();
        } catch (_e) {
            // Best-effort restore
        }
        this._interfaceSettings.set_string('icon-theme', baseTheme);
        this._refreshStatus();
        this._showToast(_('Restored icon theme “%s”').format(baseTheme));
    }

    _handleRegenerate() {
        if (!this._settings || !this._interfaceSettings)
            return;
        const baseTheme = sanitizeBaseTheme(this._settings.get_string('base-icon-theme'));
        try {
            const result = ensureThemesGenerated({
                baseTheme,
                sourceDir: DEFAULT_ADWAITA_DIR,
                targetRoot: getUserIconsDir(),
                force: true,
            });
            const enabled = this._settings.get_boolean('enabled');
            const syncCrest = this._settings.get_boolean('sync-crest-icons');
            const accent = this._interfaceSettings.get_string('accent-color') || 'blue';
            const useBaseForBlue = this._settings.get_boolean('use-base-for-blue');
            syncCrestIcons({
                accent,
                enabled: enabled && syncCrest,
                useBaseForBlue,
            });

            this._settings.set_string('themes-signature', result.signature);
            const nextNonce = this._settings.get_int64('regenerate-nonce') + 1;
            this._settings.set_int64('regenerate-nonce', nextNonce);
            this._refreshStatus();
            this._showToast(
                _('Regenerated %d accent themes (%d icons each)').format(
                    result.themeCount,
                    result.iconCount
                )
            );
        } catch (e) {
            this._showToast(_('Failed to regenerate icons: %s').format(e.message));
        }
    }

    _handleRemoveThemes() {
        if (!this._settings || !this._interfaceSettings)
            return;
        const baseTheme = sanitizeBaseTheme(this._settings.get_string('base-icon-theme'));
        this._settings.set_boolean('enabled', false);
        try {
            restoreCrestIcons();
        } catch (_e) {
            // Best-effort restore
        }
        const currentTheme = this._interfaceSettings.get_string('icon-theme');
        if (isManagedTheme(currentTheme))
            this._interfaceSettings.set_string('icon-theme', baseTheme);

        try {
            const removed = removeGeneratedThemes(getUserIconsDir());
            this._settings.set_string('themes-signature', '');
            this._refreshStatus();
            this._showToast(
                removed > 0
                    ? _('Removed %d generated theme(s) and restored “%s”').format(removed, baseTheme)
                    : _('No generated themes found to remove')
            );
        } catch (e) {
            this._showToast(_('Failed to remove generated themes: %s').format(e.message));
        }
    }
}
