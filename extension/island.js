import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PressureBarrier} from 'resource:///org/gnome/shell/ui/layout.js';

import {Actions} from './actions.js';
import {ControlGrid, shake} from './controls.js';
import {Glass} from './glass.js';
import {Media} from './media.js';
import {Spectrum} from './spectrum.js';
import {Springs} from './spring.js';
import {System} from './system.js';
import {Timer} from './timer.js';
import * as Views from './views.js';
import {Ring, RoundedCover, formatTime} from './widgets.js';

const ROOT = {width: 600, height: 300};
const GAP = 8;
const COVER = 64;
const EAR = 14;
const BUBBLE = 36;
// Сколько места вокруг острова ещё считается «мышь на острове».
const MARGIN = 14;
// Ширина участка верхнего края, который вызывает спрятанный остров.
const EDGE = 260;
const EDGE_PRESSURE = 100;
// Ширина, высота, радиус каждого вида.
const SIZE = {
    hidden: [120, 36, 18],
    idle: [128, 36, 18],
    music: [184, 36, 18],
    peek: [320, 54, 27],
    level: [260, 36, 18],
    info: [300, 40, 20],
    device: [308, 58, 29],
    timer: [150, 36, 18],
    record: [144, 36, 18],
    notice: [400, 96, 32],
    player: [400, 190, 40],
    home: [400, 200, 40],
};
// Место, размер и скругление обложки: x, y, масштаб, радиус в её собственных точках.
const COVER_AT = {
    music: [6, 6, 24 / COVER, 17],
    peek: [9, 9, 36 / COVER, 15],
    player: [20, 20, 1, 14],
};
const COMPACT = ['idle', 'music', 'timer', 'record'];
const EXPANDED = ['player', 'home'];
// Свёрнутая музыка: место вокруг названия и пределы его ширины.
const TRACK = {around: 84, min: 140, max: 186};
// Где на панели начинается сетка кнопок и сколько места занимает строка под ней.
const GRID_Y = 88;
const ROW = {gap: 16, height: 36, bottom: 16};
const BLUR = '@effects.blur.radius';
const PAUSED_TIMEOUT = 60;

// Остров показывает то, что происходит сейчас: музыку, таймер, запись, заряд, уведомления.
export class Island {
    constructor(extension, settings) {
        this._extension = extension;
        this.path = extension.path;
        this._settings = settings;
        this._enable();
    }

    openPreferences() {
        this._extension.openPreferences();
    }

