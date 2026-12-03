// SPDX-License-Identifier: GPL-2.0-or-later

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Signals {
    handlers = new Map();
    connect(signal, callback) {
        const id = Symbol(signal);
        this.handlers.set(id, {signal, callback});
        return id;
    }
    disconnect(id) {
        assert(this.handlers.delete(id));
    }
    emit(signal, ...args) {
        for (const handler of [...this.handlers.values()]) {
            if (handler.signal === signal)
                handler.callback(this, ...args);
        }
    }
    connectObject(signal, callback, owner) {
        const id = this.connect(signal, callback);
        owner.connect('destroy', () => this.disconnect(id));
    }
}

class Actor extends Signals {
    children = [];
    styleClasses = new Set();
    visible = true;
    mapped = true;
    hover = false;
    constructor(properties = {}) {
        super();
        Object.assign(this, properties);
    }
    add_child(child) { this.children.push(child); child.parent = this; }
    remove_child(child) { this.children.splice(this.children.indexOf(child), 1); }
    insert_child_at_index(child, index) { this.children.splice(index, 0, child); }
    get_parent() { return this.parent; }
    add_style_class_name(name) {
        assert(!this.disposing);
        this.styleClasses.add(name);
    }
    remove_style_class_name(name) {
        assert(!this.disposing);
        this.styleClasses.delete(name);
    }
    has_style_class_name(name) { return this.styleClasses.has(name); }
    show() {
        if (!this.visible) {
            this.visible = true;
            this.emit('notify::visible');
        }
        if (!this.mapped) {
            this.mapped = true;
            this.emit('notify::mapped');
        }
    }
    hide() {
        if (this.mapped) {
            this.mapped = false;
            this.emit('notify::mapped');
        }
        if (this.hover) {
            this.hover = false;
            this.emit('notify::hover');
        }
        if (this.visible) {
            this.visible = false;
            this.emit('notify::visible');
        }
    }
    set(properties) { Object.assign(this, properties); }
    destroy() {
        assert(!this.destroyed);
        const hovered = this.hover;
        this.hover = false;
        if (hovered)
            this.emit('notify::hover');
        this.mapped = false;
        this.emit('notify::mapped');
        this.disposing = true;
        this.emit('destroy');
        this.destroyed = true;
    }
}

class Message extends Actor {
    constructor() {
        super();
        const content = new Actor();
        this.titleLabel = new Actor({width: 20,
            clutter_text: {set() {}, get_preferred_width: () => [0, 10]}});
        content.add_child(this.titleLabel);
        this._header = new Actor({expandButton: new Actor()});
        this.child = new Actor();
        this.child.add_child(this._header);
        this.child.add_child(content);
    }
    addMediaControl() { return {child: {}}; }
}

let nextTimer = 1;
const timers = new Map();
const addTimer = callback => {
    const id = nextTimer++;
    timers.set(id, callback);
    return id;
};
const GLib = {
    SOURCE_REMOVE: false,
    Source: {remove: id => assert(timers.delete(id))},
    timeout_add: (_priority, _timeout, callback) => addTimer(callback),
    idle_add: (_priority, callback) => addTimer(callback),
};

class Osd extends Actor {
    showCalls = 0;
    constructor() {
        super();
        this._hbox = new Actor();
        this._vbox = new Actor();
        this._icon = new Actor();
        this._hbox.add_child(this._icon);
        this._hbox.add_child(this._vbox);
        this._hideTimeoutId = addTimer(() => {});
    }
    show() {
        this.showCalls++;
        super.show();
        if (this._hideTimeoutId)
            GLib.Source.remove(this._hideTimeoutId);
        this._hideTimeoutId = addTimer(() => {
            this._hideTimeoutId = 0;
            this.hide();
        });
    }
    cancel() {
        if (!this._hideTimeoutId)
            return;
        GLib.Source.remove(this._hideTimeoutId);
        this._hideTimeoutId = 0;
        this.hide();
    }
}

