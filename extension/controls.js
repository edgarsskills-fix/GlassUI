import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {LIMIT, parse} from './catalog.js';
import {Springs} from './spring.js';

const SIZE = 44;
const COLUMNS = 6;
const STEP_X = 62.4;
export const STEP_Y = 58;
const HOLD = 420;
const {EASE_OUT_BACK, EASE_OUT_CUBIC, EASE_OUT_QUAD, EASE_IN_OUT_QUAD, EASE_IN_QUAD} = Clutter.AnimationMode;

// Шаги идут друг за другом: каждый следующий начинается, когда кончился прошлый.
function sequence(actor, steps) {
    const [step, ...rest] = steps;
    if (step)
        actor.ease({mode: EASE_OUT_QUAD, ...step, onComplete: () => sequence(actor, rest)});
}

const REST = {rotation_angle_z: 0, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0};
// Характер каждого значка.
const MOTIONS = {
    swing: () => [{rotation_angle_z: -24, duration: 80}, {rotation_angle_z: 19, duration: 110, mode: EASE_IN_OUT_QUAD},
        {rotation_angle_z: -12, duration: 100, mode: EASE_IN_OUT_QUAD}, {rotation_angle_z: 6, duration: 90, mode: EASE_IN_OUT_QUAD},
        {...REST, duration: 110, mode: EASE_IN_OUT_QUAD}],
    pop: () => [{scale_x: 0.6, scale_y: 0.6, duration: 80}, {...REST, duration: 380, mode: EASE_OUT_BACK}],
    turn: () => [{rotation_angle_z: 180, duration: 480, mode: EASE_OUT_BACK}, {...REST, duration: 0}],
    orbit: () => [{rotation_angle_z: -50, scale_x: 0.75, scale_y: 0.75, duration: 120}, {...REST, duration: 480, mode: EASE_OUT_BACK}],
    shutter: () => [{scale_x: 0.72, scale_y: 0.5, duration: 70}, {...REST, duration: 260, mode: EASE_OUT_BACK}],
    bounce: () => [{translation_y: -9, duration: 130}, {translation_y: 0, scale_y: 0.86, duration: 110, mode: EASE_IN_QUAD},
        {...REST, duration: 260, mode: EASE_OUT_BACK}],
};

// Значок геймпада вибрирует, как сам геймпад.
export function shake(icon) {
    icon.remove_all_transitions();
    icon.set(REST);
    sequence(icon, [{delay: 260, rotation_angle_z: -16, duration: 60}, ...[14, -11, 8, -4].map(angle =>
        ({rotation_angle_z: angle, duration: 70, mode: EASE_IN_OUT_QUAD})), {...REST, duration: 120}]);
}

// Любая кнопка острова под мышью чуть приподнимается, под нажатием проседает и пружинит обратно.
export function springy(button, root, {hover = 1.05, press = 0.88} = {}) {
    button.set_pivot_point(0.5, 0.5);
    const springs = new Springs(root, () => button.set_scale(springs.get('s'), springs.get('s')));
    springs.add('s', 1, {epsilon: 0.001});
    const update = () => {
        const target = button.pressed ? press : button.hover ? hover : 1;
        springs.to({s: target}, St.Settings.get().enable_animations,
            {s: button.pressed ? {stiffness: 900, damping: 42} : {stiffness: 420, damping: 17}});
    };
    button.connect('notify::pressed', update);
    button.connect('notify::hover', update);
    button.connect('destroy', () => springs.destroy());
    return button;
}

