// Открытые окна над меню приложений: при открытии они разлетаются со своих мест в ряд живых миниатюр,
// при закрытии возвращаются обратно.
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const GAP = 22, CAPTION = 30;
const mix = (a, b, p) => a + (b - a) * p;

export function openWindows() {
    return global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null).filter(window => !window.skip_taskbar && window.get_compositor_private());
}

// Раскладывает окна по рядам так, чтобы миниатюры вышли как можно крупнее.
export function arrange(sizes, width, height) {
    let best = null;
    for (let rows = 1; rows <= Math.min(3, sizes.length); rows++) {
        const line = (height - rows * CAPTION - (rows - 1) * GAP) / rows;
        if (line < 40)
            break;
        // Окна разной высоты рисуем в одном масштабе, но слишком мелкие немного подращиваем.
        const tallest = Math.max(...sizes.map(size => size.height));
        const scaled = sizes.map(size => {
            const scale = Math.min(line / tallest * Math.min(1.6, tallest / size.height), line / size.height, 1);
            return {width: size.width * scale, height: size.height * scale};
        });
        const perRow = Math.ceil(sizes.length / rows);
        const lines = [];
        for (let i = 0; i < scaled.length; i += perRow)
            lines.push(scaled.slice(i, i + perRow));
        const fit = Math.min(1, ...lines.map(items => (width - (items.length - 1) * GAP) / items.reduce((sum, item) => sum + item.width, 0)));
        if (fit <= 0)
            continue;
        const area = scaled.reduce((sum, item) => sum + item.width * item.height, 0) * fit * fit;
        if (!best || area > best.area)
            best = {area, lines, fit, line};
    }
    if (!best)
        return [];
    const {lines, fit, line} = best;
    const row = Math.min(line, Math.max(...lines.flat().map(item => item.height * fit)));
    const total = lines.length * (row + CAPTION) + (lines.length - 1) * GAP;
    let y = (height - total) / 2;
    return lines.flatMap(items => {
        let x = (width - items.reduce((sum, item) => sum + item.width * fit, 0) - (items.length - 1) * GAP) / 2;
        const placed = items.map(item => {
            const box = {x, y: y + row - item.height * fit, width: item.width * fit, height: item.height * fit};
            x += box.width + GAP;
            return box;
        });
        y += row + CAPTION + GAP;
        return placed;
    });
}

export class Windows {
    // front: слой меню, где ловятся нажатия. done: закрыть меню.
    constructor(front, done) {
        this._front = front;
        this._done = done;
        this._items = [];
    }

    get count() {
        return this._items.length;
    }

    get buttons() {
        return this._items.map(item => item.button);
    }

    // Попадает ли точка экрана на окно или его крестик.
    covers(x, y) {
        return this._items.some(({button, cross}) => [button, cross].some(actor => {
            const [left, top] = actor.get_transformed_position();
            return actor.visible && x >= left && y >= top && x < left + actor.width && y < top + actor.height;
        }));
    }

    // area в координатах монитора.
    show(monitor, area, px) {
        this.clear();
        this._monitor = monitor;
        this._area = area;
        this._px = px;
        // Слой лежит под панелью и островом. Фон закрывает сами окна, на их месте летят копии.
        this._layer = new Clutter.Actor({x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height, clip_to_allocation: true});
        Main.layoutManager.uiGroup.insert_child_above(this._layer, global.window_group);
        const wall = new Meta.BackgroundGroup();
        this._layer.add_child(wall);
        this._wall = new Background.BackgroundManager({container: wall, monitorIndex: monitor.index, controlPosition: false});
        const here = global.workspace_manager.get_active_workspace();
        this._desk = [];
        const copies = new Map();
        for (const actor of global.get_window_actors()) {
            const window = actor.meta_window;
            if (window.get_window_type() !== Meta.WindowType.DESKTOP || !actor.visible)
                continue;
            const copy = new Clutter.Clone({source: actor, x: actor.x - monitor.x, y: actor.y - monitor.y});
            this._layer.add_child(copy);
            this._desk.push(copy);
        }
        const windows = openWindows();
        // Порядок слоёв как на экране, порядок в ряду — по недавнему использованию.
        for (const window of global.display.sort_windows_by_stacking([...windows]))
            copies.set(window, this._copy(window, here));
        for (const window of windows)
            this._add(window, copies.get(window));
        this._layout();
    }

    _copy(window, here) {
        const actor = window.get_compositor_private();
        const frame = window.get_frame_rect(), whole = window.get_buffer_rect();
        const holder = new Clutter.Actor();
        const clone = new Clutter.Clone({source: actor, x: whole.x - frame.x, y: whole.y - frame.y});
        holder.add_child(clone);
        this._layer.add_child(holder);
        const seen = !window.minimized && window.located_on_workspace(here) && window.get_monitor() === this._monitor.index;
        return {holder, frame, seen};
    }

