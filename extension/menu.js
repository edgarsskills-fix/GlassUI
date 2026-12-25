// Меню приложений внутри обзора GNOME: на месте обычной сетки стоит стеклянная панель с вкладками из папок
// и страницами значков. Окна, рабочие столы, поиск, жесты и клавиши остаются родными.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as AppMenu from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as OverviewControls from 'resource:///org/gnome/shell/ui/overviewControls.js';
import * as ParentalControlsManager from 'resource:///org/gnome/shell/misc/parentalControlsManager.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Backdrop} from './backdrop.js';
import {Glass} from './glass.js';
import {askToRemove} from './uninstall.js';

const MODE = Clutter.AnimationMode;
const WIDTH = 1100;
const SIDE = 24, RADIUS = 30, ABOVE_DOCK = 14;
const TOP = {chips: 18, line: 62, pages: 70, dots: 28};
const CHIP = 32;
const CELL = {width: 104, height: 112, icon: 64};
const TILE = {width: 96, height: 104};
const ALL = '';

// Папки и порядок значков из настроек обычного меню.
class Catalog {
    constructor(changed) {
        this._system = Shell.AppSystem.get_default();
        this._favorites = AppFavorites.getAppFavorites();
        this._parental = ParentalControlsManager.getDefault();
        this._folders = new Gio.Settings({schema_id: 'org.gnome.desktop.app-folders'});
        this._system.connectObject('installed-changed', changed, this);
        this._favorites.connectObject('changed', changed, this);
        this._folders.connectObject('changed::folder-children', changed, this);
        this._parental.connectObject('app-filter-changed', changed, this);
        global.settings.connectObject('changed::app-picker-layout', changed, this);
        this._changed = changed;
        this._watched = [];
    }

    destroy() {
        for (const source of [this._system, this._favorites, this._folders, this._parental, global.settings, ...this._watched])
            source.disconnectObject(this);
        this._watched = [];
    }

    load() {
        for (const folder of this._watched)
            folder.disconnectObject(this);
        this._watched = [];
        const installed = this._system.get_installed().filter(info => {
            try {
                return !this._favorites.isFavorite(info.get_id()) && this._parental.shouldShowApp(info);
            } catch {
                return false;
            }
        });
        const loose = new Map(installed.map(info => [info.get_id(), info]));
        const folders = new Map();
        for (const id of this._folders.get_strv('folder-children')) {
            const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.app-folders.folder', path: `${this._folders.path}folders/${id}/`});
            settings.connectObject('changed', this._changed, this);
            this._watched.push(settings);
            const excluded = settings.get_strv('excluded-apps'), categories = settings.get_strv('categories');
            const ids = new Set(settings.get_strv('apps'));
            for (const info of categories.length ? installed : []) {
                if ((info.get_categories() ?? '').split(';').some(c => c && categories.includes(c)))
                    ids.add(info.get_id());
            }
            const apps = [...ids].filter(app => !excluded.includes(app) && !this._favorites.isFavorite(app))
                .map(app => this._system.lookup_app(app)).filter(app => app && this._parental.shouldShowApp(app.get_app_info()));
            if (!apps.length)
                continue;
            const raw = settings.get_string('name');
            const name = settings.get_boolean('translate') ? Shell.util_get_translated_folder_name(raw) ?? raw : raw;
            folders.set(id, {id, name, apps});
        }
        for (const {apps} of folders.values())
            apps.forEach(app => loose.delete(app.get_id()));

        const place = new Map();
        global.settings.get_value('app-picker-layout').recursiveUnpack().forEach((page, n) => {
            for (const [id, {position}] of Object.entries(page))
                place.set(id, n * 1000 + position);
        });
        const items = [...folders.values(), ...[...loose.keys()].map(id => this._system.lookup_app(id)).filter(Boolean)
            .map(app => ({id: app.get_id(), name: app.get_name(), app}))];
        items.sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity) || a.name.localeCompare(b.name));
        return {items, folders: items.filter(item => item.apps)};
    }
}

