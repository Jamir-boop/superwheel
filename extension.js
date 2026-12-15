// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {domain} from 'gettext';

import {
    Extension,
    InjectionManager,
} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageList from 'resource:///org/gnome/shell/ui/messageList.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import * as WindowMenu from 'resource:///org/gnome/shell/ui/windowMenu.js';

const MEDIA_HIDE_TIMEOUT = 1500;
const DRAG_THRESHOLD = 8;
const DOUBLE_CLICK_MS = 400;
const GRAB_OP_KEYBOARD = 0x100;
const GRAB_OP_DIRECTION = 0xf000;
const {gettext: shellGettext} = domain('gnome-shell');
const {gettext: tilingShellGettext} = domain('tilingshell');

function isDoubleClick(first, next) {
    return first !== null && first.window === next.window &&
        next.time - first.time <= DOUBLE_CLICK_MS &&
        Math.abs(next.x - first.x) <= DRAG_THRESHOLD &&
        Math.abs(next.y - first.y) <= DRAG_THRESHOLD;
}

function isSuperHeld(mask) {
    const modifiers = global.display.compositor_modifiers;
    return modifiers > 0 && (mask & modifiers) === modifiers;
}

// The normal window that owns a picked actor. Popups, menus, docks, the
// desktop and Shell UI are not targets.
function targetWindow(actor) {
    while (actor && !(actor instanceof Meta.WindowActor))
        actor = actor.get_parent();
    const window = actor?.get_meta_window();
    if (!window || window.is_override_redirect())
        return null;
    return [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
        Meta.WindowType.MODAL_DIALOG].includes(window.get_window_type()) ? window : null;
}

const HIDDEN_WINDOW_MENU_ACTIONS = new Set([
    'Move',
    'Resize',
    'Always on Visible Workspace',
    'Move to Workspace Left',
    'Move to Workspace Right',
    'Move to Workspace Up',
    'Move to Workspace Down',
    'Move to Monitor Left',
    'Move to Monitor Right',
    'Move to Monitor Up',
    'Move to Monitor Down',
].map(shellGettext));

const MAXIMIZE_WINDOW_MENU_ACTIONS = new Set(['Maximize', 'Restore'].map(shellGettext));

const TILING_SHELL_WINDOW_MENU_ACTIONS = [
    'Move to best tile',
    'Move to leftmost tile',
    'Move to rightmost tile',
];

const VOLUME_ICONS = [
    'audio-volume-muted-symbolic',
    'audio-volume-low-symbolic',
    'audio-volume-medium-symbolic',
    'audio-volume-high-symbolic',
    'audio-volume-overamplified-symbolic',
];

function addMaximizeVertically(menu, window) {
    const maximized = window.get_maximized();
    if (!window.can_maximize() || maximized === Meta.MaximizeFlags.BOTH)
        return;

    const vertical = maximized === Meta.MaximizeFlags.VERTICAL;
    const item = menu.addAction('Maximize Vertically', () => {
        if (vertical)
            window.unmaximize(Meta.MaximizeFlags.VERTICAL);
        else {
            const frame = window.get_frame_rect();
            const workArea = window.get_work_area_current_monitor();
            window.move_frame(true,
                Math.round(workArea.x + (workArea.width - frame.width) / 2),
                Math.round(workArea.y + (workArea.height - frame.height) / 2));
            window.maximize(Meta.MaximizeFlags.VERTICAL);
        }
    });
    if (vertical)
        item.setOrnament(PopupMenu.Ornament.CHECK);
}

function hideTilingShellActions(menu) {
    const labels = new Set(TILING_SHELL_WINDOW_MENU_ACTIONS.map(tilingShellGettext));
    let previous = null;
    for (const item of menu._getMenuItems()) {
        if (item.get_children?.().some(child =>
            child instanceof St.Label && labels.has(child.text))) {
            item.hide();
            if (previous instanceof PopupMenu.PopupSeparatorMenuItem)
                previous.hide();
        }
        previous = item;
    }
}