const ControlButton = GObject.registerClass(
class DynamicIslandControlButton extends St.Button {
    _init(spec, grid) {
        super._init({style_class: 'dynamic-island-toggle', width: SIZE, height: SIZE, can_focus: true, accessible_name: spec.name,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.THREE});
        this.spec = spec;
        this.dragging = false;
        this._grid = grid;
        this._on = null;
        this.set_pivot_point(0.5, 0.5);

        const box = new St.Widget({layout_manager: new Clutter.FixedLayout(), x_expand: true, y_expand: true});
        const circle = (style, opacity) => {
            const actor = new St.Widget({width: SIZE, height: SIZE, opacity, style: `border-radius: 22px; ${style}`});
            actor.set_pivot_point(0.5, 0.5);
            box.add_child(actor);
            return actor;
        };
        this._halo = circle(`border: 2px solid ${spec.color};`, 0);
        this._fill = circle(`background-color: ${spec.color};`, 0);
        const colorful = spec.kind === 'app';
        const glyph = colorful ? 28 : 18;
        this._glyph = new St.Icon({icon_size: glyph, width: glyph, height: glyph, x: (SIZE - glyph) / 2, y: (SIZE - glyph) / 2,
            style: 'color: #fff;'});
        if (spec.gicon)
            this._glyph.gicon = spec.gicon;
        else
            this._glyph.icon_name = spec.icon;
        this._glyph.set_pivot_point(0.5, 0.5);
        box.add_child(this._glyph);
        this.set_child(box);

        this._badge = new St.Button({style_class: 'dynamic-island-badge', width: 18, height: 18, x: -4, y: -4, visible: false,
            accessible_name: `Убрать «${spec.name}»`, child: new St.Icon({icon_name: 'list-remove-symbolic', icon_size: 10})});
        this._badge.set_pivot_point(0.5, 0.5);
        this._badge.connect('clicked', () => grid.remove(this));
        box.add_child(this._badge);

        this.springs = new Springs(grid.root, () => this._paint());
        for (const [name, value, options] of [
            ['x', 0, {stiffness: 380, damping: 28, epsilon: 0.1}], ['y', 0, {stiffness: 380, damping: 28, epsilon: 0.1}],
            ['s', 1, {epsilon: 0.001}], ['fill', 0, {stiffness: 330, damping: 24, epsilon: 0.002}],
        ])
            this.springs.add(name, value, options);

        this.connect('notify::pressed', () => this._onPressed());
        this.connect('notify::hover', () => {
            this.updateScale();
            grid.hint();
        });
        this.connect('key-focus-in', () => grid.hint());
        this.connect('key-focus-out', () => grid.hint());
        this.connect('clicked', (_b, button) => this._onClicked(button));
        this.connect('destroy', () => this.springs.destroy());

        this._pan = new Clutter.PanGesture({enabled: false});
        this._pan.set_begin_threshold(4);
        this._pan.connect('recognize', () => grid.beginDrag(this, this._pan.get_centroid_abs()));
        this._pan.connect('pan-update', () => grid.drag(this, this._pan.get_centroid_abs()));
        this._pan.connect('end', () => grid.endDrag(this));
        this._pan.connect('cancel', () => grid.endDrag(this));
        this.add_action(this._pan);
    }

    _paint() {
        const s = this.springs;
        this.set_position(s.get('x'), s.get('y'));
        this.set_scale(s.get('s'), s.get('s'));
        // Цвет растёт из середины и чуть переливается за край, как в Пункте управления.
        const fill = Math.max(0, s.get('fill'));
        this._fill.opacity = Math.round(Math.min(1, fill * 1.6) * 255);
        this._fill.set_scale(0.35 + 0.65 * fill, 0.35 + 0.65 * fill);
        const ink = fill > 0.5 ? this.spec.ink ?? '#ffffff' : '#ffffff';
        if (ink !== this._ink) {
            this._ink = ink;
            this._glyph.set_style(`color: ${ink};`);
        }
    }

    updateScale() {
        const held = this.pressed && !this._grid.editing;
        const target = this.dragging ? 1.18 : held ? 0.84 : this.hover ? 1.08 : 1;
        this.springs.to({s: target}, this._grid.animate,
            {s: held ? {stiffness: 900, damping: 42} : {stiffness: 420, damping: 15}});
    }

    _onPressed() {
        this.updateScale();
        if (this.pressed && !this._grid.editing) {
            this._grid.island.later('hold', HOLD, () => {
                if (!this.pressed)
                    return;
                this._held = true;
                this._grid.setEditing(true);
            });
        } else {
            this._grid.island.cancel('hold');
        }
    }

    _onClicked(button) {
        // Долгое нажатие уже включило правку, отпускание ничего не запускает.
        if (this._held) {
            this._held = false;
            return;
        }
        if (this._grid.editing)
            return;
        if (button === 3) {
            this._grid.setEditing(true);
            return;
        }
        this.play();
        this._grid.run(this);
    }

    play() {
        if (!this._grid.animate)
            return;
        this._glyph.remove_all_transitions();
        this._glyph.set(REST);
        sequence(this._glyph, MOTIONS[this.spec.motion]());
        this._halo.remove_all_transitions();
        this._halo.set({opacity: 200, scale_x: 0.95, scale_y: 0.95});
        this._halo.ease({opacity: 0, scale_x: 1.55, scale_y: 1.55, duration: 520, mode: EASE_OUT_CUBIC});
    }

    sync(animate = this._grid.animate) {
        const state = this._grid.actions.state(this.spec);
        if (state === this._on)
            return;
        const first = this._on === null;
        this._on = state;
        this.accessible_name = state ? `${this.spec.name}, включено` : this.spec.name;
        this.springs.to({fill: state ? 1 : 0}, animate && !first);
        if (!this.spec.iconOn)
            return;
        const swap = () => {
            this._glyph.icon_name = this._on ? this.spec.iconOn : this.spec.icon;
        };
        if (first || !animate)
            swap();
        else
            this._glyph.ease({opacity: 0, duration: 70, mode: EASE_OUT_QUAD, onStopped: () => {
                swap();
                this._glyph.ease({opacity: 255, duration: 160, mode: EASE_OUT_QUAD});
            }});
    }

    // Кнопки появляются волной одна за другой.
    enter(index) {
        const box = this.child;
        box.remove_all_transitions();
        box.set_pivot_point(0.5, 0.5);
        box.set({opacity: 0, scale_x: 0.4, scale_y: 0.4});
        // Фон кнопки ждёт, пока остров дорастёт, иначе он выглядывает за скруглённые углы.
        this.opacity = 0;
        this.ease({opacity: 255, delay: 70 + index * 24, duration: 140, mode: EASE_OUT_QUAD});
        box.ease({opacity: 255, delay: 70 + index * 24, duration: 160, mode: EASE_OUT_QUAD});
        box.ease({scale_x: 1, scale_y: 1, delay: 70 + index * 24, duration: 460, mode: EASE_OUT_BACK});
    }

    setEditing(editing, index) {
        this._pan.enabled = editing;
        this._badge.remove_all_transitions();
        this.remove_transition('rotation-angle-z');
        if (editing) {
            this._badge.set({visible: true, scale_x: 0, scale_y: 0});
            this._badge.ease({scale_x: 1, scale_y: 1, delay: index * 15, duration: 280, mode: EASE_OUT_BACK});
            if (this._grid.animate) {
                // Соседи покачиваются вразнобой.
                const side = index % 2 ? 1 : -1;
                this.rotation_angle_z = -2.2 * side;
                this.ease({rotation_angle_z: 2.2 * side, duration: 125 + index % 3 * 12, repeatCount: -1, autoReverse: true, mode: EASE_IN_OUT_QUAD});
            }
        } else {
            this._badge.ease({scale_x: 0, scale_y: 0, duration: 140, mode: EASE_OUT_QUAD, onComplete: () => this._badge.hide()});
            this.ease({rotation_angle_z: 0, duration: 140, mode: EASE_OUT_QUAD});
        }
    }
});

