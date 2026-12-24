// Меню программ и рабочего стола мягко вырастают из места нажатия и так же мягко гаснут.
// GNOME анимирует только обычные окна и диалоги, а меню показывает рывком.
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

const MENUS = [Meta.WindowType.MENU, Meta.WindowType.DROPDOWN_MENU, Meta.WindowType.POPUP_MENU];
const OPEN_TIME = 190;
const CLOSE_TIME = 120;
const isMenu = actor => MENUS.includes(actor.meta_window?.get_window_type());
const clamp = (value, from, to) => Math.max(from, Math.min(to, value));

export class Motion {
    constructor() {
        this._injections = new InjectionManager();
        this._prints = new Set();
        const motion = this;
        // Меню, которые уже на экране: следующий вопрос GNOME о них означает закрытие.
        const shown = new WeakSet(global.get_window_actors());
        // Появление GNOME ведёт как у диалога и сам следит за завершением, мы подменяем только движение.
        this._injections.overrideMethod(Main.wm, '_shouldAnimateActor', original => function (actor, types) {
            if (!isMenu(actor))
                return original.call(this, actor, types);
            const closing = shown.has(actor);
            shown.add(actor);
            if (!this._shouldAnimate() || !actor.get_texture() || !St.Settings.get().enable_animations ||
                global.display.get_monitor_in_fullscreen(actor.meta_window.get_monitor()))
                return false;
            if (closing) {
                motion._fade(actor);
                return false;
            }
            actor.ease = ({onStopped}) => {
                delete actor.ease;
                grow(actor, onStopped);
            };
            return true;
        });
        this._injections.overrideMethod(Main.wm, '_getAnimationWindowType', original => function (actor) {
            return isMenu(actor) ? Meta.WindowType.DIALOG : original.call(this, actor);
        });
    }

    // Закрытое меню GNOME удаляет сразу, поэтому гаснет не оно, а его снимок вместе с размытым фоном.
    _fade(actor) {
        if (!actor.mapped)
            return;
        const frame = actor.meta_window.get_frame_rect();
        const x = Math.max(0, frame.x), y = Math.max(0, frame.y);
        const width = Math.min(global.stage.width, frame.x + frame.width) - x;
        const height = Math.min(global.stage.height, frame.y + frame.height) - y;
        if (width < 1 || height < 1)
            return;
        let content;
        try {
            const scale = global.display.get_monitor_scale(actor.meta_window.get_monitor());
            content = global.stage.paint_to_content(new Mtk.Rectangle({x, y, width, height}), scale, null, Clutter.PaintFlag.NO_CURSORS);
        } catch (error) {
            console.warn(`GlassUI: меню закроется без анимации: ${error.message}`);
            return;
        }
        const print = new Clutter.Actor({x, y, width, height, content});
        this._prints.add(print);
        print.connect('destroy', () => this._prints.delete(print));
        global.window_group.add_child(print);
        print.ease({opacity: 0, duration: CLOSE_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onStopped: () => print.destroy()});
    }

    destroy() {
        this._injections.clear();
        for (const print of [...this._prints])
            print.destroy();
    }
}

// Меню растёт от указателя, а если он в стороне, то от ближайшего к нему края.
function grow(actor, onStopped) {
    const [x, y] = global.get_pointer();
    const frame = actor.meta_window.get_frame_rect(), whole = actor.meta_window.get_buffer_rect();
    if (whole.width && whole.height) {
        actor.set_pivot_point(
            (clamp(x, frame.x, frame.x + frame.width) - whole.x) / whole.width,
            (clamp(y, frame.y, frame.y + frame.height) - whole.y) / whole.height);
    }
    const scale = St.Settings.get().reduced_motion === St.ReducedMotion.REDUCE ? 1 : 0.93;
    actor.set({opacity: 0, scale_x: scale, scale_y: scale});
    actor.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: OPEN_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUINT, onStopped});
}
