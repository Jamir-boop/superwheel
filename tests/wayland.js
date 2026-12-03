/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// GNOME Shell automation script: drives the Superwheel Wayland path in a
// headless shell. Run through tests/wayland-session.sh, which installs the
// extension into a disposable XDG_DATA_HOME, starts a private PipeWire with a
// null sink, and starts
// `gnome-shell --headless --wayland --virtual-monitor 1920x1080`.
//
// Input is injected with Clutter virtual devices. The Super key must be sent
// by evdev keycode: mutter consumes the Super keysym itself as the overlay
// key before any shell handler sees it. Button grabs need the overview
// hidden, because the overview's stage grab wins over mutter's window grabs.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

const UUID = 'superwheel@jamir-boop.github.io';
const KEY_SUPER = 125; // KEY_LEFTMETA

export var METRICS = {};

let failures = 0;
let pointer;
let keyboard;
let control;

function check(name, condition, detail = '') {
    if (condition)
        console.log(`SW-TEST PASS ${name}`);
    else {
        failures++;
        console.log(`SW-TEST FAIL ${name} ${detail}`);
    }
}

function sleep(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

async function waitFor(predicate, timeoutMs = 4000) {
    const start = GLib.get_monotonic_time();
    while (GLib.get_monotonic_time() - start < timeoutMs * 1000) {
        if (predicate())
            return true;
        await sleep(50);
    }
    return false;
}

async function hideOverview() {
    if (!Main.overview.visible)
        return;
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible);
}

