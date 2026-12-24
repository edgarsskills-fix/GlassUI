// Экран блокировки в стиле GlassUI: крупные часы сверху остаются на месте, обои чёткие,
// а размываются только тогда, когда пора вводить пароль. Сам вход по-прежнему ведёт GNOME.
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

const STYLE = 'glassui-lock';
const mix = (from, to, share) => from + (to - from) * share;

export class Lock {
    constructor() {
        this._injections = new InjectionManager();
        const proto = UnlockDialog.prototype;
        this._injections.overrideMethod(proto, 'open', original => function (...args) {
            try {
                dress(this);
            } catch (e) {
                // Без украшений экран блокировки обязан работать как обычно.
                console.error(`GlassUI: экран блокировки: ${e.message}`);
                this.remove_style_class_name(STYLE);
            }
            return original.apply(this, args);
        });
        this._injections.overrideMethod(proto, '_setTransitionProgress', original => function (progress) {
            original.call(this, progress);
            if (this.has_style_class_name(STYLE))
                arrange(this, progress);
        });
        this._injections.overrideMethod(proto, '_updateBackgroundEffects', original => function () {
            original.call(this);
            if (this.has_style_class_name(STYLE))
                blur(this, this._adjustment.value);
        });
    }

    destroy() {
        this._injections.clear();
    }
}

function dress(dialog) {
    const {_clock: clock, _stack: stack} = dialog;
    dialog.add_style_class_name(STYLE);
    // Дата над часами.
    clock.set_child_below_sibling(clock._date, clock._time);
    // Обычно GNOME двигает часы и поле пароля навстречу друг другу. Здесь верх колонки стоит на месте.
    stack.getYAlignmentOffset = width => clock.get_preferred_height(width)[1] / 2;
    arrange(dialog, dialog._adjustment.value);
}

function arrange(dialog, progress) {
    const height = Main.layoutManager.primaryMonitor?.height ?? 0;
    dialog._clock.set({
        visible: true, opacity: 255, scale_x: 1, scale_y: 1,
        translation_y: -Math.round(height * 0.27),
    });
    dialog._clock._hint.visible = progress < 0.5;
    if (St.Settings.get().reduced_motion !== St.ReducedMotion.REDUCE) {
        const scale = mix(0.92, 1, progress);
        dialog._promptBox.set({scale_x: scale, scale_y: scale, translation_y: Math.round(mix(36, 0, progress))});
    }
    blur(dialog, progress);
}

function blur(dialog, progress) {
    const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
    for (const widget of dialog._backgroundGroup) {
        widget.get_effect('blur')?.set({
            brightness: mix(0.86, 0.66, progress),
            radius: Math.round(mix(0, 70, progress) * scaleFactor),
        });
    }
}
