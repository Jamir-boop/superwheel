// SPDX-License-Identifier: GPL-2.0-or-later

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const extensionSource = fs.readFileSync(path.join(__dirname, '../extension.js'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace('export default class SuperwheelExtension', 'class SuperwheelExtension');
const isDoubleClick = vm.runInNewContext(
    `${extensionSource}\nisDoubleClick;`, {
        domain: () => ({gettext: text => text}),
        Extension: class {},
        Gio: {},
        Meta: {},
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

console.log('wayland click classifier checks passed');
