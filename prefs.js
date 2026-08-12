// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class SuperwheelPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'audio-volume-high-symbolic',
        });
        const group = new Adw.PreferencesGroup({
            title: 'Volume control',
            description: 'Hold Super and scroll anywhere.',
        });
        const step = new Adw.SpinRow({
            title: 'Volume step',
            subtitle: 'Percentage points per wheel notch',
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 20,
                step_increment: 1,
                page_increment: 5,
            }),
        });
        const osd = new Adw.SwitchRow({
            title: 'Show volume indicator',
            subtitle: 'Use GNOME’s built-in on-screen display',
        });
        const invert = new Adw.SwitchRow({
            title: 'Reverse scroll direction',
        });

        settings.bind('volume-step', step, 'value', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('show-osd', osd, 'active', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('invert-scroll', invert, 'active', Gio.SettingsBindFlags.DEFAULT);

        group.add(step);
        group.add(osd);
        group.add(invert);
        page.add(group);
        window.add(page);
    }
}
