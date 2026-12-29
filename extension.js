/* SPDX-License-Identifier: GPL-3.0-or-later
 * extension.js — Accent Folders GNOME Shell Extension
 *
 * Watches org.gnome.desktop.interface accent-color and keeps the system icon
 * theme synchronized to a lightweight Adwaita-Accent-<color> micro-theme tinted
 * in OKLCH. Also optionally tints default-blue Crest custom folder SVGs in
 * ~/.local/share/crest/icons/ from lossless backups. Saves the user's original
 * icon-theme in GSettings and restores everything cleanly when paused or disabled.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import { ExtensionState } from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    getDefaultCrestIconsDir,
    restoreCrestIcons,
    syncCrestIcons,
} from './lib/crestSync.js';
import {
    ensureThemesGenerated,
    getUserIconsDir,
} from './lib/themeGenerator.js';
import {
    isManagedTheme,
    resolveTargetIconTheme,
    sanitizeBaseTheme,
    shouldRestoreOnDisable,
    themeNameForAccent,
} from './lib/themePlan.js';

const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const RELOAD_BOUNCE_DELAY_MS = 60;
const CREST_MONITOR_DEBOUNCE_MS = 200;

export default class AccentFoldersExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._interfaceSettings = new Gio.Settings({ schema_id: INTERFACE_SCHEMA });
        this._applyingTheme = false;
        this._writingCrest = false;
        this._isShuttingDown = false;
        this._lastAppliedTheme = null;
        this._reloadTimeoutId = 0;
        this._crestDebounceId = 0;
        this._crestMonitor = null;
        this._crestMonitorSignalId = 0;

        this._captureInitialBaseTheme();
        this._startCrestMonitor();

        global.connectObject('shutdown', () => {
            this._isShuttingDown = true;
        }, this);

        this._interfaceSettings.connectObject(
            'changed::accent-color', () => this._sync(),
            'changed::icon-theme', () => this._onExternalIconThemeChanged(),
            this
        );

        this._settings.connectObject(
            'changed::enabled', () => this._sync(),
            'changed::use-base-for-blue', () => this._sync(),
            'changed::sync-crest-icons', () => this._sync({ forceReload: true }),
            'changed::base-icon-theme', () => this._sync({ ensureThemes: true }),
            'changed::regenerate-nonce', () => this._sync({
                ensureThemes: true,
                forceReload: true,
            }),
            this
        );

        this._sync({ ensureThemes: true });
    }

    disable() {
        this._cancelReloadBounce();
        this._stopCrestMonitor();

        global.disconnectObject(this);
        this._interfaceSettings?.disconnectObject(this);
        this._settings?.disconnectObject(this);

        // Preserve the tinted icon theme and Crest SVGs across temporary disables
        // (screen lock, session logout/shutdown, or extension-order rebase) so
        // unlocking or logging back in does not flash standard GNOME blue folders.
        const ext = Main.extensionManager?.lookup(this.uuid);
        const shouldRestore = shouldRestoreOnDisable({
            isLocked: Boolean(Main.sessionMode?.isLocked),
            currentMode: Main.sessionMode?.currentMode ?? '',
            isShuttingDown: Boolean(this._isShuttingDown),
            isRebasing: ext?.state === ExtensionState.ACTIVE,
        });

        if (shouldRestore) {
            try {
                restoreCrestIcons();
            } catch (e) {
                console.warn(`[Accent Folders] Failed to restore Crest icons on disable: ${e.message}`);
            }

            try {
                if (this._interfaceSettings && this._settings) {
                    const current = this._interfaceSettings.get_string('icon-theme');
                    if (isManagedTheme(current)) {
                        const baseTheme = this._getBaseTheme();
                        this._interfaceSettings.set_string('icon-theme', baseTheme);
                    }
                }
            } catch (e) {
                console.warn(`[Accent Folders] Failed to restore icon theme on disable: ${e.message}`);
            }
        }

        this._isShuttingDown = false;
        this._lastAppliedTheme = null;
        this._applyingTheme = false;
        this._writingCrest = false;
        this._interfaceSettings = null;
        this._settings = null;
    }

    _getBaseTheme() {
        return sanitizeBaseTheme(this._settings.get_string('base-icon-theme'));
    }

    _captureInitialBaseTheme() {
        const stored = this._settings.get_string('base-icon-theme').trim();
        if (stored && !isManagedTheme(stored))
            return;

        const current = this._interfaceSettings.get_string('icon-theme').trim();
        const initialBase = sanitizeBaseTheme(current);
        this._settings.set_string('base-icon-theme', initialBase);
    }

    _startCrestMonitor() {
        const crestDir = getDefaultCrestIconsDir();
        if (!GLib.file_test(crestDir, GLib.FileTest.IS_DIR))
            return;

        try {
            const dirFile = Gio.File.new_for_path(crestDir);
            this._crestMonitor = dirFile.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._crestMonitorSignalId = this._crestMonitor.connect(
                'changed',
                (_monitor, file, _otherFile, eventType) => {
                    if (this._writingCrest)
                        return;
                    if (
                        eventType !== Gio.FileMonitorEvent.CREATED &&
                        eventType !== Gio.FileMonitorEvent.CHANGES_DONE_HINT &&
                        eventType !== Gio.FileMonitorEvent.MOVED_IN &&
                        eventType !== Gio.FileMonitorEvent.DELETED
                    )
                        return;
                    const name = file?.get_basename() ?? '';
                    if (!name.endsWith('.svg'))
                        return;
                    this._scheduleCrestSync();
                }
            );
        } catch (e) {
            console.warn(`[Accent Folders] Could not watch Crest icons directory: ${e.message}`);
        }
    }

    _stopCrestMonitor() {
        if (this._crestDebounceId) {
            GLib.source_remove(this._crestDebounceId);
            this._crestDebounceId = 0;
        }
        if (this._crestMonitor) {
            if (this._crestMonitorSignalId) {
                this._crestMonitor.disconnect(this._crestMonitorSignalId);
                this._crestMonitorSignalId = 0;
            }
            this._crestMonitor.cancel();
            this._crestMonitor = null;
        }
    }

    _scheduleCrestSync() {
        if (this._crestDebounceId)
            GLib.source_remove(this._crestDebounceId);

        this._crestDebounceId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            CREST_MONITOR_DEBOUNCE_MS,
            () => {
                this._crestDebounceId = 0;
                if (this._settings && this._interfaceSettings)
                    this._sync();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _onExternalIconThemeChanged() {
        if (this._applyingTheme || !this._interfaceSettings || !this._settings)
            return;

        const current = this._interfaceSettings.get_string('icon-theme').trim();
        if (!current || current === this._lastAppliedTheme)
            return;

        if (isManagedTheme(current))
            return;

        // The user explicitly switched to a different base icon theme outside the extension.
        const storedBase = this._getBaseTheme();
        if (current !== storedBase)
            this._settings.set_string('base-icon-theme', current);
    }

    _sync({ ensureThemes = false, forceRegenerate = false, forceReload = false } = {}) {
        if (!this._settings || !this._interfaceSettings)
            return;

        const enabled = this._settings.get_boolean('enabled');
        const baseTheme = this._getBaseTheme();
        const accent = this._interfaceSettings.get_string('accent-color');
        const useBaseForBlue = this._settings.get_boolean('use-base-for-blue');
        const syncCrest = this._settings.get_boolean('sync-crest-icons');

        const targetTheme = resolveTargetIconTheme({
            enabled,
            accent,
            baseTheme,
            useBaseForBlue,
        });

        const needsManagedTheme = isManagedTheme(targetTheme);

        if (ensureThemes || forceRegenerate || needsManagedTheme) {
            try {
                const currentSignature = this._settings.get_string('themes-signature');
                const result = ensureThemesGenerated({
                    baseTheme,
                    targetRoot: getUserIconsDir(),
                    force: forceRegenerate,
                    currentSignature,
                });
                if (result.signature !== currentSignature)
                    this._settings.set_string('themes-signature', result.signature);
            } catch (e) {
                console.error(`[Accent Folders] Failed to generate icon themes: ${e.message}`);
                return;
            }
        }

        // Update Crest custom folder icons BEFORE switching/bouncing icon-theme so
        // Nautilus picks up the new SVGs on the same GtkIconTheme::changed event.
        let crestUpdated = 0;
        this._writingCrest = true;
        try {
            const crestResult = syncCrestIcons({
                accent,
                enabled: enabled && syncCrest,
                useBaseForBlue,
            });
            crestUpdated = crestResult.updated;
        } catch (e) {
            console.warn(`[Accent Folders] Failed to sync Crest icons: ${e.message}`);
        } finally {
            this._writingCrest = false;
        }

        const currentTheme = this._interfaceSettings.get_string('icon-theme');
        const shouldBounce = (forceReload || crestUpdated > 0) && currentTheme === targetTheme;
        if (shouldBounce) {
            const bounceTheme = baseTheme !== targetTheme
                ? baseTheme
                : themeNameForAccent('blue');
            this._bounceIconTheme(bounceTheme, targetTheme);
            return;
        }

        this._applyIconTheme(targetTheme);
    }

    _applyIconTheme(themeName) {
        this._cancelReloadBounce();
        if (!this._interfaceSettings)
            return;

        const current = this._interfaceSettings.get_string('icon-theme');
        this._lastAppliedTheme = themeName;
        if (current === themeName)
            return;

        this._applyingTheme = true;
        try {
            this._interfaceSettings.set_string('icon-theme', themeName);
        } finally {
            this._applyingTheme = false;
        }
    }

    /**
     * Briefly switch away to `bounceTheme` and back to `targetTheme` so running
     * GTK4 apps (such as Nautilus) invalidate their icon cache after regeneration
     * or Crest SVG updates.
     */
    _bounceIconTheme(bounceTheme, targetTheme) {
        this._cancelReloadBounce();
        if (!this._interfaceSettings || bounceTheme === targetTheme)
            return;

        this._applyingTheme = true;
        this._lastAppliedTheme = bounceTheme;
        try {
            this._interfaceSettings.set_string('icon-theme', bounceTheme);
        } finally {
            this._applyingTheme = false;
        }

        this._reloadTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            RELOAD_BOUNCE_DELAY_MS,
            () => {
                this._reloadTimeoutId = 0;
                if (this._interfaceSettings && this._settings)
                    this._applyIconTheme(targetTheme);
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _cancelReloadBounce() {
        if (this._reloadTimeoutId) {
            GLib.source_remove(this._reloadTimeoutId);
            this._reloadTimeoutId = 0;
        }
    }
}
