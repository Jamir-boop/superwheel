# Superwheel

Hold **Super** and scroll anywhere to change the default output volume. GNOME
Shell changes the volume and shows its native OSD. The included stylesheet keeps
the OSD bar visible and 8 pixels thick. When an MPRIS player is available, the
OSD also shows its track details and media controls.

These window actions also work:

- **Super**+left drag moves the pointed window.
- **Super**+left double-click toggles maximize and restore.
- **Super**+middle-click closes the pointed window.
- **Super**+right-click opens the window menu. It does not resize.

GNOME window menus omit Move, Resize, visible-workspace, and workspace/monitor
transfer actions. Their keyboard shortcuts continue to work. The menus add a
**Maximize Vertically** toggle after Maximize. It centers the window in the
current monitor's usable work area before it maximizes vertically. When Tiling
Shell is enabled, its "Move to … tile" actions are hidden; its layout buttons stay.

The click/drag threshold is 8 pixels.

GNOME 48 on Wayland and X11 is supported.

## How Wayland works

On Wayland the extension runs everything inside GNOME Shell. While Super is
held, a transparent actor takes the pointer from the window that a click would
reach. The client never sees the click, and it keeps the keyboard focus. The
extension then closes the window, moves it, or opens its window menu. The target
follows the input regions as mutter does, so a click-through overlay window
above the target is skipped. Wayland sends no key events to the stage, so a
16 ms timer polls the Super state.

The extension also sets `org.gnome.desktop.wm.preferences mouse-button-modifier`
to `<Super>` and `resize-with-right-button` to `false` while it is enabled, and
restores the previous values when it is disabled. This is the fallback for a
click that comes before the first poll. Mutter then starts its own grab, and the
extension handles it on the `grab-op-begin`/`grab-op-end` signals. In that case
Super+middle closes only a resizable window, and not at its centre ninth. The
Super+double-click detection uses the same signals.

On X11 the extension keeps its original design: a tiny persistent
`superwheel-helper` captures the wheel on the root window, and the optional
`superwheel-window-helper` autostart program runs the window actions through
X11 grabs. On Wayland both helpers are not started; `superwheel-window-helper`
exits silently if an autostart entry starts it.

Building requires a C compiler and the X11 development package. The optional
X11 window helper also requires the XTest runtime library (`libx11-dev` and
`libxtst6` on Debian).

## Install the extension

```sh
sudo apt install build-essential libx11-dev pkg-config
make install
gnome-extensions enable superwheel@jamir-boop.github.io
```

Restart GNOME Shell with `Alt`+`F2`, `r`, `Enter` after the first install.

Open **Extensions**, select Superwheel, and use its preferences to change the
step size, hide GNOME's volume OSD, or reverse the scroll direction.

## Install all local features (X11)

```sh
sudo apt install build-essential libx11-dev libxtst6 pkg-config
make install-all
gnome-extensions enable superwheel@jamir-boop.github.io
```

Sign out and back in once to start the optional window helper. Later sessions
start it automatically from `~/.config/autostart/superwheel-window-helper.desktop`.
The install target also disables GNOME's built-in Super mouse modifier and
right-button resize so they do not conflict with the helper. Do not change those
settings by hand afterwards; on Wayland the extension sets them itself.

Run `make check-window-actions` from an X11 session to test its display access
and double-click classifier without changing a window.

The GNOME Extensions package contains only Superwheel's volume feature. The
optional window helper is installed by `make install-window-actions` because it
uses global X11 mouse grabs.

To restore GNOME's default mouse actions later, run:

```sh
gsettings reset org.gnome.desktop.wm.preferences mouse-button-modifier
gsettings reset org.gnome.desktop.wm.preferences resize-with-right-button
```

## Test

`make check` runs the static checks and the pure-logic tests. `make check-wayland`
runs `tests/wayland-session.sh`: it starts a disposable headless GNOME Shell on
Wayland with a private PipeWire null sink, injects Super+wheel and Super+click
with Clutter virtual devices, and checks the volume, the OSD, the four window
actions, that the client gets no Super click and keeps its keyboard focus, that
a click-through overlay is skipped, that the X11 helper does not start, and that
disabling removes the actor and restores the saved settings. It uses
`systemd-run --user --scope -p MemoryMax=4G` and does not touch the live
session.

## License

GPL-2.0-or-later.