// Сетка кнопок панели. Долгое или правое нажатие включает правку, как на iPhone.
export class ControlGrid {
    constructor(island, settings, actions, root) {
        this.island = island;
        this.actions = actions;
        this.root = root;
        this.editing = false;
        this.actor = new St.Widget({layout_manager: new Clutter.FixedLayout()});
        this._settings = settings;
        this._buttons = [];
        this._settings.connectObject('changed::buttons', () => this.rebuild(), this);
        this.rebuild();
    }

    get animate() {
        return St.Settings.get().enable_animations;
    }

    get rows() {
        return Math.max(1, Math.ceil(this._buttons.length / COLUMNS));
    }

    get height() {
        return SIZE + (this.rows - 1) * STEP_Y;
    }

    rebuild() {
        if (this._saving)
            return;
        for (const button of this._buttons)
            button.destroy();
        this._buttons = [];
        for (const entry of this._settings.get_strv('buttons')) {
            const spec = this.actions.resolve(parse(entry));
            if (!spec || this._buttons.length === LIMIT)
                continue;
            const button = new ControlButton(spec, this);
            button.entry = entry;
            this._buttons.push(button);
            this.actor.add_child(button);
            button.sync(false);
        }
        this._arrange(false);
        this._buttons.forEach((button, i) => this.editing && button.setEditing(true, i));
        this.island.gridChanged();
    }

