#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Run tests/wayland.js in a disposable headless GNOME Shell on Wayland.
# Everything lives in a temporary directory: the extension copy, HOME,
# the session bus, PipeWire (with a null sink) and the shell's runtime
# directory. The live session is not touched.
#
# Usage: tests/wayland-session.sh   (from the repository root)

set -eu

dir=$(dirname "$0")
root=$(cd "$dir/.." && pwd)
tmp=$(mktemp -d)
pid=

cleanup() {
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
    rm -rf -- "${tmp:?}"
}
trap cleanup EXIT INT TERM

mkdir -p "$tmp/home" "$tmp/config" "$tmp/cache" "$tmp/runtime" \
    "$tmp/data/gnome-shell/extensions/superwheel@jamir-boop.github.io/schemas"
chmod 700 "$tmp/runtime"

ext="$tmp/data/gnome-shell/extensions/superwheel@jamir-boop.github.io"
install -m644 "$root/extension.js" "$root/metadata.json" "$root/prefs.js" \
    "$root/stylesheet.css" "$ext/"
install -m644 "$root"/schemas/*.xml "$ext/schemas/"
glib-compile-schemas "$ext/schemas"

# A private PipeWire (stock config) with one null sink for the volume test.
python3 - "$tmp/pipewire.conf" <<'PY'
import sys
s = open('/usr/share/pipewire/pipewire.conf').read()
s += """
context.objects = [
    { factory = adapter
      args = {
          factory.name = support.null-audio-sink
          node.name = "superwheel-test"
          node.description = "Superwheel Test Sink"
          media.class = Audio/Sink
          object.linger = true
          audio.position = [ FL FR ]
      }
    }
]
"""
open(sys.argv[1], 'w').write(s)
PY

# Shell's built-in test windows do not report client input events. This
# client logs every button press, focus change and pointer crossing it
# receives. With the argument "extra" it opens two more windows and a
# click-through overlay.
cat > "$tmp/client.js" <<'JS'
imports.gi.versions.Gtk = '3.0';
const {Gtk, Gdk} = imports.gi;
const cairo = imports.cairo;
Gtk.init(null);

function open(name, overlay = false) {
    const window = new Gtk.Window({
        title: name, decorated: !overlay,
        default_width: overlay ? 400 : 640, default_height: overlay ? 300 : 480,
    });
    window.add_events(Gdk.EventMask.BUTTON_PRESS_MASK |
        Gdk.EventMask.ENTER_NOTIFY_MASK | Gdk.EventMask.LEAVE_NOTIFY_MASK);
    window.connect('button-press-event', (_window, event) => {
        if (event.get_event_type() === Gdk.EventType.BUTTON_PRESS)
            print(`SW-CLIENT button ${event.get_button()[1]}`);
        return true;
    });
    if (!overlay) {
        window.connect('notify::is-active', () =>
            print(`SW-CLIENT focus ${name} ${window.is_active}`));
        for (const crossing of ['enter', 'leave']) {
            window.connect(`${crossing}-notify-event`, () => {
                print(`SW-CLIENT crossing ${name} ${crossing}`);
                return false;
            });
        }
    }
    window.show_all();
    // An empty input region: clicks go to the window below.
    if (overlay)
        window.input_shape_combine_region(new cairo.Region());
}

if (ARGV[0] === 'extra') {
    open('sw-above');
    open('sw-below');
    open('sw-overlay', true);
} else {
    for (let i = 0; i < 5; i++)
        open(`sw-${i}`);
}
Gtk.main();
JS

cat > "$tmp/run.sh" <<EOF
#!/bin/sh
export HOME="$tmp/home"
export XDG_CONFIG_HOME="$tmp/config"
export XDG_DATA_HOME="$tmp/data"
export XDG_CACHE_HOME="$tmp/cache"
export XDG_RUNTIME_DIR="$tmp/runtime"
export SW_CLIENT="$tmp/client.js"
export GNOME_SHELL_SESSION_MODE=user
export PIPEWIRE_DEBUG=0
export PULSE_SERVER=unix:"$tmp/runtime/pulse/native"
# Start with different values so disable must restore both preferences.
gsettings set org.gnome.desktop.wm.preferences mouse-button-modifier '<Alt>'
gsettings set org.gnome.desktop.wm.preferences resize-with-right-button true
pipewire -c "$tmp/pipewire.conf" >"$tmp/pipewire.log" 2>&1 &
pw=\$!
pipewire-pulse >"$tmp/pulse.log" 2>&1 &
pp=\$!
wireplumber >"$tmp/wireplumber.log" 2>&1 &
wp=\$!
sleep 2
gnome-shell --headless --wayland --no-x11 --virtual-monitor 1920x1080 \\
    --automation-script "${SW_SCRIPT:-$root/tests/wayland.js}"
rc=\$?
kill \$wp \$pp \$pw 2>/dev/null
wait 2>/dev/null
exit \$rc
EOF
chmod +x "$tmp/run.sh"

# dbus-run-session activates dconf-service with its own environment, so the
# disposable dirs must be set here too, or the test writes the real dconf.
env HOME="$tmp/home" XDG_CONFIG_HOME="$tmp/config" XDG_DATA_HOME="$tmp/data" \
    XDG_CACHE_HOME="$tmp/cache" XDG_RUNTIME_DIR="$tmp/runtime" \
    dbus-run-session -- "$tmp/run.sh" > "$tmp/shell.log" 2>&1 &
pid=$!

# The automation script prints its verdict; the shell exits after finish().
while kill -0 "$pid" 2>/dev/null; do
    sleep 1
done
wait "$pid" || status=$?
pid=

grep -E 'SW-TEST|SW-CLIENT' "$tmp/shell.log" || true
if grep -q 'SW-TEST FAIL\|Script failed\|JS ERROR' "$tmp/shell.log" || \
   [ "${status:-0}" -ne 0 ]; then
    echo "--- shell log ---"
    cat "$tmp/shell.log"
    exit 1
fi
if ! grep -q 'SW-TEST done failures=0' "$tmp/shell.log"; then
    echo "--- shell log ---"
    cat "$tmp/shell.log"
    exit 1
fi
# The client must keep its keyboard focus while Super is held, see one pointer
# leave and one enter around a stationary hold (no churn), and get no button
# press except the plain middle click.
if ! awk '
    /SW-TEST focus start/ { watch = 1 }
    /SW-TEST focus end/ { watch = 0 }
    /^SW-CLIENT focus / { logged++; if (watch && $4 == "false") lost++ }
    /SW-TEST crossing start/ { crossing = 1; events = "" }
    /SW-TEST crossing end/ { crossing = 0; holds++; if (events != " leave enter") churn++ }
    /^SW-CLIENT crossing / { if (crossing) events = events " " $4 }
    /SW-TEST plain click/ { plain = 1 }
    /^SW-CLIENT button / { presses++; if (plain && $3 == 2) middle++ }
    END { exit !(logged && !lost && holds == 1 && !churn && presses == 1 && middle == 1) }
' "$tmp/shell.log"; then
    echo 'Expected no focus loss, no pointer churn and only the plain middle click in the client'
    exit 1
fi
echo "Wayland session checks passed"
