// SPDX-License-Identifier: GPL-2.0-or-later

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MaximizeFlags = {HORIZONTAL: 1, VERTICAL: 2, BOTH: 3};
const extensionSource = fs.readFileSync(path.join(__dirname, '../extension.js'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace('export default class SuperwheelExtension', 'class SuperwheelExtension');
const addMaximizeVertically = vm.runInNewContext(
    `${extensionSource}\naddMaximizeVertically;`, {
        Extension: class {},
        Meta: {MaximizeFlags},
        PopupMenu: {Ornament: {CHECK: 'check'}},
        domain: () => ({gettext: text => text}),
    });

const menuFor = (maximized = 0, canMaximize = true) => {
    const calls = [];
    const items = [];
    const window = {
        frame: {x: 100, y: 200, width: 800, height: 600},
        workArea: {x: 0, y: 32, width: 1920, height: 1048},
        get_maximized: () => maximized,
        can_maximize: () => canMaximize,
        get_frame_rect() { return this.frame; },
        get_work_area_current_monitor() { return this.workArea; },
        move_frame: (...args) => calls.push(['move_frame', ...args]),
        maximize: flags => calls.push(['maximize', flags]),
        unmaximize: flags => calls.push(['unmaximize', flags]),
    };
    addMaximizeVertically({
        addAction(label, activate) {
            const item = {label, activate, ornament: null,
                setOrnament(value) { this.ornament = value; }};
            items.push(item);
            return item;
        },
    }, window);
    return {window, calls, items};
};

// Center in the current work area, including panel space and monitor offsets.
for (const [workArea, frame, position] of [
    [{x: 0, y: 32, width: 1920, height: 1048},
        {x: 100, y: 200, width: 800, height: 600}, [560, 256]],
    [{x: 1980, y: 35, width: 1780, height: 980},
        {x: 2050, y: 400, width: 901, height: 503}, [2420, 274]],
    [{x: -1535, y: -965, width: 1480, height: 890},
        {x: -300, y: -500, width: 601, height: 403}, [-1095, -721]],
]) {
    const {window, calls, items} = menuFor();
    window.workArea = workArea;
    window.frame = frame;
    assert.equal(items[0].label, 'Maximize Vertically');
    assert.equal(items[0].ornament, null);
    assert.deepEqual(calls, []);
    const originalWidth = frame.width;
    items[0].activate();
    assert.deepEqual(calls, [
        ['move_frame', true, ...position],
        ['maximize', MaximizeFlags.VERTICAL],
    ]);
    assert.equal(window.frame.width, originalWidth);
}

// A vertically maximized window keeps its checked restore action without a move.
const restored = menuFor(MaximizeFlags.VERTICAL);
assert.equal(restored.items[0].ornament, 'check');
restored.window.get_frame_rect = () => assert.fail('restore must not read the frame');
restored.window.get_work_area_current_monitor = () =>
    assert.fail('restore must not read the work area');
restored.items[0].activate();
assert.deepEqual(restored.calls, [['unmaximize', MaximizeFlags.VERTICAL]]);

// Keep the existing visibility and check state for all maximize states.
for (const maximized of [0, MaximizeFlags.HORIZONTAL, MaximizeFlags.VERTICAL,
    MaximizeFlags.BOTH]) {
    assert.equal(menuFor(maximized, false).items.length, 0);
}
assert.equal(menuFor(MaximizeFlags.BOTH).items.length, 0);
const horizontal = menuFor(MaximizeFlags.HORIZONTAL);
assert.equal(horizontal.items.length, 1);
assert.equal(horizontal.items[0].ornament, null);
horizontal.items[0].activate();
assert.deepEqual(horizontal.calls, [
    ['move_frame', true, 560, 256],
    ['maximize', MaximizeFlags.VERTICAL],
]);
console.log('window menu centering checks passed');
