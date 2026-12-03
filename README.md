# Superwheel

Hold **Super** and scroll anywhere to change the default output volume. A tiny
persistent X11 helper captures the wheel, while GNOME Shell changes the volume
and shows its native OSD. No command is started per wheel notch. The included
stylesheet keeps the OSD bar visible and 8 pixels thick. When an MPRIS player
is available, the OSD also shows its track details and media controls.

An optional local X11 companion adds these window actions:

- **Super**+left drag moves the pointed window.
- **Super**+left double-click toggles maximize and restore.
- **Super**+middle-click closes the pointed window.
- **Super**+right-click opens the window menu. It does not resize.

GNOME window menus omit Move, Resize, visible-workspace, and workspace/monitor
transfer actions. Their keyboard shortcuts continue to work. The menus add a
**Maximize Vertically** toggle after Maximize. It centers the window in the
current monitor's usable work area before it maximizes vertically. When Tiling
Shell is enabled, its "Move to … tile" actions are hidden; its layout buttons stay.

The double-click interval is 400 ms, and the click/drag threshold is 8 pixels.

GNOME 48 on X11 is currently supported. Building requires a C compiler and the
X11 development package. The optional window actions also require the XTest
runtime library (`libx11-dev` and `libxtst6` on Debian).

## Install the extension

```sh
sudo apt install build-essential libx11-dev pkg-config
make install
gnome-extensions enable superwheel@jamir-boop.github.io
```

Restart GNOME Shell with `Alt`+`F2`, `r`, `Enter` after the first install.

Open **Extensions**, select Superwheel, and use its preferences to change the
step size, hide GNOME's volume OSD, or reverse the scroll direction.

## Install all local features

```sh
sudo apt install build-essential libx11-dev libxtst6 pkg-config
make install-all
gnome-extensions enable superwheel@jamir-boop.github.io
```

Sign out and back in once to start the optional window helper. Later sessions
start it automatically from `~/.config/autostart/superwheel-window-helper.desktop`.
The install target also disables GNOME's built-in Super mouse modifier and
right-button resize so they do not conflict with the helper.

Run `make check-window-actions` from an X11 session to test its display access
and double-click classifier without changing a window.

The GNOME Extensions package contains only Superwheel's volume feature. The
optional window helper is installed by `make install-window-actions` because it
uses global X11 mouse grabs and cannot work on Wayland.

To restore GNOME's default mouse actions later, run:

```sh
gsettings reset org.gnome.desktop.wm.preferences mouse-button-modifier
gsettings reset org.gnome.desktop.wm.preferences resize-with-right-button
```

Wayland is not supported because compositors intentionally prevent global X11-style
mouse grabs.

## License

GPL-2.0-or-later.