// Кнопка поддаётся под пальцем и мягко отпружинивает.
function springy(button, depth) {
    button.set_pivot_point(0.5, 0.5);
    button.connect('notify::pressed', () => {
        if (!St.Settings.get().enable_animations)
            return;
        const scale = button.pressed ? depth : 1;
        button.ease({scale_x: scale, scale_y: scale, duration: button.pressed ? 110 : 420,
            mode: button.pressed ? MODE.EASE_OUT_QUAD : MODE.EASE_OUT_BACK});
    });
}

function ensureVisible(view, x, width) {
    const {hadjustment: adjustment} = view;
    const {value, page_size: page} = adjustment;
    if (x < value)
        adjustment.ease(x, {duration: 300, mode: MODE.EASE_OUT_QUAD});
    else if (page && x + width > value + page)
        adjustment.ease(x + width - page, {duration: 300, mode: MODE.EASE_OUT_QUAD});
}

const {WINDOW_PICKER, APP_GRID} = OverviewControls.ControlsState;

export class Menu {
    constructor(settings, removeSelf) {
        this._removeSelf = removeSelf;
        this._settings = settings;
        this._idles = new Set();
        this._category = ALL;
        this._page = 0;
        this._dirty = true;
        this._controls = Main.overview._overview.controls;
        this._build();
        this._catalog = new Catalog(() => {
            this._dirty = true;
            if (this._host.visible)
                this._later(() => this._refresh());
        });
        this._takeOver();
        if (this._glassy)
            this._backdrop = new Backdrop();
        // Расширение могли включить прямо в открытом обзоре.
        if (Main.overview.visible)
            this._prepare();
        this._offerRemoval();
        // Первый показ не должен ждать загрузки значков.
        this._warm = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 3, () => {
            this._warm = 0;
            this._prepare();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        for (const id of [this._warm, ...this._idles]) {
            if (id)
                GLib.source_remove(id);
        }
        this._warm = 0;
        this._idles.clear();
        this._injections.clear();
        this._catalog.destroy();
        this._stopSnapping();
        this._backdrop?.destroy();
        this._backdrop = null;
        this._giveBack();
        this._host.destroy();
        this._host = null;
    }

    // Меню на экране или выезжает.
    get _open() {
        return !!this._host?.mapped;
    }

    // ---------- Место в обзоре

    // Обзор сам двигает, показывает и прячет свою сетку приложений. Подставляем вместо неё панель.
    _takeOver() {
        const controls = this._controls;
        this._stock = controls._appDisplay;
        this._stock.hide();
        controls.insert_child_above(this._host, this._stock);
        controls._appDisplay = controls.layout_manager._appDisplay = this._host;
        controls._updateAppDisplayVisibility();
        controls._stateAdjustment.connectObject('notify::value', () => this._paint(), this);
        Main.overview.connectObject('showing', () => {
            this._prepare();
            this._mendEscape();
        }, 'hidden', () => this._rewind(), this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._dirty = true;
        }, this);
        Main.wm.addKeybinding('show-windows', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => Main.overview.toggle());
    }

    // Dash to Panel после кнопки с точками подменяет обработку клавиш, а его замена не знает GNOME 51 и падает
    // на каждом нажатии. Делаем то же, что он хотел: Esc сразу возвращает на рабочий стол.
    _mendEscape() {
        const search = this._controls._searchController;
        if (!Object.hasOwn(search, '_onStageKeyPress'))
            return;
        search._onStageKeyPress = function () {
            const [, symbol] = this._stageKeyController.get_key();
            if (Main.modalCount <= 1 && symbol === Clutter.KEY_Escape && !this._searchActive) {
                Main.overview.hide();
                return Clutter.EVENT_STOP;
            }
            return Object.getPrototypeOf(this)._onStageKeyPress.call(this);
        };
    }

