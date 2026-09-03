// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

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
        if (this._helperRestartId)
            GLib.Source.remove(this._helperRestartId);
        const process = this._process;
        this._process = null;
        this._stream = null;
        this._cancellable?.cancel();
        process?.force_exit();

        this._overlaySignalId = 0;
        this._overlayHookId = 0;
        this._helperRestartId = 0;
        this._cancellable = null;
        this._control = null;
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
    }
}