export default class SuperwheelExtension extends Extension {
    enable() {
        this._enabled = true;
        this._settings = this.getSettings();
        this._soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this._control = getMixerControl();
        this._mediaSource = Main.panel.statusArea.dateMenu?._messageList
            ?._messageView?._mediaSource ?? null;
        this._mediaCards = new Map();
        this._mediaLayouts = new Map();
        this._osdPositions = new Map();
        this._showingOsd = false;
        this._mediaRemovedId = this._mediaSource?.connect('player-removed',
            (_source, player) => this._removeMediaPlayer(player)) ?? 0;
        this._injectionManager = new InjectionManager();
        const extension = this;
        this._injectionManager.overrideMethod(
            Main.osdWindowManager,
            'show',
            originalMethod => function (...args) {
                if (!extension._showingOsd) {
                    extension._hideMedia();
                    extension._clearMediaHide();
                    for (const osd of [...extension._osdPositions.keys()]) {
                        extension._restoreOsdPosition(osd);
                        if (osd.visible && !osd._hideTimeoutId)
                            osd.show();
                    }
                }
                return originalMethod.apply(this, args);
            });
        let menuWindow = null;
        this._injectionManager.overrideMethod(
            WindowMenu.WindowMenuManager.prototype,
            'showWindowMenuForWindow',
            originalMethod => function (window, ...args) {
                menuWindow = window;
                try {
                    return originalMethod.call(this, window, ...args);
                } finally {
                    menuWindow = null;
                }
            });
        this._injectionManager.overrideMethod(
            WindowMenu.WindowMenu.prototype,
            'addAction',
            originalMethod => function (label, callback) {
                const item = originalMethod.call(this, label, callback);
                if (HIDDEN_WINDOW_MENU_ACTIONS.has(label))
                    item.hide();
                else if (MAXIMIZE_WINDOW_MENU_ACTIONS.has(label) && menuWindow)
                    addMaximizeVertically(this, menuWindow);
                return item;
            });
        this._injectionManager.overrideMethod(
            WindowMenu.WindowMenu.prototype,
            'open',
            originalMethod => function (animate) {
                hideTilingShellActions(this);
                return originalMethod.call(this, animate);
            });

        this._overlaySignalId = GObject.signal_lookup(
            'overlay-key', global.display.constructor.$gtype);
        this._overlayHookId = GObject.signal_add_emission_hook(
            this._overlaySignalId, 0, () => {
                if (this._overlayBlocked && !this._overlayReleaseId) {
                    this._overlayReleaseId = GLib.idle_add(
                        GLib.PRIORITY_DEFAULT_IDLE, () => {
                            this._overlayReleaseId = 0;
                            this._releaseOverlayKey();
                            return GLib.SOURCE_REMOVE;
                        });
                }
                return true;
            });
        if (Meta.is_wayland_compositor())
            this._enableWayland();
        else
            this._startHelper();
    }

