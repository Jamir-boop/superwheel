// SPDX-License-Identifier: GPL-2.0-or-later

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const extensionSource = fs.readFileSync(path.join(__dirname, '../extension.js'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace('export default class SuperwheelExtension', 'class SuperwheelExtension');
class WindowActor {}
const WindowType = {NORMAL: 0, DIALOG: 1, MODAL_DIALOG: 2, DOCK: 3, POPUP_MENU: 4};
const display = {compositor_modifiers: 0x40};
const {isDoubleClick, isSuperHeld, targetWindow} = vm.runInNewContext(
    `${extensionSource}\n({isDoubleClick, isSuperHeld, targetWindow});`, {
        domain: () => ({gettext: text => text}),
        Extension: class {},
        Gio: {},
        Meta: {WindowActor, WindowType},
        global: {display},
    });

const windowA = {};
const windowB = {};
const click = (window, x, y, time = 0) => ({window, x, y, time});

// Same window, inside the 8 px threshold on both axes.
assert(isDoubleClick(click(windowA, 100, 100), click(windowA, 108, 92)));
assert(isDoubleClick(click(windowA, 100, 100), click(windowA, 100, 100)));
assert(!isDoubleClick(click(windowA, 100, 100), click(windowA, 109, 100)));
assert(!isDoubleClick(click(windowA, 100, 100), click(windowA, 100, 91)));
// Different windows are never a double-click.
assert(!isDoubleClick(click(windowA, 100, 100), click(windowB, 100, 100)));
// More than 400 ms apart is two single clicks.
assert(isDoubleClick(click(windowA, 100, 100, 0), click(windowA, 100, 100, 400)));
assert(!isDoubleClick(click(windowA, 100, 100, 0), click(windowA, 100, 100, 401)));
// The first click of a pair is null.
assert(!isDoubleClick(null, click(windowA, 100, 100)));

// Super is held only when every compositor modifier is in the mask.
assert(isSuperHeld(0x40));
assert(isSuperHeld(0x41));
assert(!isSuperHeld(0x01));
display.compositor_modifiers = 0;
assert(!isSuperHeld(0x40));
display.compositor_modifiers = 0x40;

// A picked actor leads to its window actor. Only normal windows are targets.
function surfaceOf(type, overrideRedirect = false) {
    const window = {
        get_window_type: () => type,
        is_override_redirect: () => overrideRedirect,
    };
    const windowActor = Object.assign(new WindowActor(), {
        get_parent: () => null,
        get_meta_window: () => window,
    });
    return {window, surface: {get_parent: () => ({get_parent: () => windowActor})}};
}

for (const type of [WindowType.NORMAL, WindowType.DIALOG, WindowType.MODAL_DIALOG]) {
    const {window, surface} = surfaceOf(type);
    assert.equal(targetWindow(surface), window);
}
for (const type of [WindowType.DOCK, WindowType.POPUP_MENU])
    assert.equal(targetWindow(surfaceOf(type).surface), null);
assert.equal(targetWindow(surfaceOf(WindowType.NORMAL, true).surface), null);
// Shell UI and the empty desktop have no window actor above them.
assert.equal(targetWindow({get_parent: () => ({get_parent: () => null})}), null);
assert.equal(targetWindow(null), null);

console.log('wayland click classifier checks passed');
