// Меню приложений: стеклянная панель над доком. Сверху поиск, под ним вкладки из папок GNOME,
// ниже страницы со значками. Порядок и папки берутся из обычного меню GNOME.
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
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Search from 'resource:///org/gnome/shell/ui/search.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Glass} from './glass.js';
import {Springs} from './spring.js';
import {askToRemove} from './uninstall.js';
import {Windows, openWindows} from './windows.js';

const MODE = Clutter.AnimationMode;
const WIDTH = 1100, HEIGHT = 612;
const SIDE = 24, RADIUS = 30, ABOVE_DOCK = 14;
// Когда над меню стоят окна: высота меню и отступ сверху под остров.
const SHORT = 500, UNDER_ISLAND = 52;
const TOP = {entry: 20, chips: 84, line: 128, pages: 136, dots: 28};
const ENTRY = 52, CHIP = 32, MORE = 36;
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

export class Menu {
    constructor(settings, openPreferences, removeSelf) {
        this._removeSelf = removeSelf;
        this._settings = settings;
        this._idles = new Set();
        this._openPreferences = openPreferences;
        this._open = false;
        this._category = ALL;
        this._page = 0;
        this._dirty = true;
        this._build();
        this._catalog = new Catalog(() => {
            this._dirty = true;
            if (this._open)
                this._later(() => this._refresh());
        });
        this._takeOver();
        this._offerRemoval();
        // Первый показ не должен ждать загрузки значков.
        this._warm = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 3, () => {
            this._warm = 0;
            this._short = this._settings.get_boolean('menu-windows') && openWindows().length > 0;
            if (this._dirty)
                this._refresh();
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
        this._giveBack();
        this._injections.clear();
        this.close(false);
        this._catalog.destroy();
        this._stopSnapping();
        this._springs.destroy();
        this._moreMenu.destroy();
        this._windows.clear();
        this._root.destroy();
        this._root = null;
    }

    // ---------- Super, кнопка с точками и Super+A

    _takeOver() {
        const {overview} = Main;
        const controls = overview._overview.controls;
        const proto = Object.getPrototypeOf(overview);
        overview.toggle = () => {
            if (this._open) {
                this.close();
                return;
            }
            // GNOME запоминает время нажатия Super прямо перед вызовом. Углы экрана и жесты сюда не попадают.
            const fromSuper = GLib.get_monotonic_time() / 1000 - controls._lastOverlayKeyTime < 30;
            if (fromSuper && !overview.visible)
                this.open();
            else
                proto.toggle.call(overview);
        };
        // Значки GNOME после запуска программы закрывают обзор, для нас это сигнал закрыть меню.
        overview.hide = () => {
            this.close();
            proto.hide.call(overview);
        };
        overview.show = state => {
            if (state !== OverviewControls.ControlsState.APP_GRID || overview.visible) {
                this.close();
                proto.show.call(overview, state);
                return;
            }
            this.toggle();
            // Кнопка с точками считает себя нажатой, пока открыт обзор, а он не открывался.
            this._later(() => {
                overview.dash.showAppsButton.checked = false;
            });
        };
        const keys = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        const modes = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
        Main.wm.removeKeybinding('toggle-application-view');
        Main.wm.addKeybinding('toggle-application-view', keys, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, modes,
            (...args) => overview.visible ? controls._toggleAppsPage(...args) : this.toggle());
        Main.wm.addKeybinding('show-windows', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, modes, () => {
            this.close();
            proto.toggle.call(overview);
        });
        overview.connectObject('showing', () => this.close(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(false), this);
        global.window_manager.connectObject('switch-workspace', () => this.close(), this);
    }

    // Пункт «Удалить приложение» у значков в нашем меню и в обзоре GNOME. На панели его нет: там легко промахнуться.
    _offerRemoval() {
        this._injections = new InjectionManager();
        const own = actor => !!actor && [this._root, Main.layoutManager.overviewGroup].some(place => place?.contains(actor));
        const start = app => {
            this.close();
            Object.getPrototypeOf(Main.overview).hide.call(Main.overview);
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

    _giveBack() {
        const {overview} = Main;
        delete overview.toggle;
        delete overview.show;
        delete overview.hide;
        const controls = overview._overview.controls;
        Main.wm.removeKeybinding('show-windows');
        Main.wm.removeKeybinding('toggle-application-view');
        Main.wm.addKeybinding('toggle-application-view', new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'}),
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            controls._toggleAppsPage.bind(controls));
        overview.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.window_manager.disconnectObject(this);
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
        this._root = new St.Widget({name: 'glassMenu', reactive: true, visible: false, layout_manager: new Clutter.FixedLayout()});
        Main.uiGroup.add_child(this._root);
        this._root.connect('button-press-event', (_a, event) => {
            const [x, y] = event.get_coords();
            const [px, py] = this._panel.get_transformed_position();
            if ((x >= px && y >= py && x < px + this._w && y < py + this._h) || this._windows.covers(x, y))
                return Clutter.EVENT_PROPAGATE;
            this.close();
            return Clutter.EVENT_STOP;
        });
        this._root.connect('key-press-event', (_a, event) => this._onKey(event));

        this._glassy = !St.Settings.get().high_contrast;
        this._glass = new Glass();
        this._glass.busy = true;
        this._glass.lively = true;
        this._glass.clarity = this._settings.get_int('clarity') / 100;
        this._glass.connect('failed', () => this._solid());
        this._root.add_child(this._glass);

        this._panel = new St.Widget({style_class: 'glass-menu', layout_manager: new Clutter.FixedLayout(), reactive: true,
            accessible_name: 'Приложения', accessible_role: 'dialog'});
        this._panel.set_pivot_point(0.5, 1);
        this._root.add_child(this._panel);
        if (!this._glassy)
            this._solid();

        this._entry = new St.Entry({style_class: 'glass-menu-entry', hint_text: 'Приложения', can_focus: true, track_hover: true,
            primary_icon: new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'glass-menu-find'})});
        this._entry.clutter_text.connect('text-changed', () => this._onText());
        this._entry.clutter_text.connect('key-press-event', (_a, event) => this._onEntryKey(event));
        // Enter приходит сигналом activate, до key-press-event он не доходит.
        this._entry.clutter_text.connect('activate', () => {
            if (this._searching)
                this._results.activateDefault();
        });
        this._panel.add_child(this._entry);
        this._more = new St.Button({style_class: 'glass-menu-more', can_focus: true, track_hover: true, accessible_name: 'Ещё',
            child: new St.Icon({icon_name: 'view-more-horizontal-symbolic', icon_size: 16})});
        springy(this._more, 0.88);
        this._more.connect('clicked', () => this._moreMenu.toggle());
        this._panel.add_child(this._more);
        this._moreMenu = new PopupMenu.PopupMenu(this._more, 0.9, St.Side.TOP);
        this._moreMenu.actor.hide();
        Main.uiGroup.add_child(this._moreMenu.actor);
        this._moreManager = new PopupMenu.PopupMenuManager(this._more);
        this._moreManager.addMenu(this._moreMenu);
        this._moreMenu.addAction('Обзор окон', () => this._later(() => {
            this.close();
            Object.getPrototypeOf(Main.overview).show.call(Main.overview);
        }));
        this._moreMenu.addAction('Настройки меню', () => this._later(() => {
            this.close();
            this._openPreferences();
        }));

        this._chips = new St.Viewport({layout_manager: new Clutter.FixedLayout()});
        this._pill = new St.Widget({style_class: 'glass-menu-pill'});
        this._chips.add_child(this._pill);
        this._chipsView = new St.ScrollView({hscrollbar_policy: St.PolicyType.EXTERNAL, vscrollbar_policy: St.PolicyType.NEVER, child: this._chips});
        this._panel.add_child(this._chipsView);
        this._line = new St.Widget({style_class: 'glass-menu-line'});
        this._panel.add_child(this._line);

        this._view = new St.Widget({layout_manager: new Clutter.FixedLayout(), clip_to_allocation: true, reactive: true});
        this._view.connect('scroll-event', (_a, event) => this._onScroll(event));
        this._panel.add_child(this._view);
        this._dots = new St.BoxLayout({style_class: 'glass-menu-dots'});
        this._panel.add_child(this._dots);

        this._results = new Search.SearchResultsView();
        this._results.visible = false;
        this._results._content.connect('notify::allocation', () => {
            if (this._searching && !this._snapping)
                this._snapSoon();
        });
        this._panel.add_child(this._results);
        global.focus_manager.add_group(this._panel);

        this._windows = new Windows(this._root, () => this.close());
        global.focus_manager.add_group(this._root);

        this._springs = new Springs(this._root, () => this._paint());
        this._springs.add('p', 0, {stiffness: 360, damping: 31, epsilon: 0.002});
    }

    _solid() {
        this._glassy = false;
        this._glass.hide();
        this._panel.add_style_class_name('solid');
    }

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        this._root.set_position(monitor.x, monitor.y);
        this._root.set_size(monitor.width, monitor.height);
        const scale = global.display.get_monitor_scale(monitor.index);
        this._scale = scale;
        const w = this._px(Math.min(WIDTH, area.width - 2 * SIDE)), h = this._px(Math.min(this._short ? SHORT : HEIGHT, area.height - 2 * ABOVE_DOCK));
        this._x = this._px(area.x - monitor.x + (area.width - w) / 2);
        this._y = this._px(area.y - monitor.y + area.height - h - ABOVE_DOCK);
        const key = [w, h, scale, monitor.x, monitor.y, monitor.width, monitor.height].join();
        if (key === this._key)
            return;
        this._key = key;
        this._w = w;
        this._h = h;
        this._dirty = true;
        this._glass.limit = [w + 40, h + 40];
        this._glass.setMonitor(monitor, scale);
        this._panel.set_size(w, h);
        const px = v => this._px(v);
        this._entry.set_position(px(SIDE), px(TOP.entry));
        this._entry.set_size(w - 2 * px(SIDE), px(ENTRY));
        this._more.set_position(px(w - SIDE - MORE - 8), px(TOP.entry + (ENTRY - MORE) / 2));
        this._more.set_size(px(MORE), px(MORE));
        this._chipsView.set_position(px(SIDE), px(TOP.chips));
        this._chipsView.set_size(w - 2 * px(SIDE), px(CHIP));
        this._line.set_position(px(SIDE), px(TOP.line));
        this._line.set_size(w - 2 * px(SIDE), 1 / scale);
        const height = h - TOP.pages - TOP.dots;
        this._view.set_position(0, px(TOP.pages));
        this._view.set_size(w, height);
        this._results.set_position(px(SIDE), px(TOP.line));
        this._results.set_size(w - 2 * SIDE, h - TOP.line - 12);
        this._columns = Math.max(1, Math.floor((w - 2 * SIDE) / CELL.width));
        this._rows = Math.max(1, Math.floor(height / CELL.height));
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
            for (const actor of [this._entry, this._more, this._chips, this._strip, this._results])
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
        tile.connect('clicked', () => this.close());
        tile.connect('menu-state-changed', (_a, shown) => {
            if (shown && !tile.watched) {
                tile.watched = true;
                tile._menu.connect('activate', () => {
                    this._closeAfterMenu = true;
                });
            } else if (!shown && this._closeAfterMenu) {
                this._closeAfterMenu = false;
                this._later(() => this.close());
            }
        });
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

    _onText() {
        const terms = this._entry.text.trim().split(/\s+/).filter(Boolean);
        const searching = terms.length > 0;
        this._results.setTerms(terms);
        this._results.highlightDefault(searching);
        if (searching === this._searching)
            return;
        this._searching = searching;
        for (const actor of [this._chipsView, this._line, this._view])
            actor.visible = !searching;
        this._dots.visible = !searching && this._pages > 1;
        this._results.visible = searching;
        this._snapSoon();
    }

    _onEntryKey(event) {
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Up && !this._searching && this._windows.count) {
            this._windows.buttons[0].grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Down || key === Clutter.KEY_Tab) {
            if (this._searching)
                this._results.navigateFocus(key === Clutter.KEY_Tab ? St.DirectionType.TAB_FORWARD : St.DirectionType.DOWN);
            else
                this._cells.find(cell => cell.page === this._page)?.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onKey(event) {
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Escape) {
            if (this._entry.text)
                this._entry.text = '';
            else if (this._category !== ALL)
                this._choose(ALL);
            else
                this.close();
            this._entry.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Down && this._windows.buttons.includes(global.stage.get_key_focus())) {
            this._entry.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Page_Down || key === Clutter.KEY_Page_Up) {
            this._goTo(this._page + (key === Clutter.KEY_Page_Down ? 1 : -1));
            return Clutter.EVENT_STOP;
        }
        // Начал печатать на значках — это поиск.
        const letter = event.get_key_unicode();
        const held = event.get_state() & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SUPER_MASK);
        const {clutter_text: text} = this._entry;
        if (!held && letter && letter.trim() && letter >= ' ' && global.stage.get_key_focus() !== text) {
            this._entry.grab_key_focus();
            text.insert_text(letter, -1);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // ---------- Показ

    toggle() {
        if (this._open)
            this.close();
        else
            this.open();
    }

    open() {
        if (this._open || Main.sessionMode.isLocked)
            return;
        this._windows.clear();
        this._short = this._settings.get_boolean('menu-windows') && openWindows().length > 0;
        this._place();
        if (this._dirty)
            this._refresh();
        this._root.show();
        this._grab = Main.pushModal(this._root, {actionMode: Shell.ActionMode.OVERVIEW});
        if (this._grab.is_revoked()) {
            Main.popModal(this._grab);
            this._grab = null;
            this._root.hide();
            return;
        }
        this._open = true;
        if (this._short)
            this._showWindows();
        // Без этого первый кадр застал бы меню на старом месте.
        this._paint();
        this._root.reactive = true;
        this._glass.visible = this._glassy;
        this._entry.grab_key_focus();
        this._snapSoon();
        this._springs.to({p: 1}, St.Settings.get().enable_animations, {p: {stiffness: 360, damping: 31}});
    }

    // Полоса между островом и меню.
    _showWindows() {
        const monitor = Main.layoutManager.primaryMonitor;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const x = area.x - monitor.x + SIDE, y = Math.max(area.y - monitor.y, UNDER_ISLAND);
        this._windows.show(monitor, {x, y, width: area.width - 2 * SIDE, height: this._y - y - 10}, value => this._px(value));
        this._windows.paint(this._springs.get('p'));
    }

    close(animate = true) {
        if (!this._open)
            return;
        this._open = false;
        this._root.reactive = false;
        this._stopSnapping();
        this._moreMenu.close(false);
        Main.popModal(this._grab);
        this._grab = null;
        this._springs.to({p: 0}, animate && St.Settings.get().enable_animations, {p: {stiffness: 620, damping: 50}});
    }

    _paint() {
        const p = this._springs.get('p');
        if (!this._open && p < 0.01) {
            this._root.hide();
            this._windows.clear();
            // Следующий раз меню открывается с начала.
            this._entry.text = '';
            if (this._category !== ALL) {
                this._category = ALL;
                this._fill(0);
            } else if (this._data) {
                this._goTo(0, false);
            }
            return;
        }
        this._windows.paint(p);
        const scale = 0.9 + 0.1 * p, alpha = Math.max(0, Math.min(1, p * 1.5));
        const y = p === 1 ? this._y : this._y + (1 - p) * 26;
        this._panel.set_position(this._x, y);
        this._panel.set_scale(scale, scale);
        this._panel.opacity = Math.round(alpha * 255);
        this._glass.fade = alpha;
        this._glass.setShape({x: this._x + this._w * (1 - scale) / 2, y: y + this._h * (1 - scale), width: this._w * scale, height: this._h * scale},
            RADIUS * scale, null);
    }
}
