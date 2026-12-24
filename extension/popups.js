// Стекло под всплывающими меню GNOME: быстрые настройки, календарь, выбор языка, меню по правому щелчку.
// Сами меню остаются родными, меняется только подложка.
import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Glass} from './glass.js';

export class Popups {
    constructor(settings) {
        this._settings = settings;
        this._clarity = settings.get_int('clarity') / 100;
        this._shown = new Map();
        this._free = [];
        this._styled = new Set();
        this._injections = new InjectionManager();
        const popups = this;
        this._injections.overrideMethod(BoxPointer.BoxPointer.prototype, 'open', original => function (...args) {
            popups._show(this);
            original.apply(this, args);
        });
        Main.layoutManager.connectObject('monitors-changed', () => this._hideAll(), this);
    }

    destroy() {
        this._injections.clear();
        Main.layoutManager.disconnectObject(this);
        this._hideAll();
        for (const box of this._styled) {
            box.disconnectObject(this);
            box.remove_style_class_name('glass-popup');
        }
        this._styled.clear();
        this._free.forEach(glass => glass.destroy());
        this._free = [];
        this._shareScreenshot(false);
    }

    _show(pointer) {
        const box = pointer.bin?.child;
        if (this._broken || this._shown.has(pointer) || !box?.has_style_class_name?.('popup-menu-content') || !pointer.get_parent())
            return;
        if (!this._styled.has(box)) {
            this._styled.add(box);
            box.add_style_class_name('glass-popup');
            box.connectObject('destroy', () => this._styled.delete(box), this);
        }
        if (box.has_style_class_name('quick-settings'))
            this._shareScreenshot(true);
        const glass = this._free.pop() ?? this._create();
        pointer.get_parent().insert_child_below(glass, pointer);
        this._shown.set(pointer, {box, glass, last: ''});
        pointer.connectObject('notify::visible', () => {
            if (!pointer.visible)
                this._hide(pointer);
        }, 'destroy', () => this._hide(pointer), this);
        // Размер и прозрачность меню меняются каждый кадр, пока оно открывается. В покое кадров нет, и стекло ничего не тратит.
        this._frames ||= global.stage.connect('before-paint', () => this._follow());
    }

    _create() {
        const glass = new Glass();
        glass.clarity = this._clarity;
        glass.busy = true;
        glass.lively = true;
        glass.connect('failed', () => {
            this._broken = true;
            this._hideAll();
            for (const box of this._styled)
                box.remove_style_class_name('glass-popup');
        });
        return glass;
    }

    _follow() {
        for (const [pointer, shown] of this._shown) {
            const {box, glass} = shown;
            if (!pointer.mapped || !box.has_allocation())
                continue;
            const [x, y] = box.get_transformed_position(), [width, height] = box.get_transformed_size();
            const state = [x, y, width, height, pointer.opacity].join();
            if (state === shown.last || !(width > 1))
                continue;
            if (!shown.last) {
                const index = Math.max(0, Main.layoutManager.findIndexForActor(box));
                const monitor = Main.layoutManager.monitors[index];
                glass.setMonitor(monitor, global.display.get_monitor_scale(index));
                // Меню может вырасти: в быстрых настройках раскрываются списки.
                glass.limit = [Math.ceil(width / 100) * 100 + 100, monitor.height];
                shown.radius = box.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
                glass.show();
            }
            shown.last = state;
            const [px, py] = glass.get_parent().get_transformed_position();
            glass.fade = pointer.opacity / 255;
            glass.setShape({x: x - px, y: y - py, width, height}, shown.radius, null);
        }
    }

    _hide(pointer) {
        const shown = this._shown.get(pointer);
        if (!shown)
            return;
        this._shown.delete(pointer);
        pointer.disconnectObject(this);
        const {glass} = shown;
        glass.hide();
        glass.get_parent()?.remove_child(glass);
        if (this._free.length < 2 && !glass.broken)
            this._free.push(glass);
        else
            glass.destroy();
        if (!this._shown.size && this._frames) {
            global.stage.disconnect(this._frames);
            this._frames = 0;
        }
    }

    _hideAll() {
        for (const pointer of [...this._shown.keys()])
            this._hide(pointer);
    }

    // Снимок экрана есть в острове. Пока он там, вторая такая же кнопка в быстрых настройках не нужна.
    _shareScreenshot(share) {
        const items = Main.panel.statusArea.quickSettings?._system?._systemItem?.child?.get_children() ?? [];
        const button = items.find(item => item.icon_name === 'screenshooter-symbolic' || item.constructor.name === 'ScreenshotItem');
        if (!button)
            return;
        const own = share && this._settings.get_boolean('island') && this._settings.get_strv('buttons').includes('screenshot');
        if (own)
            this._hidShot = true;
        else if (!this._hidShot)
            return;
        button.visible = !own;
    }
}
