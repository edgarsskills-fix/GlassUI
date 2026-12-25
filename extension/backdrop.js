// Размытые и притушенные обои позади обзора вместо сплошного серого: без них стеклу в меню нечего показывать.
// Картинка неподвижна, поэтому размывается один раз, дальше видеокарта рисует готовую.
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const RADIUS = 60;
const BRIGHTNESS = 0.45;
const STYLE = 'glassui-overview';

export class Backdrop {
    constructor() {
        const {overviewGroup} = Main.layoutManager;
        this._group = new Clutter.Actor({name: 'glassBackdrop'});
        overviewGroup.insert_child_below(this._group, null);
        overviewGroup.add_style_class_name(STYLE);
        this._managers = [];
        Main.layoutManager.connectObject('monitors-changed', () => this._fill(), this);
        this._fill();
    }

    destroy() {
        Main.layoutManager.disconnectObject(this);
        Main.layoutManager.overviewGroup.remove_style_class_name(STYLE);
        this._clear();
        this._group.destroy();
        this._group = null;
    }

    _clear() {
        for (const manager of this._managers)
            manager.destroy();
        this._managers = [];
        this._group.destroy_all_children();
    }

    _fill() {
        this._clear();
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        for (const {index, x, y, width, height} of Main.layoutManager.monitors) {
            const effect = new Shell.BlurEffect({name: 'blur', brightness: BRIGHTNESS, radius: RADIUS * scaleFactor});
            const container = new St.Widget({x, y, width, height, clip_to_allocation: true, effect});
            this._group.add_child(container);
            this._managers.push(new Background.BackgroundManager({container, monitorIndex: index, controlPosition: false}));
        }
    }
}