    _enable() {
        this._timers = new Map();
        this._mode = 'hidden';
        this._page = null;
        this._toast = null;
        this._scale = 1;
        this._hover = false;
        this._expanded = false;
        this._covered = false;
        this._pausedLong = false;
        this._track = undefined;
        this._coverUrl = undefined;
        this._row = this._scrolled = this._playing = this._devicesKey = undefined;
        this._size = Object.fromEntries(Object.entries(SIZE).map(([k, v]) => [k, [...v]]));
        this._overview = Main.overview.visible;

        this.ui = {};
        this.media = new Media();
        this._timer = new Timer(this._settings);
        this._spectrum = new Spectrum(`${this.path}/spectrum`);
        this._away = false;
        this.system = new System(this, this._settings);
        this._actions = new Actions(this);
        this._build();
        this.media.connect('changed', () => this._syncMedia());
        this._clockSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._clock = new GnomeDesktop.WallClock();
        this._clock.connectObject('notify::clock', () => this.syncClock(), this);

        this._settings.connectObject('changed::shape', () => this._syncGlass(),
            'changed::island-glass', () => this._syncGlass(),
            'changed::clarity', () => this._syncGlass(),
            'changed::hide-under-windows', () => {
                this._syncBarrier();
                this._sync();
            }, this);
        St.Settings.get().connectObject('notify::high-contrast', () => this._syncGlass(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._place(), this);
        const overview = shown => {
            this._overview = shown;
            this._sync();
        };
        Main.overview.connectObject('showing', () => overview(true), 'hiding', () => overview(false),
            'hidden', () => overview(false), this);
        Main.messageTray.connectObject('notify::visible', () => this._sync(), this);
        // Пока выбирают область снимка или записи, остров не мешает.
        Main.screenshotUI.connectObject('notify::visible', () => {
            this._sync();
            this.system.queueNext();
        }, this);
        global.display.connectObject('window-created', (_d, window) => {
            this._watchWindow(window);
            this._queueCovered();
        }, this);
        global.window_manager.connectObject(
            'map', () => this._queueCovered(),
            'destroy', () => this._queueCovered(),
            'minimize', () => this._queueCovered(),
            'unminimize', () => this._queueCovered(),
            'switch-workspace', () => this._queueCovered(), this);
        for (const actor of global.get_window_actors())
            this._watchWindow(actor.meta_window);
        Main.wm.addKeybinding('toggle-island', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.toggle());

        this._place();
        this._syncGlass(false);
        this.syncClock();
        this.gridChanged();
        this._syncMedia();
        this._covered = this._glass.busy = this._isCovered();
        this._syncBarrier();
        this.activitiesChanged();
        this._layout(false);
        if (Main.layoutManager._startingUp)
            Main.layoutManager.connectObject('startup-complete', () => {
                this._sync();
                this.system.queueNext();
            }, this);
        else
            this._sync();
    }

    destroy() {
        Main.wm.removeKeybinding('toggle-island');
        this._toast = null;
        for (const id of this._timers.values())
            GLib.source_remove(id);
        this._timers.clear();
        this._settings.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.messageTray.disconnectObject(this);
        Main.screenshotUI.disconnectObject(this);
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        for (const actor of global.get_window_actors())
            actor.meta_window?.disconnectObject(this);
        this._clock.disconnectObject(this);
        this._clock = this._clockSettings = null;
        this._removeBarrier();
        this.grid.destroy();
        this._actions.destroy();
        this.system.destroy();
        this._spectrum.stop();
        this.media.destroy();
        this._springs.destroy();
        Main.layoutManager.untrackChrome(this._root);
        this._root.destroy();
        this.grid = this._actions = this.system = this.media = this._spectrum = this._springs = this._timer = null;
        this._root = this._glass = this._zone = this._island = this._hit = this._cover = this._layers = this._ears = this._bubble = null;
        this.ui = this._settings = null;
    }

    // ---------- Сборка

    _build() {
        this._root = new Clutter.Actor({...ROOT, reactive: false, clip_to_allocation: true});
        // Стекло лежит под всем островом и рисует его вместе со вторым пузырьком.
        this._glass = new Glass();
        this._glass.limit = [ROOT.width, ROOT.height];
        this._glass.catchUp = 200;
        this._glass.connect('failed', () => this._syncGlass());
        this._root.add_child(this._glass);
        this._ears = [0, 1].map(side => this._buildEar(side));
        // Зона держит остров открытым: она шире него и доходит до самого края экрана.
        // Сам остров лежит рядом, а не внутри: смена размеров зоны никогда не сдвигает его.
        this._zone = new St.Widget({reactive: true, track_hover: true});
        this._root.add_child(this._zone);

        this._bubble = new St.Button({style_class: 'dynamic-island-bubble', width: BUBBLE, height: BUBBLE, visible: false, can_focus: true});
        this._bubble.set_pivot_point(0.5, 0.5);
        const inside = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this._bubbleRing = new Ring(24, {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true});
        this._bubbleDot = new St.Widget({style_class: 'dynamic-island-dot', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true});
        inside.add_child(this._bubbleRing);
        inside.add_child(this._bubbleDot);
        this._bubble.set_child(inside);
        this._bubble.connect('clicked', () => this._openActivity(this._second));
        this._root.add_child(this._bubble);

        this._island = new St.Widget({reactive: true, track_hover: true, clip_to_allocation: true,
            layout_manager: new Clutter.FixedLayout(), accessible_name: 'Динамический остров'});
        this._island.set_pivot_point(0.5, 0);
        this._root.add_child(this._island);
        for (const actor of [this._zone, this._island, this._bubble]) {
            actor.connect('notify::hover', () => this._onHover());
            actor.connect('scroll-event', (_a, event) => this._onScroll(event));
        }

        this.grid = new ControlGrid(this, this._settings, this._actions, this._root);

        this._layers = {};
        for (const [name, build] of Object.entries({
            idle: Views.buildIdle, music: Views.buildMusic, peek: Views.buildPeek, level: Views.buildLevel,
            info: Views.buildInfo, device: Views.buildDevice, timer: Views.buildTimer, record: Views.buildRecord, notice: Views.buildNotice,
            player: Views.buildPlayer, home: Views.buildHome,
        })) {
            const layer = build(this.ui, this);
            const [width, height] = this._size[name];
            layer.set({width, height, opacity: 0, visible: false, scale_x: 0.88, scale_y: 0.88});
            layer.set_pivot_point(0.5, 0.5);
            const blur = new Shell.BlurEffect({name: 'blur', radius: 0, brightness: 1, mode: Shell.BlurMode.ACTOR});
            blur.enabled = false;
            layer.add_effect(blur);
            this._layers[name] = layer;
            this._island.add_child(layer);
        }

        this._cover = new St.Icon({width: COVER, height: COVER, icon_size: COVER, opacity: 0,
            fallback_icon_name: 'audio-x-generic-symbolic', style: 'background-color: rgba(255,255,255,0.16); color: #d0d0d6;'});
        this._cover.set_pivot_point(0.5, 0.5);
        this._coverEffect = new RoundedCover();
        this._cover.add_effect(this._coverEffect);
        this._island.add_child(this._cover);

        this._hit = new St.Button({style_class: 'dynamic-island-hit', can_focus: true, accessible_name: 'Раскрыть остров',
            button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO});
        this._hit.connect('clicked', (_b, button) => {
            if (button === 2)
                this.media.player?.playPause();
            else
                this._openActivity(this._mode === 'peek' ? 'music' : this._mode);
        });
        // Под пальцем остров чуть сжимается.
        this._hit.connect('notify::pressed', () => this._springs.to({press: this._hit.pressed ? 0.95 : 1}, this._animate));
        this._island.add_child(this._hit);

        this._springs = new Springs(this._root, () => this._paint());
        // При выходе из системы GNOME убирает остров сам, и рисовать становится некого.
        this._root.connect('destroy', () => this._springs?.destroy());
        const [w, h, r] = SIZE.hidden;
        for (const [name, value, options] of [
            ['w', w], ['h', h], ['r', r], ['y', -h - 16], ['press', 1, {stiffness: 700, damping: 30, epsilon: 0.0005}],
            ['cx', 6], ['cy', 6], ['cs', 24 / COVER, {epsilon: 0.0005}], ['cr', 17],
            ['co', 0, {stiffness: 500, damping: 45, epsilon: 0.004}],
            ['b', 0, {stiffness: 260, damping: 21, epsilon: 0.002}],
        ])
            this._springs.add(name, value, options);

        this._root.connect('notify::visible', () => this._syncWave());
        // Прячется в полноэкранных играх и видео вместе с панелью.
        Main.layoutManager.addChrome(this._root, {trackFullscreen: true});
    }

    _buildEar(side) {
        const ear = new St.DrawingArea({width: EAR, height: EAR, visible: false});
        ear.connect('repaint', area => {
            const cr = area.get_context();
            const [w, h] = area.get_surface_size();
            cr.moveTo(side ? 0 : w, 0);
            cr.lineTo(side ? w : 0, 0);
            if (side)
                cr.arcNegative(w, h, w, -Math.PI / 2, -Math.PI);
            else
                cr.arc(0, h, w, -Math.PI / 2, 0);
            cr.closePath();
            cr.setSourceRGBA(0, 0, 0, 1);
            cr.fill();
            cr.$dispose();
        });
        this._root.add_child(ear);
        return ear;
    }

    get root() {
        return this._root;
    }

    get _animate() {
        return St.Settings.get().enable_animations;
    }

    // ---------- Таймауты

    later(name, ms, callback) {
        this.cancel(name);
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            if (callback() === GLib.SOURCE_CONTINUE)
                return GLib.SOURCE_CONTINUE;
            // Обратный вызов мог завести новый таймер с тем же именем.
            if (this._timers.get(name) === id)
                this._timers.delete(name);
            return GLib.SOURCE_REMOVE;
        });
        this._timers.set(name, id);
    }

    cancel(name) {
        const id = this._timers.get(name);
        if (id)
            GLib.source_remove(id);
        this._timers.delete(name);
    }

    // ---------- Мышь и край экрана

    _pointerInside() {
        const [px, py] = global.get_pointer();
        const x = this._root.x + this._zone.x, y = this._root.y;
        return px >= x && px < x + this._zone.width && py >= y && py < y + this._zone.height;
    }

    _onHover() {
        if (this._zone.hover || this._island.hover || this._bubble.hover) {
            this.cancel('close');
            this._setHover(true);
        } else {
            this._watchLeave(this.grid.editing ? 6000 : this._expanded ? 500 : 180);
        }
    }

    // Закрываемся, только когда мышь правда ушла из зоны, а не потому что остров сдвинулся под ней.
    _watchLeave(ms) {
        this.later('close', ms, () => {
            if (this.ui.dragging || this._pointerInside())
                return GLib.SOURCE_CONTINUE;
            this._expanded = false;
            this._setHover(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _setHover(hover) {
        this._hover = hover;
        this._sync();
    }

    _reveal() {
        if (this._mode !== 'hidden' || !this._covered || !this._root.visible)
            return;
        this._setHover(true);
        this._watchLeave(900);
    }

    _onScroll(event) {
        if (EXPANDED.includes(this._mode) || this._mode === 'notice')
            return Clutter.EVENT_PROPAGATE;
        let delta = 0;
        switch (event.get_scroll_direction()) {
        case Clutter.ScrollDirection.UP:
            delta = 0.05;
            break;
        case Clutter.ScrollDirection.DOWN:
            delta = -0.05;
            break;
        case Clutter.ScrollDirection.SMOOTH:
            delta = -event.get_scroll_delta()[1] * 0.05;
            break;
        }
        if (delta)
            this.system.changeVolume(delta);
        return Clutter.EVENT_STOP;
    }

    _syncBarrier() {
        const monitor = Main.layoutManager.primaryMonitor;
        const above = monitor && Main.layoutManager.monitors.some(m => m !== monitor && m.y + m.height <= monitor.y &&
            m.x < monitor.x + monitor.width && m.x + m.width > monitor.x);
        const wanted = monitor && !above && this._covered && this._settings.get_boolean('hide-under-windows');
        if (!wanted) {
            this._removeBarrier();
            return;
        }
        const x = monitor.x + Math.round((monitor.width - EDGE) / 2);
        if (this._barrier?.x1 === x && this._barrier?.y1 === monitor.y)
            return;
        this._removeBarrier();
        this._pressure = new PressureBarrier(EDGE_PRESSURE, 1000, Shell.ActionMode.NORMAL);
        this._pressure.connect('trigger', () => this._reveal());
        this._barrier = new Meta.Barrier({backend: global.backend, x1: x, x2: x + EDGE, y1: monitor.y, y2: monitor.y,
            directions: Meta.BarrierDirection.POSITIVE_Y});
        this._pressure.addBarrier(this._barrier);
    }

    _removeBarrier() {
        if (!this._barrier)
            return;
        this._pressure.destroy();
        this._barrier.destroy();
        this._pressure = this._barrier = null;
    }

    // ---------- Действия

    toggle() {
        if (this._expanded)
            this.collapse();
        else
            this.openPage(this.media.active ? 'player' : 'home', 6000);
    }

    collapse() {
        this._expanded = false;
        this._hover = false;
        this._sync();
    }

    // Прячет остров целиком и только потом делает дело: на снимок экрана он попасть не должен.
    vanish(callback) {
        this._expanded = this._hover = false;
        this._away = true;
        this._sync();
        this.later('vanish', this._animate ? 340 : 60, () => {
            callback();
            this.later('away', 700, () => {
                this._away = false;
                this._sync();
                this.system.queueNext();
            });
        });
    }

    openPage(page, ms = 4000) {
        this._page = page;
        this._expanded = true;
        this._dropToast();
        this._sync();
        if (!this._pointerInside())
            this._watchLeave(ms);
    }

    _openActivity(name) {
        if (name === 'record')
            this.system.stopRecording();
        else
            this.openPage(name === 'music' ? 'player' : 'home');
    }

    startTimer(seconds) {
        this._timer.start(seconds);
        this.activitiesChanged();
    }

    changeTimer(change) {
        change(this._timer);
        this.activitiesChanged();
    }

    nextOutput() {
        const name = this.system.nextOutput();
        this.collapse();
        this.showInfo({icon: 'audio-speakers-symbolic', title: name ?? 'Других устройств вывода нет', value: '', color: '#ffffff'});
    }

    outputChanged() {
        // Помощник слушает прежнее устройство, запускаем его заново.
        if (this._spectrum.running) {
            this._spectrum.stop();
            this._spectrum.start();
        }
    }

    // ---------- Короткие сообщения

    get expanded() {
        return this._expanded;
    }

    get busy() {
        return this._toast?.rank === 3;
    }

    // Острова нет всего мгновение: закрывается окно снимка или GNOME ещё запускается. Уведомлению стоит подождать.
    get resting() {
        return this._away || Main.screenshotUI.visible || Main.layoutManager._startingUp;
    }

    // Ранг решает, что важнее: 1 смена трека, 2 громкость и питание, 3 уведомление.
    canShow(rank) {
        const native = Main.messageTray.visible && Main.messageTray._banner;
        return !this._overview && !this._away && !Main.screenshotUI.visible && !Main.layoutManager._startingUp && this._root.visible && !native && !this._expanded &&
            (this._toast?.rank ?? 0) <= rank;
    }

    _showToast(mode, rank, ms, done = null) {
        if (!this.canShow(rank))
            return false;
        const same = this._toast?.mode === mode;
        if (!same)
            this._dropToast();
        this._toast = {mode, rank, done};
        this._armToast(ms);
        this._sync();
        if (same && this._animate && (mode === 'notice' || mode === 'info'))
            this._springs.kick('w', 260);
        return true;
    }

    _armToast(ms) {
        this.later('toast', ms, () => {
            // Уведомление ждёт, пока его читают или пока человек не вернулся к компьютеру.
            const important = this._toast?.rank === 3;
            if (important && (this._hover || Main.messageTray.idleMonitor.get_idletime() > ms))
                return GLib.SOURCE_CONTINUE;
            this._dropToast();
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _dropToast() {
        const toast = this._toast;
        this._toast = null;
        toast?.done?.();
    }

    endToast(mode) {
        if (this._toast?.mode !== mode)
            return;
        this.cancel('toast');
        this._dropToast();
        this._sync();
    }

    showLevel(icon, text, level, max) {
        if (!icon || !this.canShow(2))
            return false;
        const ui = this.ui;
        const value = level ?? -1;
        const share = Math.max(0, Math.min(1, value / (max > 0 ? max : 1)));
        ui.levelIcon.gicon = icon;
        ui.levelTrack.visible = ui.levelValue.visible = value >= 0 && !text;
        ui.levelText.visible = !!text;
        ui.levelText.text = text ?? '';
        ui.levelValue.text = `${Math.round(value * 100)} %`;
        ui.levelFill.set_style(value > 1 ? 'background-color: #ff9f0a;' : '');
        const width = share * ui.levelTrack.width;
        if (this._mode === 'level')
            ui.levelFill.ease({width, duration: 110, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        else
            ui.levelFill.set({width});
        return this._showToast('level', 2, 1500);
    }

    showInfo({icon, title, value, color}) {
        const ui = this.ui;
        if (!this.canShow(2))
            return false;
        ui.infoIcon.icon_name = icon;
        ui.infoIcon.set_style(`color: ${color};`);
        ui.infoTitle.text = title;
        ui.infoValue.text = value;
        ui.infoValue.set_style(`color: ${color};`);
        return this._showToast('info', 2, 3200);
    }

    // Геймпад, мышь или наушники: кольцо заполняется до заряда, цифры бегут вместе с ним.
    showDevice({name, icon, connected, percent}, state) {
        const {ui} = this;
        const known = connected && percent !== null;
        if (!this.canShow(2)) {
            // В полноэкранной игре острова нет, поэтому говорим обычным окошком GNOME.
            if (!this._root.visible && connected) {
                Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: icon}),
                    known ? `${name}: ${percent} %` : `${name}: подключено`, known ? percent / 100 : null, 1);
            }
            return false;
        }
        const color = !connected ? '#8e8e93' : !known || percent > 30 ? '#30d158' : percent > 15 ? '#ff9f0a' : '#ff453a';
        ui.deviceIcon.icon_name = icon;
        ui.deviceIcon.set_style(`color: ${connected ? '#fff' : '#8e8e93'};`);
        ui.deviceName.text = name;
        ui.deviceState.text = state;
        ui.devicePercent.set_style(`color: ${color};`);
        ui.deviceRing.color = color;
        const shown = this._showToast('device', 2, 4200);
        ui.deviceRing.fillTo(connected ? known ? percent / 100 : 1 : 0, this._animate && connected, share => {
            ui.devicePercent.text = known ? `${Math.round(percent * share)} %` : '';
        });
        if (this._animate && connected)
            shake(ui.deviceIcon);
        return shown;
    }

    showNotice(notice, ms, update = false) {
        const ui = this.ui;
        if (!this.canShow(3))
            return false;
        ui.notice = notice;
        ui.noticeIcon.gicon = notice.icon ?? new Gio.ThemedIcon({name: 'dialog-information-symbolic'});
        ui.noticeSource.text = notice.source;
        ui.noticeTitle.text = notice.title;
        ui.noticeBody.text = notice.body;
        ui.noticeOpen.accessible_name = `${notice.source}: ${notice.title}. ${notice.body}`;
        ui.noticeActions.destroy_all_children();
        for (const {label, run} of notice.actions) {
            const button = new St.Button({style_class: 'dynamic-island-chip', label, can_focus: true, x_expand: true});
            button.connect('clicked', run);
            ui.noticeActions.add_child(button);
        }
        ui.noticeActions.visible = notice.actions.length > 0;
        // Короткому тексту хватает одной строки.
        const long = ui.noticeBody.clutter_text.get_preferred_height(ui.noticeBody.width)[1] > 24;
        const top = long ? 98 : notice.body ? 82 : 70;
        ui.noticeActions.y = top - 2;
        ui.noticeOpen.height = top;
        this._size.notice[1] = top + (notice.actions.length ? 44 : 0);
        this._layers.notice.height = this._size.notice[1];
        if (update && this._toast?.mode === 'notice')
            this._toast.done = null;
        return this._showToast('notice', 3, ms, notice.done);
    }

    _timerDone() {
        const minutes = Math.max(1, Math.round(this._timer.total / 60));
        this._timer.stop();
        this.activitiesChanged();
        global.display.get_sound_player().play_from_theme('alarm-clock-elapsed', 'Таймер', null);
        const close = () => this.endToast('notice');
        this._expanded = false;
        const shown = this.showNotice({
            icon: new Gio.ThemedIcon({name: 'alarm-symbolic'}), source: 'Таймер', title: 'Время вышло', body: `Прошло ${minutes} мин`,
            actions: [{label: 'Ещё 5 мин', run: () => {
                close();
                this.startTimer(300);
            }}, {label: 'Готово', run: close}],
            activate: close, dismiss: close, done: () => this.system?.queueNext(),
        }, 30000);
        // В игре или обзоре острова не видно, поэтому говорим обычным уведомлением.
        if (!shown)
            Main.notify('Время вышло', `Таймер: ${minutes} мин`);
    }

    // ---------- Состояние

    // Что идёт сейчас, самое важное первым.
    get _activities() {
        const list = [];
        if (this.media.active && !this._pausedLong)
            list.push('music');
        if (this.system.recordingSince)
            list.push('record');
        if (this._timer.active)
            list.push('timer');
        return list;
    }

    _wanted() {
        // Сам лоток уведомлений бывает «видимым» и без уведомления.
        const native = Main.messageTray.visible && Main.messageTray._banner;
        if (this._overview || native || this._away || Main.screenshotUI.visible || Main.layoutManager._startingUp)
            return 'hidden';
        if (this._expanded)
            return this._page === 'player' && this.media.active ? 'player' : 'home';
        if (this._toast)
            return this._toast.mode;
        if (this._covered && !this._hover && this._settings.get_boolean('hide-under-windows'))
            return 'hidden';
        const [first = 'idle'] = this._activities;
        // Навёл мышь на музыку: видно название.
        return first === 'music' && this._hover && !this._bubble.hover ? 'peek' : first;
    }

    _sync() {
        if (!this.system)
            return;
        const mode = this._wanted();
        if (mode === 'hidden') {
            this._expanded = false;
            if (this._toast) {
                this.cancel('toast');
                this._dropToast();
            }
        }
        const second = COMPACT.includes(mode) || mode === 'peek' ? this._activities[1] ?? null : null;
        if (second)
            this._second = second;
        this._bubbleOn = !!second;
        this._bubbleRing.visible = this._second === 'timer';
        this._bubbleDot.visible = this._second === 'record';
        this._bubble.accessible_name = this._second === 'record' ? 'Остановить запись' : 'Таймер';
        if (mode !== this._mode) {
            const previous = this._layers[this._mode], next = this._layers[mode];
            // Пока остров был раскрыт, уведомления ждали своей очереди.
            if (EXPANDED.includes(this._mode) && !EXPANDED.includes(mode))
                this.system.queueNext();
            this._growing = this._size[mode][0] * this._size[mode][1] > this._size[this._mode][0] * this._size[this._mode][1];
            this._mode = mode;
            this._swap(previous, next);
            if (mode !== 'home')
                this.grid.setEditing(false);
            this._hit.visible = COMPACT.includes(mode) || mode === 'peek';
            if (mode === 'player')
                this._startPosition();
            else
                this.cancel('position');
            if (mode === 'home')
                this._startHome();
            else
                this.cancel('home');
        }
        this._layout(this._animate);
        this._syncWave();
        if (mode !== 'music') {
            this.ui.track.stop();
        } else if (this._scrolled !== this._track && this._animate) {
            this._scrolled = this._track;
            this.ui.track.run();
        }
    }

    // Старое содержимое размывается и тает, новое проступает из размытия.
    _swap(previous, next) {
        const blur = layer => layer.get_effect('blur');
        if (previous) {
            blur(previous).enabled = true;
            previous.ease_property(BLUR, 14, {duration: 110, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            previous.ease({opacity: 0, scale_x: 0.88, scale_y: 0.88, duration: 110, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    previous.hide();
                    blur(previous).enabled = false;
                }});
        }
        if (next) {
            next.show();
            blur(next).enabled = true;
            blur(next).radius = 18;
            next.ease_property(BLUR, 0, {delay: 60, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    blur(next).enabled = false;
                }});
            next.ease({opacity: 255, scale_x: 1, scale_y: 1, delay: 60, duration: 280, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }
    }

    _layout(animate) {
        const mode = this._mode;
        const notch = this._settings.get_string('shape') === 'notch';
        let [w, h, r] = this._size[mode];
        if (this._hover && COMPACT.includes(mode)) {
            w += 12;
            h += 2;
            r += 1;
        }
        const y = mode === 'hidden' ? -h - 16 : notch ? 0 : GAP;
        this._glass.lively = this._overview || !COMPACT.includes(mode);
        this._notch = notch;
        this._style = null;
        // Размер зоны берём от цели, а не от пружины, чтобы она не дрожала под мышью.
        const wide = w + (this._bubbleOn ? 2 * (BUBBLE + GAP) : 0);
        const held = this._hover || this._expanded;
        const zone = held ? Math.max(wide, this._covered ? EDGE : 0) + 2 * MARGIN : wide;
        this._zone.set_position(Math.round((ROOT.width - zone) / 2), 0);
        this._zone.set_size(zone, mode === 'hidden' ? 1 : y + h + (held ? MARGIN : 0));
        this._zone.reactive = mode !== 'hidden';

        const [cx, cy, cs, cr] = COVER_AT[mode] ?? COVER_AT.music;
        const shown = mode in COVER_AT;
        // На паузе обложка в плеере чуть сжимается к своей середине.
        const rest = mode === 'player' && !this.media.playing ? 0.86 : 1;
        const inset = COVER * cs * (1 - rest) / 2 + (mode === 'music' ? (h - SIZE.music[1]) / 2 : 0);
        // Раскрывается упруго, схлопывается спокойнее. Ширина чуть обгоняет высоту.
        const grow = this._growing;
        this._springs.to({
            w, h, r, y,
            cx: cx + inset, cy: cy + inset, cs: cs * rest, cr,
            co: shown ? 1 : 0, b: this._bubbleOn ? 1 : 0,
        }, animate, {
            w: {stiffness: grow ? 300 : 340, damping: grow ? 24 : 30},
            h: {stiffness: grow ? 250 : 340, damping: grow ? 23 : 32},
            y: {stiffness: 300, damping: 26},
        });
        this._paint();
    }

    // Вызывается каждый кадр, пока пружины движутся.
    _paint() {
        const s = this._springs;
        const w = Math.max(8, s.get('w')), h = Math.max(2, s.get('h')), y = s.get('y');
        const x = (ROOT.width - w) / 2;
        this._island.set_position(x, y);
        this._island.set_size(w, h);
        this._island.set_scale(s.get('press'), s.get('press'));
        this._hit.set_size(w, h);
        const r = Math.round(Math.max(0, Math.min(s.get('r'), h / 2)) * 2) / 2;
        const style = `background-color: ${this._glassy ? 'transparent' : '#000'}; border-radius: ${this._notch ? `0 0 ${r}px ${r}px` : `${r}px`};`;
        if (style !== this._style) {
            this._style = style;
            this._island.set_style(style);
        }
        for (const [name, layer] of Object.entries(this._layers)) {
            if (layer.visible)
                layer.set_position((w - this._size[name][0]) / 2, EXPANDED.includes(name) || name === 'notice' ? 0 : (h - this._size[name][1]) / 2);
        }
        const opacity = Math.max(0, Math.min(1, s.get('co')));
        this._cover.visible = opacity > 0;
        if (opacity > 0) {
            const cs = s.get('cs');
            this._cover.opacity = Math.round(opacity * 255);
            // Масштаб идёт от середины, а cx и cy заданы для видимого левого верхнего угла.
            const shift = COVER * (1 - cs) / 2;
            this._cover.set_position(s.get('cx') - shift, s.get('cy') - shift);
            this._cover.set_scale(cs, cs);
            this._coverEffect.set_uniform_float('radius', 1, [s.get('cr') / COVER]);
            // Текстура эффекта чуть больше обложки, поэтому край рисуем с отступом.
            this._coverEffect.set_uniform_float('inset', 1, [1.5 / (COVER * cs * this._scale)]);
        }
        // Второй пузырёк отрывается от острова и вытекает вправо.
        const b = s.get('b');
        this._bubble.visible = b > 0.01;
        if (this._bubble.visible) {
            this._bubble.set_position(x + w - BUBBLE + b * (BUBBLE + GAP), y + (h - BUBBLE) / 2);
            this._bubble.set_scale(0.5 + 0.5 * b, 0.5 + 0.5 * b);
        }
        this._glass.visible = this._glassy && y + h > 0;
        if (this._glass.visible) {
            // Нажатие сжимает остров к середине верхнего края, стекло повторяет то же.
            const press = s.get('press'), gw = w * press;
            this._glass.setShape({x: (ROOT.width - gw) / 2, y, width: gw, height: h * press}, r * press, this._bubble.visible ? {
                x: x + w - BUBBLE / 2 + b * (BUBBLE + GAP), y: y + h / 2, r: BUBBLE / 2 * (0.5 + 0.5 * b),
                // Пока пузырёк отрывается, между ним и островом тянется перемычка.
                pull: 22 * Math.max(0, 1 - b),
            } : null);
        }
        const size = Math.min(EAR, h);
        this._ears.forEach((ear, side) => {
            ear.visible = this._notch && this._mode !== 'hidden' && h >= EAR;
            if (ear.visible) {
                ear.set_size(size, size);
                ear.set_position(side ? x + w : x - size, y);
            }
        });
    }

    // Литой остров продолжает чёрный край экрана, стеклом бывает только капля.
    _syncGlass(sync = true) {
        this._glassy = this._settings.get_boolean('island-glass') && this._settings.get_string('shape') === 'pill' &&
            !St.Settings.get().high_contrast && !this._glass.broken;
        this._glass.clarity = this._settings.get_int('clarity') / 100;
        for (const actor of [this._island, this._bubble])
            actor[this._glassy ? 'add_style_class_name' : 'remove_style_class_name']('glass');
        this._style = null;
        if (sync) {
            this._sync();
            this._layout(false);
        }
    }

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this._scale = global.display.get_monitor_scale(monitor.index);
        this._root.set_position(monitor.x + Math.round((monitor.width - ROOT.width) / 2), monitor.y);
        this._glass.setMonitor(monitor, this._scale);
        this._syncBarrier();
        this._queueCovered();
    }

    // ---------- Окна под островом

    _watchWindow(window) {
        window.connectObject(
            'position-changed', () => this._queueCovered(),
            'size-changed', () => this._queueCovered(),
            'workspace-changed', () => this._queueCovered(), this);
    }

    _queueCovered() {
        if (this._timers.has('covered'))
            return;
        this.later('covered', 60, () => {
            const covered = this._isCovered();
            if (covered !== this._covered) {
                this._covered = this._glass.busy = covered;
                this._syncBarrier();
                this._sync();
            }
        });
    }

    _isCovered() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return false;
        const width = 2 * (BUBBLE + GAP) + TRACK.around + TRACK.max;
        const zone = new Mtk.Rectangle({x: monitor.x + Math.round((monitor.width - width) / 2), y: monitor.y,
            width, height: GAP + SIZE.music[1] + 4});
        const types = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];
        return global.workspace_manager.get_active_workspace().list_windows().some(window =>
            !window.minimized && !window.skip_taskbar && types.includes(window.get_window_type()) &&
            window.get_frame_rect().overlap(zone));
    }

    // ---------- Время, таймер, запись

    syncClock() {
        const {ui} = this;
        const now = GLib.DateTime.new_now_local();
        const time = now.format(this._clockSettings.get_string('clock-format') === '12h' ? '%-I:%M' : '%H:%M');
        ui.time.text = ui.bigTime.text = time;
        const date = now.format('%A, %-d %B');
        this._date = date.charAt(0).toUpperCase() + date.slice(1);
        if (!ui.hint)
            ui.date.text = this._date;
    }

    // Под часами вместо даты на миг проступает название кнопки.
    setHint(hint) {
        const {ui} = this;
        if (!ui?.date || hint === (ui.hint ?? null))
            return;
        ui.hint = hint;
        const swap = () => {
            ui.date.text = ui.hint ?? this._date;
        };
        if (!this._animate) {
            swap();
            return;
        }
        ui.date.ease({opacity: 0, translation_y: -5, duration: 70, mode: Clutter.AnimationMode.EASE_IN_QUAD, onComplete: () => {
            swap();
            ui.date.translation_y = 6;
            ui.date.ease({opacity: 255, translation_y: 0, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }});
    }

    // ---------- Сетка кнопок

    gridChanged() {
        if (!this.grid || !this.ui.rows)
            return;
        const y = GRID_Y + this.grid.height + ROW.gap;
        this.grid.actor.set_size(356, this.grid.height);
        for (const row of Object.values(this.ui.rows))
            row.y = y;
        this._size.home[1] = y + ROW.height + ROW.bottom;
        this._layers.home.height = this._size.home[1];
        this._growing = false;
        if (this._mode === 'home')
            this._layout(this._animate);
    }

    editingChanged() {
        this._syncRow();
        if (this.grid.editing && !this._pointerInside())
            this._watchLeave(6000);
    }

    // Нижняя строка: длительности, отсчёт или кнопки правки. Одна уезжает, другая выезжает.
    _syncRow() {
        const {ui} = this;
        const name = this.grid.editing ? 'edit' : this._timer.active ? 'countdown' : 'presets';
        if (name === this._row)
            return;
        const old = ui.rows[this._row], row = ui.rows[name];
        this._row = name;
        const animate = this._animate && this._mode === 'home';
        for (const actor of Object.values(ui.rows)) {
            if (actor !== old && actor !== row)
                actor.hide();
        }
        old?.ease({opacity: 0, translation_x: -24, duration: animate ? 120 : 0, mode: Clutter.AnimationMode.EASE_IN_QUAD, onComplete: () => old.hide()});
        row.remove_all_transitions();
        row.set({visible: true, opacity: 0, translation_x: 28});
        row.ease({opacity: 255, translation_x: 0, delay: animate ? 80 : 0, duration: animate ? 360 : 0, mode: Clutter.AnimationMode.EASE_OUT_BACK});
    }

    // Таймер или запись начались, изменились или кончились.
    activitiesChanged() {
        if (!this.system)
            return;
        this._tickActivities();
        if (this.system.recordingSince || this._timer.active && !this._timer.paused) {
            if (!this._timers.has('activities')) {
                this.later('activities', 1000, () => {
                    this._tickActivities();
                    return this.system.recordingSince || this._timer.active && !this._timer.paused ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
                });
            }
        } else {
            this.cancel('activities');
        }
        this._sync();
    }

    _tickActivities() {
        const {ui, _timer: timer} = this;
        if (this.system.recordingSince)
            ui.recordTime.text = formatTime(GLib.get_monotonic_time() - this.system.recordingSince);
        this._syncRow();
        if (!timer.active)
            return;
        ui.timerLeft.text = ui.homeLeft.text = formatTime(timer.left * 1e6);
        ui.timerRing.progress = ui.homeRing.progress = this._bubbleRing.progress = timer.left / timer.total;
        ui.timerPause.child.icon_name = timer.paused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic';
        if (timer.expired)
            this.later('timer-done', 0, () => this._timerDone());
    }

    _startHome() {
        const update = () => {
            const {ui} = this;
            const battery = this.system.battery;
            ui.batteryIcon.visible = ui.batteryText.visible = !!battery;
            if (battery) {
                ui.batteryIcon.icon_name = battery.icon;
                ui.batteryText.text = `${battery.percent} %`;
            }
            ui.toPlayer.visible = this.media.active;
            this._syncDevices();
            this.grid.sync();
            return GLib.SOURCE_CONTINUE;
        };
        update();
        this.grid.enter();
        this.later('home', 1000, update);
    }

    _syncDevices() {
        const list = this.system.devices.charged.slice(0, 2);
        const key = JSON.stringify(list.map(d => [d.icon, d.percent]));
        if (key === this._devicesKey)
            return;
        this._devicesKey = key;
        const box = this.ui.devices;
        box.destroy_all_children();
        box.add_child(new St.Widget({x_expand: true}));
        for (const {icon, name, percent} of list) {
            const color = percent > 20 ? '#fff' : '#ff453a';
            box.add_child(new St.Icon({icon_name: icon, icon_size: 16, y_align: Clutter.ActorAlign.CENTER, style: `color: ${color}; margin-left: 6px;`}));
            box.add_child(new St.Label({style_class: 'dynamic-island-value', text: `${percent} %`, y_align: Clutter.ActorAlign.CENTER,
                style: `color: ${color};`, accessible_name: `${name}: ${percent} %`}));
        }
    }

    // ---------- Музыка

    _syncMedia() {
        const {media, ui} = this;
        if (media.active) {
            ui.title.text = ui.peekTitle.text = media.title;
            ui.artist.text = ui.peekArtist.text = media.artist;
            ui.artist.visible = ui.peekArtist.visible = !!media.artist;
            this._setTrack(media.title || media.artist || '');
            this._setCover(media.player.trackCoverUrl);
            this._setPlaying(media.playing);
            ui.previous.reactive = ui.previous.can_focus = media.player.canGoPrevious;
            ui.next.reactive = ui.next.can_focus = media.player.canGoNext;
            ui.slider.reactive = media.canSeek;
            for (const wave of [ui.waveSmall, ui.wavePeek, ui.waveBig])
                wave.setColors(...media.tint);
        }
        if (media.playing || !media.active) {
            this.cancel('paused');
            this._pausedLong = false;
        } else if (!this._pausedLong && !this._timers.has('paused')) {
            this.later('paused', PAUSED_TIMEOUT * 1000, () => {
                this._pausedLong = true;
                this._sync();
            });
        }
        const track = media.active ? `${media.title}\n${media.artist}` : undefined;
        const changed = track !== this._track;
        this._track = track;
        // Новый трек представляется названием и сворачивается обратно.
        if (changed && track && media.playing && this._mode !== 'hidden' && this._settings.get_boolean('track-peek'))
            this._showToast('peek', 1, 2600);
        else if (!track)
            this.endToast('peek');
        this._sync();
    }

    // Свёрнутый остров вытягивается ровно под название песни.
    _setTrack(text) {
        const {ui} = this;
        const width = Math.max(TRACK.min, TRACK.around + ui.track.setText(text, TRACK.max, this._animate && this._mode === 'music'));
        this._size.music[0] = this._layers.music.width = width;
        ui.waveSmall.x = width - 36;
        this._growing = false;
    }

    // Обложка переворачивается, как монета.
    _setCover(url) {
        if (url === this._coverUrl)
            return;
        const first = this._coverUrl === undefined || !this._cover.visible || !this._animate;
        this._coverUrl = url;
        const swap = () => {
            this._cover.gicon = this.media?.cover ?? null;
        };
        if (first) {
            swap();
            return;
        }
        this._cover.ease({rotation_angle_y: 90, duration: 150, mode: Clutter.AnimationMode.EASE_IN_QUAD, onComplete: () => {
            swap();
            this._cover.rotation_angle_y = -90;
            this._cover.ease({rotation_angle_y: 0, duration: 380, mode: Clutter.AnimationMode.EASE_OUT_BACK});
        }});
    }

    // Значок сжимается, меняется и пружинит обратно.
    _setPlaying(playing) {
        if (playing === this._playing)
            return;
        this._playing = playing;
        const {playPause} = this.ui;
        const icon = playPause.child;
        const swap = () => {
            icon.icon_name = this._playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        };
        playPause.accessible_name = playing ? 'Пауза' : 'Воспроизвести';
        if (this._mode !== 'player' || !this._animate) {
            swap();
            return;
        }
        icon.ease({scale_x: 0.4, scale_y: 0.4, opacity: 0, duration: 90, mode: Clutter.AnimationMode.EASE_IN_QUAD, onComplete: () => {
            swap();
            icon.ease({scale_x: 1, scale_y: 1, opacity: 255, duration: 280, mode: Clutter.AnimationMode.EASE_OUT_BACK});
        }});
    }

    _syncWave() {
        if (!this.system)
            return;
        const {ui} = this;
        const wave = {music: ui.waveSmall, peek: ui.wavePeek, player: ui.waveBig}[this._mode];
        const run = this.media.playing && this._root.visible && !!wave;
        if (run) {
            this.cancel('spectrum');
            this._spectrum.start();
        } else if (this._spectrum.running && !this._timers.has('spectrum')) {
            // Не дёргаем помощника на каждое короткое сообщение.
            this.later('spectrum', 2500, () => this._spectrum.stop());
        }
        this._wave = wave ?? this._wave;
        this._waveRun = run;
        if (!run && !this._timers.has('wave') || this._timers.has('wave'))
            return;
        const start = GLib.get_monotonic_time();
        this.later('wave', 16, () => {
            this._wave.levels = this._waveRun ? this._spectrum.at((GLib.get_monotonic_time() - start) / 1e6) : [0, 0, 0, 0, 0, 0];
            const moving = this._wave.tick();
            return this._waveRun || moving ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
    }

    seek() {
        this.media.seek(this.ui.slider.value * this.media.length);
    }

    showPosition(position) {
        const length = this.media.length;
        this.ui.elapsed.text = formatTime(position);
        this.ui.remaining.text = length ? `-${formatTime(length - position)}` : '';
    }

    _startPosition() {
        this._updatePosition();
        this.later('position', 1000, () => {
            this._updatePosition();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _updatePosition() {
        let position;
        try {
            position = await this.media.position();
        } catch {
            return;
        }
        // Пока ждали ответа, расширение могли выключить, а ползунок схватить.
        if (!this.media || this.ui.dragging)
            return;
        const length = this.media.length;
        this.showPosition(position);
        this.ui.settingSlider = true;
        this.ui.slider.value = length ? Math.min(1, position / length) : 0;
        this.ui.settingSlider = false;
    }
}