    _add(window, {holder, frame, seen}) {
        const app = Shell.WindowTracker.get_default().get_window_app(window);
        const title = window.get_title() || app?.get_name() || '';
        const button = new St.Button({style_class: 'glass-window', can_focus: true, track_hover: true, accessible_name: title,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE, opacity: 0});
        const caption = new St.BoxLayout({style_class: 'glass-window-caption', opacity: 0, x_align: Clutter.ActorAlign.CENTER});
        if (app)
            caption.add_child(app.create_icon_texture(16));
        caption.add_child(new St.Label({text: title, y_align: Clutter.ActorAlign.CENTER}));
        const cross = new St.Button({style_class: 'glass-window-close', accessible_name: 'Закрыть окно', opacity: 0,
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14})});
        const item = {window, holder, frame, seen, button, caption, cross};
        const lit = () => {
            const on = button.hover || cross.hover || button.has_key_focus();
            cross.ease({opacity: on && window.can_close() ? 255 : 0, duration: 140, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        };
        cross.track_hover = true;
        for (const source of [button, cross])
            source.connect('notify::hover', lit);
        button.connect('key-focus-in', lit);
        button.connect('key-focus-out', lit);
        button.connect('clicked', (_b, which) => which === Clutter.BUTTON_MIDDLE ? this._shut(window) : this.activate(item));
        cross.connect('clicked', () => this._shut(window));
        for (const actor of [button, caption, cross])
            this._front.insert_child_at_index(actor, 0);
        this._front.set_child_above_sibling(cross, button);
        window.connectObject('unmanaging', () => this._remove(item), this);
        this._items.push(item);
    }

    _shut(window) {
        window.delete(global.get_current_time());
    }

    activate(item) {
        this._layer.set_child_above_sibling(item.holder, null);
        // Окно с другого стола или свёрнутое появится на своём месте, лететь ему неоткуда.
        this._done();
        Main.activateWindow(item.window);
    }

    _remove(item) {
        const at = this._items.indexOf(item);
        if (at < 0)
            return;
        this._items.splice(at, 1);
        item.window.disconnectObject(this);
        const focused = item.button.has_key_focus();
        for (const actor of [item.holder, item.button, item.caption, item.cross])
            actor.destroy();
        if (focused)
            this._items[Math.min(at, this._items.length - 1)]?.button.grab_key_focus();
        this._layout(true);
    }

    _layout(glide = false) {
        const {x, y, width, height} = this._area, px = this._px;
        const places = arrange(this._items.map(item => item.frame), width, height);
        this._items.forEach((item, n) => {
            const box = places[n];
            item.slot = box ? {x: px(x + box.x), y: px(y + box.y), width: px(box.width), height: px(box.height)} : null;
            for (const actor of [item.button, item.caption, item.cross])
                actor.visible = !!box;
            if (!box)
                return;
            item.button.set_position(item.slot.x - 6, item.slot.y - 6);
            item.button.set_size(item.slot.width + 12, item.slot.height + 12);
            const wide = Math.min(Math.max(item.slot.width, 90), item.caption.get_preferred_width(-1)[1]);
            item.caption.set_position(px(item.slot.x + (item.slot.width - wide) / 2), px(item.slot.y + item.slot.height + 8));
            item.caption.set_width(wide);
            item.cross.set_position(px(item.slot.x + item.slot.width - 16), px(item.slot.y - 12));
        });
        if (this._progress !== undefined)
            this._paint(this._progress, glide && St.Settings.get().enable_animations);
    }

    // p: 0 — окна на своих местах, 1 — в ряду.
    paint(p) {
        if (this._layer)
            this._paint(p, false);
    }

    _paint(p, glide) {
        this._progress = p;
        const soft = Math.max(0, Math.min(1, p));
        for (const {holder, frame, seen, slot, button, caption} of this._items) {
            if (!slot) {
                holder.opacity = seen ? Math.round(255 * (1 - soft)) : 0;
                continue;
            }
            const from = seen ? {x: frame.x - this._monitor.x, y: frame.y - this._monitor.y, scale: 1}
                : {x: slot.x + slot.width * 0.06, y: slot.y + slot.height * 0.06, scale: slot.width / frame.width * 0.88};
            const scale = mix(from.scale, slot.width / frame.width, p);
            const to = {x: mix(from.x, slot.x, p), y: mix(from.y, slot.y, p), scale_x: scale, scale_y: scale};
            if (glide)
                holder.ease({...to, duration: 320, mode: Clutter.AnimationMode.EASE_OUT_EXPO});
            else if (!holder.get_transition('x') || p !== 1)
                holder.set(to);
            holder.opacity = seen ? 255 : Math.round(255 * soft);
            button.opacity = caption.opacity = Math.round(255 * Math.max(0, soft * 2 - 1));
        }
        for (const copy of this._desk)
            copy.opacity = Math.round(255 * (1 - soft));
    }

    clear() {
        for (const item of this._items) {
            item.window.disconnectObject(this);
            for (const actor of [item.button, item.caption, item.cross])
                actor.destroy();
        }
        this._items = [];
        this._wall?.destroy();
        this._wall = null;
        this._layer?.destroy();
        this._layer = null;
        this._progress = undefined;
    }
}
