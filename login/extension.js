// Окно входа в стиле GlassUI. Меняется только вид: размытые обои, крупные часы и стеклянные кнопки.
// Выбор пользователя и проверку пароля по-прежнему ведёт GDM.
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class GlassLogin extends Extension {
    enable() {
        const group = Main.screenShield?._lockDialogGroup;
        if (!group)
            return;
        this._group = group;
        this._layer = new St.Widget({reactive: false});
        group.insert_child_at_index(this._layer, 0);
        group.add_style_class_name('glassui-login');
        this._clock = new GnomeDesktop.WallClock({time_only: true});
        this._clock.connectObject('notify::clock', () => this._tick(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._build(), this);
        this._build();
        // Время уже показано крупно, в верхней панели оно лишнее.
        this._date = Main.panel.statusArea.dateMenu?.container;
        this._date?.hide();
    }

    disable() {
        this._date?.show();
        Main.layoutManager.disconnectObject(this);
        this._clock?.disconnectObject(this);
        this._group?.remove_style_class_name('glassui-login');
        this._layer?.destroy();
        this._layer = this._clock = this._group = this._date = this._time = this._day = null;
    }

    _build() {
        this._layer.destroy_all_children();
        const picture = `${this.path}/background.jpg`;
        const style = GLib.file_test(picture, GLib.FileTest.EXISTS)
            ? `background-image: url("file://${picture}"); background-size: cover;`
            : 'background-gradient-direction: vertical; background-gradient-start: #1d2433; background-gradient-end: #0b0d13;';
        for (const {x, y, width, height} of Main.layoutManager.monitors)
            this._layer.add_child(new St.Widget({x, y, width, height, style}));
        const main = Main.layoutManager.primaryMonitor;
        if (!main)
            return;
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, x: main.x, y: main.y + Math.round(main.height * 0.1), width: main.width,
        });
        this._day = new St.Label({style_class: 'glassui-login-date', x_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this._time = new St.Label({style_class: 'glassui-login-time', x_align: Clutter.ActorAlign.CENTER, x_expand: true});
        box.add_child(this._day);
        box.add_child(this._time);
        this._layer.add_child(box);
        this._tick();
    }

    _tick() {
        this._time.text = this._clock.clock.trim();
        const day = GLib.DateTime.new_now_local().format('%A, %-d %B');
        this._day.text = day.charAt(0).toUpperCase() + day.slice(1);
    }
}