    _slot(index) {
        return {x: index % COLUMNS * STEP_X, y: Math.floor(index / COLUMNS) * STEP_Y};
    }

    _arrange(animate = this.animate) {
        this._buttons.forEach((button, i) => {
            if (!button.dragging)
                button.springs.to(this._slot(i), animate);
        });
    }

    sync() {
        for (const button of this._buttons)
            button.sync();
    }

    enter() {
        if (this.animate)
            this._buttons.forEach((button, i) => button.enter(i));
    }

    hint() {
        const button = this._buttons.find(b => b.hover || b.has_key_focus());
        this.island.setHint(this.editing ? 'Перетащи или убери кнопку' : button?.spec.name ?? null);
    }

    run(button) {
        this.actions.run(button.spec);
        // Службы отвечают не сразу, поэтому сверяемся несколько раз.
        let tries = 0;
        this.sync();
        this.island.later('toggles', 90, () => {
            this.sync();
            return ++tries < 8;
        });
    }

    setEditing(editing) {
        if (editing === this.editing)
            return;
        this.editing = editing;
        this._buttons.forEach((button, i) => {
            button.setEditing(editing, i);
            button.updateScale();
        });
        this.hint();
        this.island.editingChanged();
    }

    remove(button) {
        this._buttons.splice(this._buttons.indexOf(button), 1);
        button.reactive = false;
        button._pan.enabled = false;
        button.child.ease({scale_x: 0, scale_y: 0, opacity: 0, duration: 190, mode: EASE_IN_QUAD, onStopped: () => button.destroy()});
        this._arrange();
        this._save();
        this.island.gridChanged();
    }

    beginDrag(button, point) {
        const [x, y] = [button.springs.get('x'), button.springs.get('y')];
        this._from = {x, y, px: point.x, py: point.y};
        button.dragging = true;
        this.island.ui.dragging = true;
        this._grab = global.stage.grab(button);
        this.actor.set_child_above_sibling(button, null);
        button.updateScale();
    }

    drag(button, point) {
        if (!button.dragging)
            return;
        const x = this._from.x + point.x - this._from.px, y = this._from.y + point.y - this._from.py;
        button.springs.to({x, y}, this.animate, {x: {stiffness: 1400, damping: 70}, y: {stiffness: 1400, damping: 70}});
        const column = Math.max(0, Math.min(COLUMNS - 1, Math.round(x / STEP_X)));
        const row = Math.max(0, Math.min(this.rows - 1, Math.round(y / STEP_Y)));
        const to = Math.min(this._buttons.length - 1, row * COLUMNS + column);
        const from = this._buttons.indexOf(button);
        if (to !== from) {
            this._buttons.splice(from, 1);
            this._buttons.splice(to, 0, button);
            this._arrange();
        }
    }

    endDrag(button) {
        this._grab?.dismiss();
        this._grab = null;
        if (!button.dragging)
            return;
        button.dragging = false;
        this.island.ui.dragging = false;
        for (const name of ['x', 'y'])
            button.springs.tune(name, {stiffness: 380, damping: 28});
        button.updateScale();
        this._arrange();
        this._save();
    }

    _save() {
        this._saving = true;
        this._settings.set_strv('buttons', this._buttons.map(b => b.entry));
        this._saving = false;
    }

    destroy() {
        this._grab?.dismiss();
        this._grab = null;
        this._settings.disconnectObject(this);
        this._buttons = [];
    }
}
