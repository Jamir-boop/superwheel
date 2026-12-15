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

    // WirePlumber sets the null sink to 40% only after it starts, which can be
    // after this script. Start from 50%, so that the wheel can always raise it.
    const sink = control.get_default_sink();
    if (sink) {
        sink.volume = Math.round(control.get_vol_max_norm() / 2);
        sink.push_volume();
        await sleep(500);
    }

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

function pointerOnButtonActor() {
    const seat = global.stage.context.get_backend().get_default_seat();
    return !global.stage.get_grab_actor() &&
        global.stage.get_device_actor(seat.get_pointer(), null) === extension()._buttonActor;
}

async function windowTests() {
    const [first, second, third, fourth, fifth] = normalWindows();
    first.move_frame(true, 40, 40);
    second.move_frame(true, 300, 300);
    second.activate(global.get_current_time());
    await hideOverview();
    await sleep(300);
    check('pointer is over the test window',
        global.display.focus_window === second);

    await movePointerToWindow(second);
    const volume = sinkVolume();
    console.log('SW-TEST focus start');
    console.log('SW-TEST crossing start');
    injectKey(true);
    await sleep(250);
    check('stationary pointer switches to the actor without a grab', pointerOnButtonActor());
    injectWheel(Clutter.ScrollDirection.UP);
    await sleep(700);
    injectKey(false);
    await sleep(300);
    console.log('SW-TEST crossing end');
    console.log('SW-TEST focus end');
    check('Super+wheel works over a window', sinkVolume() > volume);
    check('releasing Super hides the actor', !extension()._buttonActor.mapped);

    // Super+left drag moves the window.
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
    check('pointer actor before Super+right', pointerOnButtonActor());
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

    for (const [window, position] of [[second, 'center'], [third, 'maximized'],
        [fourth, 'edge'], [fifth, 'fullscreen']]) {
        if (position === 'center') {
            first.move_frame(true, 1200, 40);
            first.activate(global.get_current_time());
        } else {
            window.activate(global.get_current_time());
        }
        if (position === 'maximized') {
            window.maximize(Meta.MaximizeFlags.BOTH);
            check('window is maximized', await waitFor(() =>
                window.get_maximized() === Meta.MaximizeFlags.BOTH));
        } else if (position === 'fullscreen') {
            window.make_fullscreen();
            check('window is fullscreen', await waitFor(() => window.is_fullscreen()));
        }
        await sleep(400);
        const frame = window.get_frame_rect();
        injectMotion(frame.x + (position === 'edge' ? 15 : frame.width / 2),
            frame.y + frame.height / 2);
        await sleep(150);
        if (position === 'center') {
            check('another window has focus', global.display.focus_window === first);
            console.log('SW-TEST focus start');
        }
        injectKey(true);
        await sleep(60);
        check(`pointer actor at ${position}`,
            pointerOnButtonActor());
        injectButton(Clutter.BUTTON_MIDDLE, true);
        await sleep(100);
        injectButton(Clutter.BUTTON_MIDDLE, false);
        await sleep(60);
        injectKey(false);
        check(`Super+middle closes the window (${position})`,
            await waitFor(() => !normalWindows().includes(window)));
        if (position === 'center') {
            await sleep(300);
            console.log('SW-TEST focus end');
            check('other window keeps focus', global.display.focus_window === first);
        }
    }

    await sleep(400);
    await movePointerToWindow(first);
    console.log('SW-TEST plain click');
    injectButton(Clutter.BUTTON_MIDDLE, true);
    await sleep(100);
    injectButton(Clutter.BUTTON_MIDDLE, false);
    await sleep(200);
    check('plain middle click leaves the window open', normalWindows().includes(first));
    return first;
}

function windowByTitle(title) {
    return global.display.list_all_windows().find(w => w.get_title() === title);
}

// The window that a plain click at this point would reach.
function windowAt(x, y) {
    let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
    while (actor && !(actor instanceof Meta.WindowActor))
        actor = actor.get_parent();
    return actor?.get_meta_window();
}

async function clickButton(button) {
    injectButton(button, true);
    await sleep(100);
    injectButton(button, false);
    await sleep(60);
}

