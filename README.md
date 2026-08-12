# Superwheel

Hold **Super** and scroll anywhere to change the default output volume. A tiny
persistent X11 helper captures the wheel, while GNOME Shell changes the volume
and shows its native OSD. No command is started per wheel notch.

GNOME 48 on X11 is currently supported. Building requires a C compiler and the
X11 development package (`libx11-dev` on Debian).

```sh
sudo apt install build-essential libx11-dev pkg-config
make install
gnome-extensions enable superwheel@jamir-boop.github.io
```

Restart GNOME Shell with `Alt`+`F2`, `r`, `Enter` after the first install.

Open **Extensions**, select Superwheel, and use its preferences to change the
step size, hide GNOME's volume OSD, or reverse the scroll direction.

Wayland is not supported because compositors intentionally prevent global X11-style
mouse grabs.

## License

GPL-2.0-or-later.