    _enableWayland() {
        this._prefs = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        if (this._savedModifier === undefined) {
            this._savedModifier = this._prefs.get_string('mouse-button-modifier');
            this._savedResizeButton =
                this._prefs.get_boolean('resize-with-right-button');
        }
        this._prefs.set_string('mouse-button-modifier', '<Super>');
        this._prefs.set_boolean('resize-with-right-button', false);

        this._press = null;
        this._lastClick = null;
        this._doubleClick = null;
        this._buttonActor = new Clutter.Actor({reactive: true, visible: false});
        this._buttonTarget = null;
        // In window_group, so it can sit right above one window. Shell's
        // TilePreview does the same. top_window_group must hold only windows.
        global.window_group.add_child(this._buttonActor);
        this._buttonActor.connect('button-press-event', (_actor, event) =>
            this._onButtonPress(event));
        this._buttonActor.connect('button-release-event', () => Clutter.EVENT_STOP);

        // Wayland does not send application key events to the stage.
        const seat = global.stage.context.get_backend().get_default_seat();
        this._modifierTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            const [, point, mask] = seat.query_state(seat.get_pointer(), null);
            this._syncButtonActor(point.x, point.y, mask);
            return GLib.SOURCE_CONTINUE;
        });
        this._grabBeginId = global.display.connect('grab-op-begin',
            (_display, window, op) => {
                if (this._enabled)
                    this._onGrabBegin(window, op);
            });
        this._grabEndId = global.display.connect('grab-op-end',
            (_display, window) => {
                if (this._enabled)
                    this._onGrabEnd(window);
            });
        this._scrollId = global.stage.connect('captured-event::scroll',
            (_stage, event) => {
                if (!this._enabled || !this._onScroll(event))
                    return Clutter.EVENT_PROPAGATE;
                return Clutter.EVENT_STOP;
            });
    }

    // While Super is held, a transparent actor takes the pointer from the
    // window that a click would reach, so the client never sees the click.
    // A stage grab would also take the keyboard focus from the client.
    _syncButtonActor(x, y, mask) {
        let window = null;
        if (isSuperHeld(mask) && Main.modalCount === 0 && !Main.sessionMode.isLocked) {
            // The actor sits right above its window. A pick that lands on it
            // is still that window; any other pick is a new target. This
            // follows input regions, as mutter does: a click-through window
            // above the target is not picked.
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            window = picked === this._buttonActor ? this._buttonTarget : targetWindow(picked);
        }

        const windowActor = window?.get_compositor_private();
        if (!windowActor?.mapped) {
            this._buttonActor.hide();
            this._buttonTarget = null;
            return;
        }

        const rect = window.get_buffer_rect();
        this._buttonActor.set_position(rect.x, rect.y);
        this._buttonActor.set_size(rect.width, rect.height);
        if (this._buttonActor.get_previous_sibling() !== windowActor)
            global.window_group.set_child_above_sibling(this._buttonActor, windowActor);
        this._buttonActor.show();
        this._buttonTarget = window;
    }

    _onButtonPress(event) {
        // The poll can lag: the window may be gone or Super released.
        const window = this._buttonTarget;
        if (!window?.get_compositor_private() || !isSuperHeld(event.get_state()))
            return Clutter.EVENT_STOP;

        const time = event.get_time();
        const button = event.get_button();
        if (button === Clutter.BUTTON_MIDDLE) {
            window.delete(time);
        } else if (button === Clutter.BUTTON_PRIMARY || button === Clutter.BUTTON_SECONDARY) {
            this._buttonActor.hide();
            window.focus(time);
            window.raise();
            if (button === Clutter.BUTTON_PRIMARY) {
                window.begin_grab_op(Meta.GrabOp.MOVING_UNCONSTRAINED,
                    event.get_device(), event.get_event_sequence(), time, null);
            } else {
                const [x, y] = event.get_coords();
                Main.wm._windowMenuManager.showWindowMenuForWindow(window,
                    Meta.WindowMenuType.WM, {x, y, width: 0, height: 0});
            }
        } else {
            return Clutter.EVENT_STOP;
        }
        this._suppressOverlayKey();
        return Clutter.EVENT_STOP;
    }

    _onScroll(event) {
        if (!isSuperHeld(event.get_state()))
            return false;

        let direction = 0;
        const scroll = event.get_scroll_direction();
        if (scroll === Clutter.ScrollDirection.UP)
            direction = 1;
        else if (scroll === Clutter.ScrollDirection.DOWN)
            direction = -1;
        else if (scroll === Clutter.ScrollDirection.SMOOTH) {
            const [, dy] = event.get_scroll_delta();
            direction = dy < 0 ? 1 : dy > 0 ? -1 : 0;
        }
        if (!direction)
            return false;

        this._suppressOverlayKey();
        this._changeVolume(this._settings.get_boolean('invert-scroll')
            ? -direction
            : direction);
        return true;
    }

    _onGrabBegin(window, op) {
        if (op & GRAB_OP_KEYBOARD)
            return;

        /* Ignore border and titlebar grabs; act only on Super+button grabs. */
        const [x, y, mask] = global.get_pointer();
        if (!isSuperHeld(mask))
            return;

        /* With Super held, a resize grab comes only from Super+middle
           (right-button resize is off); close instead. */
        if (op & GRAB_OP_DIRECTION) {
            window.delete(global.get_current_time());
            return;
        }

        const frame = window.get_frame_rect();
        if (x < frame.x || x >= frame.x + frame.width ||
            y < frame.y || y >= frame.y + frame.height)
            return;

        this._press = {window, x, y, time: GLib.get_monotonic_time() / 1000};
        if (this._lastClick && isDoubleClick(this._lastClick, this._press))
            this._doubleClick = window;
        this._lastClick = null;
    }

    _onGrabEnd(window) {
        const press = this._press;
        this._press = null;
        if (!press || press.window !== window)
            return;

        const [x, y] = global.get_pointer();
        const moved = Math.abs(x - press.x) > DRAG_THRESHOLD ||
            Math.abs(y - press.y) > DRAG_THRESHOLD;
        if (this._doubleClick === window) {
            this._doubleClick = null;
            if (moved)
                return;
            if (window.get_maximized() === Meta.MaximizeFlags.BOTH)
                window.unmaximize(Meta.MaximizeFlags.BOTH);
            else if (window.can_maximize())
                window.maximize(Meta.MaximizeFlags.BOTH);
        } else if (!moved) {
            this._lastClick = press;
        }
    }

    _disableWayland() {
        if (this._modifierTimer)
            GLib.Source.remove(this._modifierTimer);
        this._modifierTimer = 0;
        this._buttonActor?.destroy();
        this._buttonActor = null;
        this._buttonTarget = null;
        if (this._scrollId)
            global.stage.disconnect(this._scrollId);
        if (this._grabBeginId)
            global.display.disconnect(this._grabBeginId);
        if (this._grabEndId)
            global.display.disconnect(this._grabEndId);
        if (this._prefs) {
            if (this._prefs.get_string('mouse-button-modifier') === '<Super>')
                this._prefs.set_string('mouse-button-modifier', this._savedModifier);
            if (!this._prefs.get_boolean('resize-with-right-button'))
                this._prefs.set_boolean('resize-with-right-button', this._savedResizeButton);
        }
        this._scrollId = 0;
        this._grabBeginId = 0;
        this._grabEndId = 0;
        this._press = null;
        this._lastClick = null;
        this._doubleClick = null;
        this._prefs = null;
    }

    disable() {
        this._enabled = false;
        if (this._scrollId || this._grabBeginId || this._grabEndId || this._prefs)
            this._disableWayland();
        if (this._mediaRemovedId)
            this._mediaSource.disconnect(this._mediaRemovedId);
        this._mediaRemovedId = 0;
        this._releaseOverlayKey();
        if (this._overlayHookId)
            GObject.signal_remove_emission_hook(
                this._overlaySignalId, this._overlayHookId);
        this._injectionManager?.clear();
        if (this._helperRestartId)
            GLib.Source.remove(this._helperRestartId);
        this._clearMediaHide();
        for (const [osd, card] of [...this._mediaCards ?? []]) {
            if (osd.visible && !osd._hideTimeoutId)
                osd.show();
            card.destroy();
        }
        for (const [osd, layout] of this._mediaLayouts ?? [])
            this._restoreMediaLayout(osd, layout);
        for (const osd of [...this._osdPositions?.keys() ?? []])
            this._restoreOsdPosition(osd);
        const process = this._process;
        this._process = null;
        this._stream = null;
        this._cancellable?.cancel();
        process?.force_exit();

        this._overlaySignalId = 0;
        this._overlayHookId = 0;
        this._helperRestartId = 0;
        this._mediaHideId = 0;
        this._cancellable = null;
        this._control = null;
        this._mediaCards = null;
        this._mediaLayouts = null;
        this._osdPositions = null;
        this._showingOsd = false;
        this._mediaSource = null;
        this._injectionManager = null;
        this._soundSettings = null;
        this._settings = null;
    }

    _startHelper() {
        try {
            this._cancellable = new Gio.Cancellable();
            this._process = Gio.Subprocess.new(
                [this.dir.get_child('superwheel-helper').get_path()],
                Gio.SubprocessFlags.STDOUT_PIPE);
            this._stream = new Gio.DataInputStream({
                base_stream: this._process.get_stdout_pipe(),
            });
        } catch (error) {
            this.getLogger().error(error);
            this._scheduleHelperRestart();
            return;
        }

        const process = this._process;
        process.wait_async(null, (source, result) => {
            try {
                source.wait_finish(result);
            } catch (error) {
                this.getLogger().error(error);
            }
            if (process !== this._process)
                return;

            this._cancellable?.cancel();
            this._cancellable = null;
            this._process = null;
            this._stream = null;
            this._scheduleHelperRestart();
        });
        this._readDirection();
    }

    _scheduleHelperRestart() {
        if (!this._enabled || this._helperRestartId)
            return;

        this._helperRestartId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            this._helperRestartId = 0;
            if (this._enabled)
                this._startHelper();
            return GLib.SOURCE_REMOVE;
        });
    }

    _readDirection() {
        const stream = this._stream;
        stream.read_line_async(GLib.PRIORITY_DEFAULT, this._cancellable,
            (source, result) => {
                try {
                    const [line] = source.read_line_finish_utf8(result);
                    if (stream !== this._stream || line === null)
                        return;
                    const direction = Number(line);
                    if (direction === 1 || direction === -1) {
                        try {
                            const invert = this._settings.get_boolean('invert-scroll');
                            this._suppressOverlayKey();
                            this._changeVolume(invert ? -direction : direction);
                        } catch (error) {
                            this.getLogger().error(error);
                        }
                    }
                    this._readDirection();
                } catch (error) {
                    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                        this.getLogger().error(error);
                        this._process?.force_exit();
                    }
                }
            });
    }

    _suppressOverlayKey() {
        if (!this._overlayBlocked) {
            GObject.signal_handlers_block_matched(
                global.display, GObject.SignalMatchType.ID,
                this._overlaySignalId, 0, null, null, null);
            this._overlayBlocked = true;
        }

        if (this._overlayTimeoutId)
            GLib.Source.remove(this._overlayTimeoutId);
        this._overlayTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
            this._overlayTimeoutId = 0;
            this._releaseOverlayKey();
            return GLib.SOURCE_REMOVE;
        });
    }

    _releaseOverlayKey() {
        if (this._overlayTimeoutId)
            GLib.Source.remove(this._overlayTimeoutId);
        if (this._overlayReleaseId)
            GLib.Source.remove(this._overlayReleaseId);
        if (this._overlayBlocked) {
            GObject.signal_handlers_unblock_matched(
                global.display, GObject.SignalMatchType.ID,
                this._overlaySignalId, 0, null, null, null);
        }
        this._overlayTimeoutId = 0;
        this._overlayReleaseId = 0;
        this._overlayBlocked = false;
    }

    _changeVolume(direction) {
        const stream = this._control.get_default_sink();
        if (!stream)
            return;

        const normalMax = this._control.get_vol_max_norm();
        const maximum = this._soundSettings.get_boolean('allow-volume-above-100-percent')
            ? this._control.get_vol_max_amplified()
            : normalMax;
        const step = normalMax * this._settings.get_uint('volume-step') / 100;
        const volume = Math.max(0, Math.min(maximum,
            Math.round(stream.volume + direction * step)));

        stream.volume = volume;
        stream.change_is_muted(volume === 0);
        stream.push_volume();

        if (this._settings.get_boolean('show-osd'))
            this._showOsd(stream, normalMax, maximum);
    }

    _showOsd(stream, normalMax, maximum) {
        const level = stream.volume / normalMax;
        const iconIndex = stream.is_muted || stream.volume === 0
            ? 0
            : Math.max(1, Math.min(4, Math.ceil(3 * level)));
        const icon = new Gio.ThemedIcon({name: VOLUME_ICONS[iconIndex]});
        for (const osd of Main.osdWindowManager._osdWindows)
            this._positionOsd(osd);
        this._showingOsd = true;
        try {
            Main.osdWindowManager.show(-1, icon, null, level, maximum / normalMax);
        } finally {
            this._showingOsd = false;
        }
        this._showMedia();
    }

    _positionOsd(osd) {
        if (!osd?._hbox)
            return;

        if (!this._osdPositions.has(osd)) {
            const position = {
                xAlign: osd.x_align,
                yAlign: osd.y_align,
                hbox: osd._hbox,
                hadTopClass: osd._hbox.has_style_class_name('superwheel-osd-top'),
                visibleId: 0,
                destroyId: 0,
            };
            this._osdPositions.set(osd, position);
            position.visibleId = osd.connect('notify::visible', () => {
                if (!osd.visible)
                    this._restoreOsdPosition(osd);
            });
            position.destroyId = osd.connect('destroy', () =>
                this._restoreOsdPosition(osd, false));
        }
        osd.x_align = Clutter.ActorAlign.CENTER;
        osd.y_align = Clutter.ActorAlign.START;
        osd._hbox.add_style_class_name('superwheel-osd-top');
    }

    _restoreOsdPosition(osd, restore = true) {
        const position = this._osdPositions?.get(osd);
        if (!position)
            return;

        this._osdPositions.delete(osd);
        osd.disconnect(position.visibleId);
        osd.disconnect(position.destroyId);
        if (!restore)
            return;
        osd.x_align = position.xAlign;
        osd.y_align = position.yAlign;
        if (!position.hadTopClass)
            position.hbox.remove_style_class_name('superwheel-osd-top');
    }

    _showMedia() {
        const players = this._mediaSource?.players.filter(player => player.canPlay) ?? [];
        const player = players.find(candidate => candidate.status === 'Playing') ?? players[0];

        if (!player) {
            this._hideMedia();
            return;
        }

        for (const osd of Main.osdWindowManager._osdWindows) {
            if (!osd?._hbox || !osd._vbox)
                continue;

            let card = this._mediaCards.get(osd);
            if (card?._superwheelPlayer !== player) {
                card?.destroy();
                card = this._createMediaCard(osd, player);
            }
            card.show();
            if (card.hover)
                this._holdMedia(osd);
        }

        if (![...this._mediaCards.values()].some(card => card.hover))
            this._scheduleMediaHide();
    }

    _scheduleMediaHide() {
        this._clearMediaHide();
        this._mediaHideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            MEDIA_HIDE_TIMEOUT, () => {
                this._mediaHideId = 0;
                this._hideMedia();
                return GLib.SOURCE_REMOVE;
            });
    }

    _clearMediaHide() {
        if (this._mediaHideId)
            GLib.Source.remove(this._mediaHideId);
        this._mediaHideId = 0;
    }

    _holdMedia(osd) {
        this._clearMediaHide();
        if (osd._hideTimeoutId)
            GLib.Source.remove(osd._hideTimeoutId);
        osd._hideTimeoutId = 0;
    }

    _hideMedia() {
        for (const card of this._mediaCards?.values() ?? [])
            card.hide();
    }

    _removeMediaPlayer(player) {
        for (const [osd, card] of [...this._mediaCards ?? []]) {
            if (card._superwheelPlayer !== player)
                continue;
            card.destroy();
            if (osd.visible && !osd._hideTimeoutId)
                osd.show();
        }
        if (!this._mediaCards?.size)
            this._clearMediaHide();
        else if (!this._mediaHideId &&
                 ![...this._mediaCards.values()].some(card => card.hover))
            this._scheduleMediaHide();
    }

    _createMediaCard(osd, player) {
        const card = new MessageList.Message(player.source);
        card._superwheelPlayer = player;
        card.track_hover = true;
        card.add_style_class_name('media-message');
        card.add_style_class_name('superwheel-media');
        card.titleLabel.clip_to_allocation = true;
        card.titleLabel.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.NONE,
            single_line_mode: true,
        });

        card._prevButton = card.addMediaControl('media-skip-backward-symbolic',
            () => player.previous());
        card._playPauseButton = card.addMediaControl('',
            () => player.playPause());
        card._nextButton = card.addMediaControl('media-skip-forward-symbolic',
            () => player.next());

        const content = card.titleLabel.get_parent();
        card.child.remove_child(card._header);
        content.insert_child_at_index(card._header, 0);
        card._header.expandButton.hide();

        const titleBin = new St.Widget({
            style_class: 'superwheel-title-bin',
            layout_manager: new Clutter.BinLayout(),
            clip_to_allocation: true,
            x_expand: true,
        });
        content.remove_child(card.titleLabel);
        card.titleLabel.x_expand = true;
        titleBin.add_child(card.titleLabel);
        card._titleFade = new St.Widget({
            style_class: 'superwheel-title-fade',
            x_align: Clutter.ActorAlign.END,
            y_expand: true,
            visible: false,
        });
        titleBin.add_child(card._titleFade);
        content.insert_child_at_index(titleBin, 1);

        card.connect('clicked', () => player.raise());
        card.connect('notify::hover', () => {
            if (!this._enabled)
                return;
            if (card.hover)
                this._holdMedia(osd);
            else if (card.mapped &&
                     ![...this._mediaCards.values()].some(item => item.hover)) {
                osd.show();
                this._scheduleMediaHide();
            }
        });
        card.connect('notify::mapped', () => {
            if (card.mapped)
                this._updateTitleFade(card);
            else
                this._clearTitleFade(card);
        });
        card.connect('destroy', () => {
            this._clearTitleFade(card);
            this._mediaCards?.delete(osd);
        });
        player.connectObject('changed', () => this._updateMediaCard(card), card);

        this._ensureMediaLayout(osd).add_child(card);
        this._mediaCards.set(osd, card);
        this._updateMediaCard(card);
        return card;
    }

    _ensureMediaLayout(osd) {
        if (this._mediaLayouts.has(osd))
            return osd._hbox;

        const row = new St.BoxLayout({
            style_class: 'superwheel-volume-row',
            x_expand: true,
        });
        const vboxExpand = osd._vbox.x_expand;
        osd._hbox.remove_child(osd._icon);
        osd._hbox.remove_child(osd._vbox);
        osd._hbox.orientation = Clutter.Orientation.VERTICAL;
        osd._vbox.x_expand = true;
        row.add_child(osd._icon);
        row.add_child(osd._vbox);
        osd._hbox.add_child(row);

        const layout = {row, vboxExpand, destroyId: 0};
        layout.destroyId = osd.connect('destroy', () => {
            this._mediaCards?.delete(osd);
            this._mediaLayouts?.delete(osd);
        });
        this._mediaLayouts.set(osd, layout);
        return osd._hbox;
    }

    _restoreMediaLayout(osd, layout) {
        if (layout.destroyId)
            osd.disconnect(layout.destroyId);
        layout.row.remove_child(osd._icon);
        layout.row.remove_child(osd._vbox);
        osd._hbox.remove_child(layout.row);
        osd._hbox.orientation = Clutter.Orientation.HORIZONTAL;
        osd._vbox.x_expand = layout.vboxExpand;
        osd._hbox.add_child(osd._icon);
        osd._hbox.add_child(osd._vbox);
        layout.row.destroy();
    }

    _updateMediaCard(card) {
        const player = card._superwheelPlayer;
        const icon = player.trackCoverUrl
            ? new Gio.FileIcon({file: Gio.File.new_for_uri(player.trackCoverUrl)})
            : new Gio.ThemedIcon({name: 'audio-x-generic-symbolic'});

        card.set({
            title: player.trackTitle,
            body: player.trackArtists.join(', '),
            icon,
        });
        card._playPauseButton.child.icon_name = player.status === 'Playing'
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        card._prevButton.reactive = player.canGoPrevious;
        card._nextButton.reactive = player.canGoNext;
        this._updateTitleFade(card);
    }

    _updateTitleFade(card) {
        this._clearTitleFade(card);
        card._titleFadeId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            card._titleFadeId = 0;
            if (!card.mapped)
                return GLib.SOURCE_REMOVE;

            const [, naturalWidth] = card.titleLabel.clutter_text
                .get_preferred_width(-1);
            card._titleFade.visible = naturalWidth > card.titleLabel.width;
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearTitleFade(card) {
        if (card._titleFadeId)
            GLib.Source.remove(card._titleFadeId);
        card._titleFadeId = 0;
    }
}