function injectKey(pressed) {
    keyboard.notify_key(GLib.get_monotonic_time(), KEY_SUPER,
        pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
}

function injectButton(button, pressed) {
    pointer.notify_button(GLib.get_monotonic_time(), button,
        pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
}

function injectWheel(direction) {
    pointer.notify_discrete_scroll(GLib.get_monotonic_time(), direction,
        Clutter.ScrollSource.WHEEL);
}

function injectMotion(x, y) {
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
}

function extension() {
    return Main.extensionManager.lookup(UUID)?.stateObj ?? null;
}

function normalWindows() {
    return global.display.list_all_windows()
        .filter(w => w.get_window_type() === Meta.WindowType.NORMAL);
}

function sinkVolume() {
    return control?.get_default_sink()?.volume ?? -1;
}

async function superWheel(direction) {
    injectKey(true);
    await sleep(40);
    injectWheel(direction);
    await sleep(40);
    injectKey(false);
    await sleep(200);
}

async function movePointerToWindow(window) {
    const frame = window.get_frame_rect();
    injectMotion(Math.round(frame.x + frame.width / 2),
        Math.round(frame.y + frame.height / 2));
    await sleep(150);
}

async function volumeTests() {
    const ext = extension();
    const step = Math.round(control.get_vol_max_norm() *
        ext._settings.get_uint('volume-step') / 100);

    const start = sinkVolume();
    check('default sink is available', start >= 0, `volume=${start}`);

    await superWheel(Clutter.ScrollDirection.UP);
    const up = sinkVolume();
    check('Super+wheel up raises the volume', up > start,
        `start=${start} up=${up} step=${step}`);
    check('Super+wheel shows the OSD',
        Main.osdWindowManager._osdWindows.some(osd => osd.visible));

    await superWheel(Clutter.ScrollDirection.DOWN);
    check('Super+wheel down lowers the volume', sinkVolume() < up,
        `up=${up} now=${sinkVolume()}`);

    await hideOverview();
    injectMotion(5, 1070);
    await sleep(150);
    const desktop = sinkVolume();
    await superWheel(Clutter.ScrollDirection.UP);
    check('Super+wheel works over the desktop', sinkVolume() > desktop,
        `before=${desktop} after=${sinkVolume()}`);

    injectMotion(960, 10);
    await sleep(150);
    const panel = sinkVolume();
    await superWheel(Clutter.ScrollDirection.DOWN);
    check('Super+wheel works over the panel', sinkVolume() < panel,
        `before=${panel} after=${sinkVolume()}`);
}

async function windowTests() {
    const [first, second] = normalWindows();
    first.move_frame(true, 40, 40);
    second.move_frame(true, 300, 300);
    second.activate(global.get_current_time());
    await hideOverview();
    await sleep(300);
    check('pointer is over the test window',
        global.display.focus_window === second);

    // Super+left drag moves the window.
    await movePointerToWindow(second);
    const startX = second.get_frame_rect().x;
    injectKey(true);
    await sleep(60);
    injectButton(Clutter.BUTTON_PRIMARY, true);
    await sleep(150);
    const live = second.get_frame_rect();
    injectMotion(Math.round(live.x + live.width / 2) + 120,
        Math.round(live.y + live.height / 2) + 80);
    await sleep(150);
    injectButton(Clutter.BUTTON_PRIMARY, false);
    await sleep(60);
    injectKey(false);
    await sleep(400);
    check('Super+left drag moves the window',
        second.get_frame_rect().x > startX,
        `start=${startX} now=${second.get_frame_rect().x}`);

    // Super+left double-click toggles maximize and restore.
    await hideOverview();
    await sleep(500);
    await movePointerToWindow(second);
    injectKey(true);
    await sleep(60);
    for (let i = 0; i < 2; i++) {
        injectButton(Clutter.BUTTON_PRIMARY, true);
        await sleep(70);
        injectButton(Clutter.BUTTON_PRIMARY, false);
        await sleep(70);
    }
    injectKey(false);
    await sleep(500);
    check('Super+left double-click maximizes',
        second.get_maximized() === Meta.MaximizeFlags.BOTH,
        `maximized=${second.get_maximized()}`);

    await hideOverview();
    await sleep(500);
    await movePointerToWindow(second);
    injectKey(true);
    await sleep(60);
    for (let i = 0; i < 2; i++) {
        injectButton(Clutter.BUTTON_PRIMARY, true);
        await sleep(70);
        injectButton(Clutter.BUTTON_PRIMARY, false);
        await sleep(70);
    }
    injectKey(false);
    await sleep(500);
    check('Super+left double-click restores',
        second.get_maximized() !== Meta.MaximizeFlags.BOTH,
        `maximized=${second.get_maximized()}`);

    // Super+right opens the window menu.
    await hideOverview();
    await sleep(300);
    await movePointerToWindow(second);
    injectKey(true);
    await sleep(60);
    injectButton(Clutter.BUTTON_SECONDARY, true);
    await sleep(100);
    injectButton(Clutter.BUTTON_SECONDARY, false);
    await sleep(60);
    injectKey(false);
    await sleep(500);
    const menu = Main.wm._windowMenuManager?._manager?.activeMenu ?? null;
    check('Super+right opens the window menu', menu !== null);
    menu?.close();
    await sleep(300);

    // Super+middle closes the window. Click in the outer thirds: mutter's
    // resize grab covers all but the centre ninth of a window.
    await hideOverview();
    await sleep(300);
    const mf = second.get_frame_rect();
    injectMotion(mf.x + Math.round(mf.width / 4),
        mf.y + Math.round(mf.height / 2));
    await sleep(150);
    injectKey(true);
    await sleep(60);
    injectButton(Clutter.BUTTON_MIDDLE, true);
    await sleep(100);
    injectButton(Clutter.BUTTON_MIDDLE, false);
    await sleep(60);
    injectKey(false);
    check('Super+middle closes the window',
        await waitFor(() => !normalWindows().includes(second), 3000),
        'window is still open');
}

export async function run() {
    console.log('SW-TEST starting');

    // The shell enables extensions from dconf before this script runs, with
    // a saved value that may be a leftover. Reset both keys to the schema
    // defaults, then enable so the extension saves and later restores them.
    const wmPrefs = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    Main.extensionManager.enableExtension(UUID);
    await Main.extensionManager._enableAllExtensions();
    await waitFor(() => extension() !== null, 5000);
    const first = extension();
    first?.disable();
    await sleep(300);
    wmPrefs.reset('mouse-button-modifier');
    wmPrefs.reset('resize-with-right-button');
    await sleep(300);
    if (first) {
        first.enable();
        await sleep(300);
    } else {
        Main.extensionManager.enableExtension(UUID);
        await Main.extensionManager._enableAllExtensions();
        await waitFor(() => extension() !== null, 5000);
    }

    const ext = extension();
    check('extension is enabled on Wayland', ext !== null);
    if (!ext)
        return;
    await sleep(300);

    check('extension sets the Super mouse modifier',
        wmPrefs.get_string('mouse-button-modifier') === '<Super>',
        wmPrefs.get_string('mouse-button-modifier'));
    check('extension clears right-button resize',
        wmPrefs.get_boolean('resize-with-right-button') === false);
    check('the X11 helper is not started', !ext._process);

    control = ext._control;
    await waitFor(() => control.get_default_sink() !== null, 5000);

    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    await sleep(200);

    await volumeTests();

    await Scripting.createTestWindow({width: 640, height: 480});
    await Scripting.createTestWindow({width: 640, height: 480});
    await Scripting.waitTestWindows();
    await sleep(300);
    check('two test windows exist', normalWindows().length === 2,
        `count=${normalWindows().length}`);
    if (normalWindows().length < 2)
        return;

    await windowTests();

    await Scripting.destroyTestWindows();

    // Disabling restores the saved preferences.
    ext.disable();
    check('disabling restores the mouse modifier',
        wmPrefs.get_string('mouse-button-modifier') === '<Super>',
        wmPrefs.get_string('mouse-button-modifier'));
    check('disabling restores right-button resize',
        wmPrefs.get_boolean('resize-with-right-button') === false);
}

export function finish() {
    console.log(`SW-TEST done failures=${failures}`);
    if (failures > 0)
        throw new Error(`${failures} Superwheel Wayland checks failed`);
}