const source = new Signals();
const osdWindowManager = {
    _osdWindows: [],
    show(monitorIndex, ...args) {
        if (this.failNextShow) {
            this.failNextShow = false;
            throw new Error('native show failed');
        }
        this.lastRequest = {monitorIndex, args};
        for (let i = 0; i < this._osdWindows.length; i++) {
            if (monitorIndex === -1 || monitorIndex === i)
                this._osdWindows[i].show();
            else
                this._osdWindows[i].cancel();
        }
    },
};
class InjectionManager {
    saved = [];
    overrideMethod(object, name, createOverride) {
        this.saved.push({object, name, original: object[name]});
        object[name] = createOverride(object[name]);
    }
    clear() {
        for (const {object, name, original} of this.saved)
            object[name] = original;
        this.saved = [];
    }
}
const Main = {
    panel: {statusArea: {dateMenu: {_messageList: {_messageView: {_mediaSource: source}}}}},
    osdWindowManager,
};
const extensionSource = fs.readFileSync(path.join(__dirname, '../extension.js'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace('export default class SuperwheelExtension', 'class SuperwheelExtension');
const SuperwheelExtension = vm.runInNewContext(`${extensionSource}\nSuperwheelExtension;`, {
    Main, GLib,
    Extension: class { getSettings() { return {}; } },
    InjectionManager,
    Gio: {Settings: class {}, ThemedIcon: class {}},
    GObject: {signal_lookup: () => 0, signal_add_emission_hook: () => 0},
    getMixerControl: () => ({}),
    domain: () => ({gettext: text => text}),
    global: {display: {}},
    Meta: {is_wayland_compositor: () => false},
    WindowMenu: {WindowMenu: class {}, WindowMenuManager: class {}},
    MessageList: {Message},
    St: {Widget: Actor, BoxLayout: Actor},
    Clutter: {BinLayout: class {}, ActorAlign: {START: 0, END: 1, CENTER: 2},
        Orientation: {HORIZONTAL: 0, VERTICAL: 1}},
    Pango: {EllipsizeMode: {NONE: 0}},
});

const player = () => Object.assign(new Signals(), {
    canPlay: true, status: 'Playing', trackTitle: 'Track', trackArtists: [],
    source: {}, canGoPrevious: true, canGoNext: true,
});
const start = () => {
    const extension = new SuperwheelExtension();
    extension._startHelper = () => {};
    extension.enable();
    return extension;
};
const hover = card => { card.hover = true; card.emit('notify::hover'); };

// All monitor cards disappear; only the held native OSD timer must restart.
let extension = start();
let removed = player();
source.players = [removed];
const osds = [new Osd(), new Osd()];
Main.osdWindowManager._osdWindows = osds;
extension._showMedia();
const cards = [...extension._mediaCards.values()];
const untouchedTimer = osds[1]._hideTimeoutId;
hover(cards[0]);
assert.equal(osds[0]._hideTimeoutId, 0);
source.emit('player-removed', removed);
assert(cards.every(card => card.destroyed));
assert.equal(extension._mediaCards.size, 0);
assert.equal(removed.handlers.size, 0);
assert(osds[0]._hideTimeoutId);
assert.equal(osds[1]._hideTimeoutId, untouchedTimer);
assert.equal(extension._mediaHideId, 0);
source.emit('player-removed', removed);
assert.equal(osds[0].showCalls, 1);
timers.get(osds[0]._hideTimeoutId)();
assert.equal(osds[0].visible, false);
extension.disable();
extension.disable();
assert.equal(source.handlers.size, 0);
extension._removeMediaPlayer(removed);

// A different player's hovered card keeps its OSD and media dismissal held.
extension = start();
removed = player();
const remaining = player();
const first = new Osd();
const second = new Osd();
const oldCard = extension._createMediaCard(first, removed);
const keptCard = extension._createMediaCard(second, remaining);
hover(oldCard);
hover(keptCard);
source.emit('player-removed', removed);
assert(oldCard.destroyed && !keptCard.destroyed);
assert.equal(extension._mediaCards.get(second), keptCard);
assert.equal(second._hideTimeoutId, 0);
assert.equal(extension._mediaHideId, 0);
source.emit('player-removed', removed);
assert.equal(first.showCalls, 1);

// When the remaining card loses hover, normal timers resume and stay intact.
keptCard.hover = false;
keptCard.emit('notify::hover');
const mediaTimer = extension._mediaHideId;
const nativeTimer = second._hideTimeoutId;
assert(mediaTimer && nativeTimer);
source.emit('player-removed', removed);
assert.equal(extension._mediaHideId, mediaTimer);
assert.equal(second._hideTimeoutId, nativeTimer);
hover(keptCard);
extension.disable();
extension.disable();
assert(keptCard.destroyed && second._hideTimeoutId);
assert.equal(extension._mediaHideId, 0);
assert.equal(source.handlers.size, 0);
source.emit('player-removed', remaining);

// Removal restarts media dismissal if a non-hovered card remains.
extension = start();
removed = player();
const third = new Osd();
const fourth = new Osd();
hover(extension._createMediaCard(third, removed));
extension._createMediaCard(fourth, remaining);
source.emit('player-removed', removed);
assert(extension._mediaHideId);
extension.disable();
assert.equal(source.handlers.size, 0);

const topClass = 'superwheel-osd-top';
const freshOsd = (xAlign, yAlign) => {
    const osd = new Osd();
    osd.cancel();
    osd.x_align = xAlign;
    osd.y_align = yAlign;
    osd._hbox.add_style_class_name('other-extension');
    return osd;
};
const assertTop = osd => {
    assert.deepEqual([osd.x_align, osd.y_align], [2, 0]);
    assert(osd._hbox.has_style_class_name(topClass));
};
const assertPosition = (osd, xAlign, yAlign, hadTopClass = false) => {
    assert.deepEqual([osd.x_align, osd.y_align], [xAlign, yAlign]);
    assert.equal(osd._hbox.has_style_class_name(topClass), hadTopClass);
    assert(osd._hbox.has_style_class_name('other-extension'));
    assert(![...osd.handlers.values()].some(({signal}) => signal === 'notify::visible'));
};
const nativeShow = osdWindowManager.show;
const stream = {volume: 50, is_muted: false};
const showSuperwheel = () => extension._showOsd(stream, 100, 100);

// Every monitor is top-centered even without a player; original state is saved once.
source.players = [];
extension = start();
const landscape = freshOsd(0, 1);
const portrait = freshOsd(1, 2);
portrait._hbox.add_style_class_name(topClass);
osdWindowManager._osdWindows = [landscape, portrait];
showSuperwheel();
assert.equal(osdWindowManager.lastRequest.monitorIndex, -1);
assert.deepEqual(osdWindowManager.lastRequest.args.slice(1), [null, 0.5, 1]);
assert.equal(extension._mediaCards.size, 0);
assertTop(landscape);
assertTop(portrait);
const savedPosition = extension._osdPositions.get(landscape);
landscape.x_align = 1;
showSuperwheel();
assertTop(landscape);
assert.equal(extension._osdPositions.get(landscape), savedPosition);
assert.equal(landscape.handlers.size, 2);

// Native dismissal restores state; a new monitor gets its own placement next time.
const hideTimer = landscape._hideTimeoutId;
const hideCallback = timers.get(hideTimer);
const portraitTimer = portrait._hideTimeoutId;
timers.delete(hideTimer);
hideCallback();
assertPosition(landscape, 0, 1);
assert.equal(portrait._hideTimeoutId, portraitTimer);
assert.equal(landscape.handlers.size, 0);
assert(!extension._osdPositions.has(landscape));
const addedMonitor = freshOsd(0, 2);
osdWindowManager._osdWindows.push(addedMonitor);
showSuperwheel();
assertTop(addedMonitor);
assert.equal(extension._osdPositions.size, 3);

// Destroy cleanup must not touch actor properties or a disposing child.
Object.defineProperties(addedMonitor, {
    x_align: {get: () => 2, set: () => assert.fail('actor write during destroy')},
    y_align: {get: () => 0, set: () => assert.fail('actor write during destroy')},
});
addedMonitor._hbox.disposing = true;
addedMonitor.destroy();
assert(!extension._osdPositions.has(addedMonitor));
assert.equal(addedMonitor.handlers.size, 0);
osdWindowManager._osdWindows.pop();
extension.disable();
extension.disable();
assertPosition(landscape, 0, 1);
assertPosition(portrait, 1, 2, true);
assert.equal(landscape.handlers.size, 0);
assert.equal(portrait.handlers.size, 0);
assert.equal(extension._osdPositions, null);
assert.equal(osdWindowManager.show, nativeShow);

// A foreign single-monitor request releases both hovered OSDs before native cancel.
source.players = [player()];
extension = start();
const requested = freshOsd(2, 1);
const cancelled = freshOsd(0, 2);
osdWindowManager._osdWindows = [requested, cancelled];
showSuperwheel();
const interruptionCards = [...extension._mediaCards.values()];
interruptionCards.forEach(hover);
assert.equal(requested._hideTimeoutId, 0);
assert.equal(cancelled._hideTimeoutId, 0);
osdWindowManager.show(0, {}, 'Brightness', 0.7, 1);
assertPosition(requested, 2, 1);
assertPosition(cancelled, 0, 2);
assert.equal(extension._osdPositions.size, 0);
assert(requested.visible && requested._hideTimeoutId);
assert(!cancelled.visible && !cancelled._hideTimeoutId);
assert(interruptionCards.every(card => !card.visible && !card.mapped && !card.hover));
assert.equal(extension._mediaHideId, 0);

// A foreign all-monitor request also restores state and keeps normal dismissal.
showSuperwheel();
hover(interruptionCards[0]);
osdWindowManager.show(-1, {}, 'Caffeine', null, null);
assertPosition(requested, 2, 1);
assertPosition(cancelled, 0, 2);
assert.equal(extension._osdPositions.size, 0);
assert(requested._hideTimeoutId && cancelled._hideTimeoutId);
assert(interruptionCards.every(card => !card.visible));
assert.equal(extension._mediaHideId, 0);

// A failed native show cannot leave the guard set for the next foreign request.
osdWindowManager.failNextShow = true;
assert.throws(showSuperwheel, /native show failed/);
assert.equal(extension._showingOsd, false);
osdWindowManager.show(0, {}, 'Brightness', 0.7, 1);
assertPosition(requested, 2, 1);
assertPosition(cancelled, 0, 2);
extension.disable();
assert.equal(source.handlers.size, 0);
assert.equal(requested.handlers.size, 0);
assert.equal(cancelled.handlers.size, 0);
assert.equal(osdWindowManager.show, nativeShow);
console.log('media lifecycle and OSD placement checks passed');