    _giveBack() {
        const controls = this._controls;
        Main.wm.removeKeybinding('show-windows');
        controls._stateAdjustment.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        controls._appDisplay = controls.layout_manager._appDisplay = this._stock;
        this._stock.opacity = 255;
        controls._updateAppDisplayVisibility();
        controls.queue_relayout();
    }

    // Пункт «Удалить приложение» у значков в нашем меню и в обзоре GNOME. На панели его нет: там легко промахнуться.
    _offerRemoval() {
        this._injections = new InjectionManager();
        const own = actor => !!actor && Main.layoutManager.overviewGroup.contains(actor);
        const start = app => {
            Main.overview.hide();
            this._later(() => askToRemove(app, this._removeSelf).catch(logError));
        };
        this._injections.overrideMethod(AppMenu.AppMenu.prototype, 'open', original => function (...args) {
            if (!this._glassRemove && own(this.sourceActor) && this._app?.app_info) {
                this._glassRemove = this.addAction('Удалить приложение', () => start(this._app));
                this._glassRemove.add_style_class_name('glass-danger');
            }
            original.apply(this, args);
        });
    }

    _later(action) {
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._idles.delete(id);
            action();
            return GLib.SOURCE_REMOVE;
        });
        this._idles.add(id);
    }

    // ---------- Сборка

    _build() {
        this._host = new St.Widget({name: 'glassMenu', layout_manager: new Clutter.FixedLayout(), visible: false, reactive: true, can_focus: true,
            accessible_name: 'Приложения'});
        this._host.connect('key-press-event', (_a, event) => this._onKey(event));
        this._host.connect('scroll-event', (_a, event) => this._onScroll(event));
        this._host.connect('notify::opacity', () => this._paint());
        this._host.connect('notify::allocation', () => this._onAllocated());
        // Поиск GNOME Shell по D-Bus просит обзор показать значок программы.
        this._host.selectApp = id => this._select(id);

        this._glassy = !St.Settings.get().high_contrast;
        this._glass = new Glass();
        this._glass.busy = true;
        this._glass.lively = true;
        this._glass.clarity = this._settings.get_int('clarity') / 100;
        this._glass.connect('failed', () => this._solid());
        this._host.add_child(this._glass);

        this._panel = new St.Widget({style_class: 'glass-menu', layout_manager: new Clutter.FixedLayout(), reactive: true});
        this._host.add_child(this._panel);
        if (!this._glassy)
            this._solid();

        this._chips = new St.Viewport({layout_manager: new Clutter.FixedLayout()});
        this._pill = new St.Widget({style_class: 'glass-menu-pill'});
        this._chips.add_child(this._pill);
        this._chipsView = new St.ScrollView({hscrollbar_policy: St.PolicyType.EXTERNAL, vscrollbar_policy: St.PolicyType.NEVER, child: this._chips});
        this._panel.add_child(this._chipsView);
        this._line = new St.Widget({style_class: 'glass-menu-line'});
        this._panel.add_child(this._line);

        this._view = new St.Widget({layout_manager: new Clutter.FixedLayout(), clip_to_allocation: true});
        this._panel.add_child(this._view);
        this._dots = new St.BoxLayout({style_class: 'glass-menu-dots'});
        this._panel.add_child(this._dots);
    }

    _solid() {
        this._glassy = false;
        this._glass.hide();
        this._panel.add_style_class_name('solid');
    }

    // Место под панель такое же, какое обзор отводит своей сетке.
    _room() {
        const controls = this._controls, monitor = Main.layoutManager.primaryMonitor;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const top = area.y - monitor.y, height = monitor.height - top;
        const gap = Math.round(height * 0.02);
        const [search] = controls._searchEntryBin.get_preferred_height(monitor.width);
        const y = top + search + gap + Math.round(height * OverviewControls.SMALL_WORKSPACE_RATIO) + gap;
        const [, dash] = controls.dash.visible ? controls.dash.get_preferred_height(monitor.width) : [0, 0];
        const bottom = Math.min(area.y - monitor.y + area.height, monitor.height - Math.min(dash, height * 0.16)) - ABOVE_DOCK;
        return {monitor, height: bottom - y};
    }

    _place() {
        const {monitor, height} = this._room();
        const scale = global.display.get_monitor_scale(monitor.index);
        this._scale = scale;
        const w = this._px(Math.min(WIDTH, monitor.width - 2 * SIDE)), h = this._px(Math.max(TOP.pages + CELL.height + TOP.dots, height));
        const key = [w, h, scale, monitor.x, monitor.y, monitor.width, monitor.height].join();
        if (key === this._key)
            return;
        this._key = key;
        this._w = w;
        this._room_h = h;
        this._dirty = true;
        this._x = this._px((monitor.width - w) / 2);
        this._y = 0;
        this._glass.limit = [w + 40, h + 40];
        this._glass.setMonitor(monitor, scale);
        const px = v => this._px(v);
        this._chipsView.set_position(px(SIDE), px(TOP.chips));
        this._chipsView.set_size(w - 2 * px(SIDE), px(CHIP));
        this._line.set_position(px(SIDE), px(TOP.line));
        this._line.set_size(w - 2 * px(SIDE), 1 / scale);
        this._view.set_position(0, px(TOP.pages));
        this._columns = Math.max(1, Math.floor((w - 2 * SIDE) / CELL.width));
        this._most = Math.max(1, Math.floor((h - TOP.pages - TOP.dots) / CELL.height));
    }

    // Высота по самой большой вкладке, чтобы под значками не было пустоты и панель не прыгала между вкладками.
    _fit() {
        const longest = Math.max(this._data.items.length, ...this._data.folders.map(folder => folder.apps.length));
        this._rows = Math.max(2, Math.min(this._most, Math.ceil(longest / this._columns)));
        this._h = Math.min(this._room_h, this._px(TOP.pages + this._rows * CELL.height + TOP.dots));
        this._view.set_size(this._w, this._h - TOP.pages - TOP.dots);
        this._settle();
    }

    _settle() {
        this._panel.set_position(this._x, this._y);
        this._panel.set_size(this._w, this._h);
        this._glass.setShape({x: this._x, y: this._y, width: this._w, height: this._h}, RADIUS, null);
    }

    // Обзор ставит панель на целую координату, а при 125 % она попадает между точками экрана.
    _align() {
        const {y1} = this._host.allocation, y = this._px(y1) - y1;
        if (this._controls._stateAdjustment.value !== APP_GRID || Math.abs(y - this._y) < 0.01)
            return;
        this._y = y;
        this._settle();
    }

    _prepare() {
        this._place();
        if (this._dirty)
            this._refresh();
    }

    _onAllocated() {
        if (this._open && !this._arrived)
            this._paint();
    }

    // Ровно на точку экрана. При масштабе 125 % целые координаты попадают между точками,
    // и тогда буквы теряют строки, а края кнопок выходят рваными.
    _px(value) {
        return Math.round(value * this._scale) / this._scale;
    }

    // Подписи и значки внутри чужих раскладок сдвигаем на доли точки к сетке экрана.
    _snap(actor) {
        for (const child of actor.get_children()) {
            if (!child.visible)
                continue;
            if (child instanceof Clutter.Text || child instanceof St.Icon || child instanceof St.Label || child.crisp) {
                child.translation_x = child.translation_y = 0;
                const {x, y} = child.apply_relative_transform_to_point(this._panel, new Graphene.Point3D());
                // У плитки, которая ещё не разложена, координат нет.
                if (Number.isFinite(x) && Number.isFinite(y))
                    child.set({translation_x: this._px(x) - x, translation_y: this._px(y) - y});
            }
            this._snap(child);
        }
    }

    // Размеры известны только после раскладки, поэтому ждём пару кадров.
    _snapSoon() {
        this._frames = 2;
        if (this._snapping || !this._open)
            return;
        this._snapping = global.stage.connect('after-update', () => {
            if (this._frames-- > 0) {
                this._panel.queue_redraw();
                return;
            }
            this._stopSnapping();
            this._align();
            for (const actor of [this._chips, this._strip].filter(Boolean))
                this._snap(actor);
        });
        this._panel.queue_redraw();
    }

    _stopSnapping() {
        if (this._snapping)
            global.stage.disconnect(this._snapping);
        this._snapping = 0;
    }

    // ---------- Содержимое

    _refresh() {
        this._place();
        this._dirty = false;
        this._data = this._catalog.load();
        this._fit();
        if (!this._data.folders.some(folder => folder.id === this._category))
            this._category = ALL;
        for (const chip of this._chipList ?? [])
            chip.destroy();
        let x = 0;
        this._chipList = [{id: ALL, name: 'Все'}, ...this._data.folders].map(({id, name}) => {
            const chip = new St.Button({style_class: 'glass-menu-chip', label: name, can_focus: true, track_hover: true});
            chip.category = id;
            chip.connect('clicked', () => this._choose(id));
            springy(chip, 0.93);
            this._chips.add_child(chip);
            const width = this._px(Math.ceil(chip.get_preferred_width(-1)[1]) + 1);
            chip.set_position(x, 0);
            chip.set_size(width, this._px(CHIP));
            x += width + this._px(8);
            return chip;
        });
        this._fill(0);
    }

    _choose(category) {
        if (category === this._category)
            return;
        const order = [ALL, ...this._data.folders.map(folder => folder.id)];
        const side = Math.sign(order.indexOf(category) - order.indexOf(this._category));
        this._category = category;
        this._fill(side);
    }

    // Светлая плашка переезжает к выбранной вкладке, а не перескакивает.
    _movePill(chip, animate) {
        const {x, width, height} = chip;
        this._pill.remove_all_transitions();
        if (animate)
            this._pill.ease({x, width, height, duration: 420, mode: MODE.EASE_OUT_EXPO});
        else
            this._pill.set({x, width, height});
        ensureVisible(this._chipsView, x, width);
    }

    // side: с какой стороны приезжает новая вкладка, 0 — без движения.
    _fill(side) {
        const animate = side !== 0 && this._open && St.Settings.get().enable_animations;
        const old = this._strip;
        // Старые значки сейчас исчезнут, а клавиатура должна остаться в меню.
        const focus = global.stage.get_key_focus();
        if (old && focus && old.contains(focus))
            this._host.grab_key_focus();
        const items = this._category === ALL ? this._data.items
            : this._data.folders.find(folder => folder.id === this._category).apps.map(app => ({id: app.get_id(), app}));
        this._strip = new St.Widget({layout_manager: new Clutter.FixedLayout()});
        const perPage = this._columns * this._rows, step = (this._w - 2 * SIDE) / this._columns;
        this._pages = Math.max(1, Math.ceil(items.length / perPage));
        this._cells = items.map((item, n) => {
            const cell = item.apps ? this._folderTile(item) : this._appTile(item.app);
            const page = Math.floor(n / perPage), at = n % perPage;
            cell.page = page;
            cell.set_size(this._px(TILE.width), this._px(TILE.height));
            cell.set_position(page * this._w + this._px(SIDE + (at % this._columns) * step + (step - TILE.width) / 2),
                this._px(Math.floor(at / this._columns) * CELL.height + 4));
            springy(cell, 0.94);
            cell.connect('key-focus-in', () => this._goTo(page));
            this._strip.add_child(cell);
            return cell;
        });
        this._view.add_child(this._strip);
        for (const chip of this._chipList) {
            const chosen = chip.category === this._category;
            chip[chosen ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
            if (chosen)
                this._movePill(chip, animate);
        }
        this._dots.destroy_all_children();
        this._dots.visible = this._pages > 1;
        for (let i = 0; i < this._pages; i++) {
            const dot = new St.Button({style_class: 'glass-menu-dot', y_align: Clutter.ActorAlign.CENTER, accessible_name: `Страница ${i + 1}`,
                child: new St.Widget({style_class: 'glass-menu-dot-mark', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})});
            dot.connect('clicked', () => this._goTo(i));
            this._dots.add_child(dot);
        }
        this._dots.set_position(Math.round((this._w - this._dots.get_preferred_width(-1)[1]) / 2), this._h - TOP.dots);
        this._page = -1;
        this._goTo(0, false);
        this._snapSoon();
        if (!old)
            return;
        if (!animate) {
            old.destroy();
            return;
        }
        old.ease({translation_x: old.translation_x - side * 60, opacity: 0, duration: 130, mode: MODE.EASE_OUT_QUAD, onStopped: () => old.destroy()});
        this._strip.set({opacity: 0, translation_x: side * 90});
        this._strip.ease({opacity: 255, translation_x: 0, delay: 40, duration: 380, mode: MODE.EASE_OUT_EXPO});
    }

    _appTile(app) {
        const tile = new AppDisplay.AppIcon(app, {isDraggable: false, expandTitleOnHover: false});
        tile.icon.setIconSize(CELL.icon);
        return tile;
    }

    // Папка открывается той же вкладкой, что и сверху.
    _folderTile({id, name, apps}) {
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'glass-menu-folder-box',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        const plate = new St.Widget({style_class: 'glass-menu-folder', layout_manager: new Clutter.FixedLayout(),
            width: CELL.icon, height: CELL.icon, x_align: Clutter.ActorAlign.CENTER});
        // Четыре крупных значка, как на маке: мелкие девять превращались в кашу.
        plate.crisp = true;
        apps.slice(0, 4).forEach((app, n) => {
            const icon = app.create_icon_texture(22);
            icon.set_position(8 + (n % 2) * 26, 8 + Math.floor(n / 2) * 26);
            plate.add_child(icon);
        });
        box.add_child(plate);
        box.add_child(new St.Label({text: name, style: 'margin-top: 1.6px;', x_align: Clutter.ActorAlign.CENTER}));
        const tile = new St.Button({style_class: 'glass-menu-tile', child: box, can_focus: true, track_hover: true, accessible_name: name});
        tile.connect('clicked', () => this._choose(id));
        return tile;
    }

    _goTo(page, animate = true) {
        page = Math.max(0, Math.min(this._pages - 1, page));
        if (page === this._page)
            return;
        this._page = page;
        this._dots.get_children().forEach((dot, i) => {
            dot[i === page ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
        });
        const translation_x = -page * this._w;
        this._strip.remove_transition('translation-x');
        if (animate && this._open && St.Settings.get().enable_animations)
            this._strip.ease({translation_x, duration: 420, mode: MODE.EASE_OUT_EXPO});
        else
            this._strip.translation_x = translation_x;
    }

    // ---------- Ввод

    _onScroll(event) {
        let step = 0;
        switch (event.get_scroll_direction()) {
        case Clutter.ScrollDirection.UP:
        case Clutter.ScrollDirection.LEFT:
            step = -1;
            break;
        case Clutter.ScrollDirection.DOWN:
        case Clutter.ScrollDirection.RIGHT:
            step = 1;
            break;
        case Clutter.ScrollDirection.SMOOTH: {
            const [dx, dy] = event.get_scroll_delta();
            const now = event.get_time();
            if (now - (this._scrolledAt ?? 0) > 250)
                this._scrolled = 0;
            this._scrolledAt = now;
            this._scrolled += Math.abs(dx) > Math.abs(dy) ? dx : dy;
            if (Math.abs(this._scrolled) >= 1)
                step = Math.sign(this._scrolled);
            break;
        }
        }
        // Одно движение листает одну страницу, даже если колесо крутанули сильно.
        const time = GLib.get_monotonic_time() / 1000;
        if (step && time - (this._turned ?? 0) > 260) {
            this._turned = time;
            this._scrolled = 0;
            this._goTo(this._page + step);
        }
        return Clutter.EVENT_STOP;
    }

    // Стрелки ходят по значкам и вкладкам, Esc сначала возвращает ко всем приложениям.
    _onKey(event) {
        const key = event.get_key_symbol();
        const focus = global.stage.get_key_focus();
        const at = this._cells?.indexOf(focus) ?? -1, chip = this._chipList?.indexOf(focus) ?? -1;
        const first = () => this._cells.find(cell => cell.page === this._page)?.grab_key_focus();
        switch (key) {
        case Clutter.KEY_Escape:
            if (this._category === ALL)
                return Clutter.EVENT_PROPAGATE;
            this._choose(ALL);
            this._host.grab_key_focus();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Page_Down:
        case Clutter.KEY_Page_Up:
            this._goTo(this._page + (key === Clutter.KEY_Page_Down ? 1 : -1));
            this._host.grab_key_focus();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Left:
        case Clutter.KEY_Right: {
            const step = key === Clutter.KEY_Right ? 1 : -1;
            if (chip >= 0)
                this._chipList[chip + step]?.grab_key_focus();
            else if (at >= 0)
                this._cells[at + step]?.grab_key_focus();
            else
                first();
            return Clutter.EVENT_STOP;
        }
        case Clutter.KEY_Down:
            if (at >= 0)
                (this._cells[at + this._columns] ?? this._cells.at(-1)).grab_key_focus();
            else
                first();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
            if (at >= 0 && at % (this._columns * this._rows) >= this._columns)
                this._cells[at - this._columns].grab_key_focus();
            else if (at >= 0)
                this._chipList.find(item => item.category === this._category)?.grab_key_focus();
            else
                return Clutter.EVENT_PROPAGATE;
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // ---------- Показ

    _select(id) {
        this._prepare();
        const folder = this._data.folders.find(item => item.apps.some(app => app.get_id() === id));
        this._choose(folder?.id ?? ALL);
        this._wanted = id;
        if (this._arrived)
            this._focusWanted();
    }

    // Пока панель едет, обзор забирает фокус себе, поэтому значок выделяем уже на месте.
    _focusWanted() {
        const id = this._wanted;
        this._wanted = null;
        if (id)
            this._later(() => this._cells.find(cell => cell.app?.get_id() === id)?.grab_key_focus());
    }

    // Следующий раз меню открывается с начала.
    _rewind() {
        if (this._dirty || !this._data)
            return;
        if (this._category !== ALL) {
            this._category = ALL;
            this._fill(0);
        } else {
            this._goTo(0, false);
        }
    }

    // Обзор везёт панель снизу, она по дороге проявляется.
    _paint() {
        const {value} = this._controls._stateAdjustment;
        const shown = Math.max(0, Math.min(1, (value - WINDOW_PICKER) / (APP_GRID - WINDOW_PICKER)));
        const alpha = Math.min(1, shown * 1.6);
        this._panel.opacity = Math.round(alpha * 255);
        // Стекло рисует себя мимо обычной прозрачности, поэтому учитываем и ту, что задаёт обзор при поиске.
        this._glass.fade = alpha * this._host.opacity / 255;
        this._glass.visible = this._glassy && this._glass._fade > 0;
        if (value === APP_GRID && this._open) {
            const focus = global.stage.get_key_focus();
            if (!focus || focus === this._controls)
                this._host.grab_key_focus();
            if (this._arrived)
                return;
            this._arrived = true;
            this._snapSoon();
            this._focusWanted();
        } else if (value !== APP_GRID) {
            this._arrived = false;
        }
    }
}
