// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {domain} from 'gettext';

import {
    Extension,
    InjectionManager,
} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageList from 'resource:///org/gnome/shell/ui/messageList.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import * as WindowMenu from 'resource:///org/gnome/shell/ui/windowMenu.js';

const MEDIA_HIDE_TIMEOUT = 1500;
const {gettext: shellGettext} = domain('gnome-shell');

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

const VOLUME_ICONS = [
    'audio-volume-muted-symbolic',
    'audio-volume-low-symbolic',
    'audio-volume-medium-symbolic',
    'audio-volume-high-symbolic',
    'audio-volume-overamplified-symbolic',
];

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
        this._injectionManager = new InjectionManager();
        this._injectionManager.overrideMethod(
            WindowMenu.WindowMenu.prototype,
            'addAction',
            originalMethod => function (label, callback) {
                const item = originalMethod.call(this, label, callback);
                if (HIDDEN_WINDOW_MENU_ACTIONS.has(label))
                    item.hide();
                return item;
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
        this._startHelper();
    }

    disable() {
        this._enabled = false;
        this._releaseOverlayKey();
        if (this._overlayHookId)
            GObject.signal_remove_emission_hook(
                this._overlaySignalId, this._overlayHookId);
        this._injectionManager?.clear();
        if (this._helperRestartId)
            GLib.Source.remove(this._helperRestartId);
        if (this._mediaHideId)
            GLib.Source.remove(this._mediaHideId);
        for (const [osd, card] of [...this._mediaCards]) {
            if (osd.visible && !osd._hideTimeoutId)
                osd.show();
            card.destroy();
        }
        for (const [osd, layout] of this._mediaLayouts)
            this._restoreMediaLayout(osd, layout);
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
        Main.osdWindowManager.show(-1, icon, null, level, maximum / normalMax);
        this._showMedia();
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
