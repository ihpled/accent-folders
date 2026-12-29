# Accent Folders

Lightweight GNOME Shell extension (48–51) that keeps Nautilus, GTK4 file pickers, and system folder icons synchronized with the active GNOME `accent-color`.

![Accent Folders screenshot](assets/screenshot.png)

## How It Works

1. **Perceptual OKLCH Recoloring**
   - Reads the real Adwaita scalable folder SVGs from `/usr/share/icons/Adwaita/scalable/places/` (all 14 `folder*` / `user-home` / `user-desktop` / `user-bookmarks` icons) and `scalable/status/folder-open.svg`.
   - Recolors only the 5 original Adwaita folder blue stops (`#438de6`, `#62a0ea`, `#a4caee`, `#afd4ff`, `#c0d5ea`) in OKLCH toward all 9 official `Adw.AccentColor` presets (`blue`, `teal`, `green`, `yellow`, `orange`, `red`, `pink`, `purple`, `slate`), keeping neutral gray details (such as the network bar in `folder-remote.svg`) untouched.
2. **Lightweight Micro-Themes**
   - Generates `~/.local/share/icons/Adwaita-Accent-<color>/` (~25 KB each) with `Inherits=<base-theme>,Adwaita,AdwaitaLegacy,hicolor` so all other system icons and local overrides (e.g. `~/.local/share/icons/Adwaita/scalable/places/google-drive.svg`) continue working seamlessly.
   - Declares `MinSize=16` on `scalable/places` and `scalable/status` so Nautilus list view (16px) uses the recolored SVGs instead of Adwaita's 16x16 blue PNGs.
3. **Crest Custom Folder Icons (Optional, On by Default)**
   - Automatically detects default-blue Adwaita folder SVGs in `~/.local/share/crest/icons/` (set via `metadata::custom-icon`), backs up the pristine originals in `~/.local/share/accent-folders/crest-originals/`, and tints them losslessly in OKLCH to match the active accent color while leaving custom-colored Crest folders untouched.
   - Watches `~/.local/share/crest/icons/` so newly created Crest icons are synced automatically, and restores the pristine blue SVGs whenever paused or disabled.
4. **Clean Save & Restore**
   - Saves your original `org.gnome.desktop.interface` `icon-theme` in GSettings (`base-icon-theme`) and restores it automatically when paused or disabled.
   - Uses the original base icon theme directly when the GNOME accent color is `blue` (configurable in Preferences).

## Installation

```bash
chmod +x install.sh
./install.sh
```

Log out and log back in on Wayland, then enable the extension:

```bash
gnome-extensions enable accent-folders@mcast.gnomext.com
```

## Packaging for extensions.gnome.org

```bash
gnome-extensions pack \
  --schema=schemas/org.gnome.shell.extensions.accent-folders.gschema.xml \
  --extra-source=lib \
  --extra-source=LICENSE \
  --podir=po \
  --force
```

This creates `accent-folders@mcast.gnomext.com.shell-extension.zip` ready for upload to [extensions.gnome.org](https://extensions.gnome.org/).

## Tests

```bash
node --test tests/accentFolders.test.mjs
```

## License

[GPL-3.0-or-later](LICENSE)
