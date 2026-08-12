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
        this._settings = this.getSettings();
        this._soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this._control = getMixerControl();

        this._overlayHandlerId = GObject.signal_handler_find(global.display, {
            signalId: 'overlay-key',
        });
        this._overlaySignalId = global.display.connect_after('overlay-key', () =>
            this._releaseOverlayKey());

        this._cancellable = new Gio.Cancellable();
        this._process = Gio.Subprocess.new(
            [this.dir.get_child('superwheel-helper').get_path()],
            Gio.SubprocessFlags.STDOUT_PIPE);
        this._stream = new Gio.DataInputStream({
            base_stream: this._process.get_stdout_pipe(),
        });
        this._readDirection();
    }

    disable() {
        this._releaseOverlayKey();
        if (this._overlaySignalId)
            global.display.disconnect(this._overlaySignalId);
        this._cancellable?.cancel();
        this._process?.force_exit();

        this._overlaySignalId = 0;
        this._overlayHandlerId = 0;
        this._cancellable = null;
        this._process = null;
        this._stream = null;
        this._control = null;
        this._soundSettings = null;
        this._settings = null;
    }

    _readDirection() {
        const stream = this._stream;
        stream.read_line_async(GLib.PRIORITY_DEFAULT, this._cancellable,
            (source, result) => {
                try {
                    const [line] = source.read_line_finish_utf8(result);
                    if (source !== this._stream || line === null)
                        return;
                    const direction = Number(line);
                    if (direction === 1 || direction === -1) {
                        try {
                            const invert = this._settings.get_boolean('invert-scroll');
                            this._changeVolume(invert ? -direction : direction);
                            this._suppressOverlayKey();
                        } catch (error) {
                            this.getLogger().error(error);
                        }
                    }
                    this._readDirection();
                } catch (error) {
                    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        this.getLogger().error(error);
                }
            });
    }

    _suppressOverlayKey() {
        if (!this._overlayBlocked && this._overlayHandlerId) {
            GObject.signal_handler_block(global.display, this._overlayHandlerId);
            this._overlayBlocked = true;
        }

        if (this._overlayTimeoutId)
            GLib.Source.remove(this._overlayTimeoutId);
        this._overlayTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
            this._releaseOverlayKey();
            return GLib.SOURCE_REMOVE;
        });
    }

    _releaseOverlayKey() {
        if (this._overlayTimeoutId)
            GLib.Source.remove(this._overlayTimeoutId);
        if (this._overlayBlocked && this._overlayHandlerId)
            GObject.signal_handler_unblock(global.display, this._overlayHandlerId);
        this._overlayTimeoutId = 0;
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