// The target is the window that a plain click would reach, so a window above
// the target takes over when the pointer moves onto it while Super is held.
async function overlapTests(below) {
    const ext = extension();
    const above = windowByTitle('sw-above');
    below.move_frame(true, 200, 200);
    above.move_frame(true, 600, 400);
    windowByTitle('sw-below').move_frame(true, 1250, 560);
    windowByTitle('sw-overlay').move_frame(true, 1500, 40);
    above.activate(global.get_current_time());
    await hideOverview();
    await sleep(400);

    injectMotion(250, 250);
    await sleep(150);
    injectKey(true);
    await sleep(100);
    check('overlap: the target is the window under the pointer',
        ext._buttonTarget === below && pointerOnButtonActor());

    console.log('SW-TEST focus start');
    injectMotion(700, 500);
    await sleep(150);
    check('overlap: the target moves to the window above',
        ext._buttonTarget === above && pointerOnButtonActor());
    injectMotion(250, 250);
    await sleep(150);
    check('overlap: the target moves back to the window below',
        ext._buttonTarget === below && pointerOnButtonActor());
    injectMotion(700, 500);
    await sleep(150);
    console.log('SW-TEST focus end');

    await clickButton(Clutter.BUTTON_MIDDLE);
    check('overlap: Super+middle closes the window above',
        await waitFor(() => !windowByTitle('sw-above')));
    check('overlap: the window below stays open', normalWindows().includes(below));
    check('overlap: the window below becomes the target',
        await waitFor(() => ext._buttonTarget === below && pointerOnButtonActor()));
    injectKey(false);
    await sleep(300);
}

// An always-above window with an empty input region passes clicks through, so
// the target is the window below it.
async function clickThroughTests(parked) {
    const ext = extension();
    const below = windowByTitle('sw-below');
    const overlay = windowByTitle('sw-overlay');
    parked.move_frame(true, 1250, 100);
    below.move_frame(true, 200, 200);
    below.activate(global.get_current_time());
    overlay.make_above();
    overlay.move_frame(true, 300, 250);
    await hideOverview();
    await sleep(400);

    injectMotion(500, 400);
    await sleep(150);
    check('click-through: a plain click would reach the window below',
        overlay.is_above() && windowAt(500, 400) === below);
    injectKey(true);
    await sleep(100);
    check('click-through: the target is the window below the overlay',
        ext._buttonTarget === below && pointerOnButtonActor());

    const startX = below.get_frame_rect().x;
    const overlayX = overlay.get_frame_rect().x;
    injectButton(Clutter.BUTTON_PRIMARY, true);
    await sleep(150);
    injectMotion(600, 450);
    await sleep(150);
    injectButton(Clutter.BUTTON_PRIMARY, false);
    await sleep(300);
    check('click-through: Super+left drag moves the window below',
        below.get_frame_rect().x > startX && overlay.get_frame_rect().x === overlayX,
        `below=${startX}>${below.get_frame_rect().x} overlay=${overlay.get_frame_rect().x}`);

    await clickButton(Clutter.BUTTON_MIDDLE);
    check('click-through: Super+middle closes the window below',
        await waitFor(() => !windowByTitle('sw-below')));
    check('click-through: the overlay stays open', windowByTitle('sw-overlay') !== undefined);
    injectKey(false);
    await sleep(300);
}

export async function run() {
    console.log('SW-TEST starting');

    const wmPrefs = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    Main.extensionManager.enableExtension(UUID);
    await Main.extensionManager._enableAllExtensions();
    await waitFor(() => extension() !== null, 5000);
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

    const client = Gio.Subprocess.new(['gjs', GLib.getenv('SW_CLIENT')],
        Gio.SubprocessFlags.NONE);
    check('five test windows exist', await waitFor(() => normalWindows().length === 5));
    if (normalWindows().length !== 5) {
        client.force_exit();
        return;
    }
    await sleep(300);
    const first = await windowTests();

    const extra = Gio.Subprocess.new(['gjs', GLib.getenv('SW_CLIENT'), 'extra'],
        Gio.SubprocessFlags.NONE);
    const extraTitles = ['sw-above', 'sw-below', 'sw-overlay'];
    check('extra test windows exist',
        await waitFor(() => extraTitles.every(windowByTitle)));
    await sleep(500);
    if (extraTitles.every(windowByTitle)) {
        await overlapTests(first);
        await clickThroughTests(first);
    }
    extra.force_exit();

    await movePointerToWindow(first);
    injectKey(true);
    await sleep(100);
    check('actor active before disable', ext._buttonActor.mapped);
    let destroyed = false;
    ext._buttonActor.connect('destroy', () => { destroyed = true; });
    const timer = ext._modifierTimer;
    ext.disable();
    check('disable removes grab, actor and timer', !global.stage.get_grab_actor() &&
        destroyed && !GLib.MainContext.default().find_source_by_id(timer));
    injectKey(false);
    client.force_exit();
    check('disabling restores the mouse modifier',
        wmPrefs.get_string('mouse-button-modifier') === '<Alt>',
        wmPrefs.get_string('mouse-button-modifier'));
    check('disabling restores right-button resize',
        wmPrefs.get_boolean('resize-with-right-button'));
}

export function finish() {
    console.log(`SW-TEST done failures=${failures}`);
    if (failures > 0)
        throw new Error(`${failures} Superwheel Wayland checks failed`);
}
