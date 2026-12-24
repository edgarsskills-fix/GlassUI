import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {CATALOG, COLORS, ICONS, LIMIT, parse} from './catalog.js';

const SHAPES = ['pill', 'notch'];

const button = (icon_name, tooltip_text, action, css = ['flat']) => {
    const actor = new Gtk.Button({icon_name, tooltip_text, valign: Gtk.Align.CENTER, css_classes: css});
    actor.connect('clicked', action);
    return actor;
};

// Значок тёмной темы есть только внутри оболочки, в окне вместо него луна.
const themed = icon => Gio.ThemedIcon.new_from_names(icon === 'dark-mode-symbolic' ? ['weather-clear-night-symbolic'] : [icon]);

// Название, пояснение и значок кнопки по её записи.
function describe(entry) {
    const spec = parse(entry);
    if (spec?.kind !== 'app')
        return spec && {...spec, about: spec.kind === 'command' ? spec.command : 'Готовая кнопка', gicon: themed(spec.icon)};
    const app = Gio.DesktopAppInfo?.new(spec.id) ?? Gio.AppInfo.get_all().find(a => a.get_id() === spec.id);
    return app ? {...spec, name: app.get_display_name(), about: 'Приложение', gicon: app.get_icon()} : {...spec, name: spec.id, about: 'Приложение не найдено', gicon: null};
}

class ButtonsPage {
    constructor(window, settings) {
        this._window = window;
        this._settings = settings;
        this.page = new Adw.PreferencesPage({title: 'Кнопки острова', icon_name: 'view-grid-symbolic', name: 'buttons'});
        this._current = new Adw.PreferencesGroup({title: 'На панели'});
        const custom = new Adw.PreferencesGroup({title: 'Добавить'});
        const row = (title, subtitle, action) => {
            const actor = new Adw.ActionRow({title, subtitle, activatable: true});
            actor.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
            actor.connect('activated', action);
            custom.add(actor);
            return actor;
        };
        this._add = [
            row('Приложение', 'Любое установленное, запускается одним нажатием', () => this._chooseApp()),
            row('Своя команда', 'Команда терминала, скрипт или ссылка', () => this._editCommand()),
        ];
        this._ready = new Adw.PreferencesGroup({title: 'Готовые кнопки', description: 'Wi-Fi, Bluetooth, тема, ночной свет и «Не беспокоить» уже есть в быстрых настройках у часов'});
        for (const group of [this._current, custom, this._ready])
            this.page.add(group);
        this._rows = [];
        const id = settings.connect('changed::buttons', () => this._fill());
        window.connect('close-request', () => {
            settings.disconnect(id);
            return false;
        });
        this._fill();
    }

    get _list() {
        return this._settings.get_strv('buttons');
    }

    set _list(list) {
        this._settings.set_strv('buttons', list);
    }

    _push(entry) {
        if (this._list.length < LIMIT)
            this._list = [...this._list, entry];
    }

    _move(from, to) {
        const list = this._list;
        list.splice(to, 0, ...list.splice(from, 1));
        this._list = list;
    }

    _fill() {
        for (const [group, row] of this._rows)
            group.remove(row);
        this._rows = [];
        const add = (group, row) => {
            group.add(row);
            this._rows.push([group, row]);
        };
        const list = this._list, full = list.length >= LIMIT;
        this._current.description = full ? `Помещается ${LIMIT} кнопок, больше добавить нельзя` : 'Тяни строку за ручку, чтобы поменять порядок';
        for (const row of this._add)
            row.sensitive = !full;
        list.forEach((entry, i) => {
            const info = describe(entry);
            const row = new Adw.ActionRow({title: info?.name ?? 'Испорченная запись', subtitle: info?.about ?? '', use_markup: false});
            row.add_prefix(new Gtk.Image({gicon: info?.gicon ?? null, pixel_size: 24}));
            row.add_prefix(new Gtk.Image({icon_name: 'list-drag-handle-symbolic', css_classes: ['dim-label']}));
            if (info?.kind === 'command')
                row.add_suffix(button('document-edit-symbolic', 'Изменить', () => this._editCommand(i)));
            const up = button('go-up-symbolic', 'Выше', () => this._move(i, i - 1));
            up.sensitive = i > 0;
            const down = button('go-down-symbolic', 'Ниже', () => this._move(i, i + 1));
            down.sensitive = i < list.length - 1;
            row.add_suffix(up);
            row.add_suffix(down);
            row.add_suffix(button('user-trash-symbolic', 'Убрать', () => {
                this._list = this._list.filter((_e, n) => n !== i);
            }));
            const drag = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
            drag.connect('prepare', () => Gdk.ContentProvider.new_for_value(`${i}`));
            drag.connect('drag-begin', source => source.set_icon(new Gtk.WidgetPaintable({widget: row}), 20, 20));
            row.add_controller(drag);
            const drop = Gtk.DropTarget.new(String.$gtype ?? 'gchararray', Gdk.DragAction.MOVE);
            drop.connect('drop', (_t, value) => {
                const from = Number(value);
                if (!Number.isInteger(from) || from === i)
                    return false;
                this._move(from, i);
                return true;
            });
            row.add_controller(drop);
            add(this._current, row);
        });
        const missing = Object.entries(CATALOG).filter(([id]) => !list.includes(id));
        this._ready.visible = missing.length > 0;
        for (const [id, {name, icon}] of missing) {
            const row = new Adw.ActionRow({title: name});
            row.add_prefix(new Gtk.Image({gicon: themed(icon), pixel_size: 20}));
            const plus = button('list-add-symbolic', 'Добавить', () => this._push(id));
            plus.sensitive = !full;
            row.add_suffix(plus);
            add(this._ready, row);
        }
    }

    _dialog(title, child, width) {
        const view = new Adw.ToolbarView({content: child});
        const bar = new Adw.HeaderBar();
        view.add_top_bar(bar);
        const dialog = new Adw.Dialog({title, child: view, content_width: width, content_height: 560});
        dialog.present(this._window);
        return [dialog, bar];
    }

    _chooseApp() {
        const search = new Gtk.SearchEntry({placeholder_text: 'Найти приложение', margin_start: 12, margin_end: 12, margin_bottom: 6});
        const list = new Gtk.ListBox({css_classes: ['boxed-list'], selection_mode: Gtk.SelectionMode.NONE, margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 12});
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        box.append(search);
        box.append(new Gtk.ScrolledWindow({child: list, vexpand: true}));
        const [dialog] = this._dialog('Приложение', box, 420);
        const apps = Gio.AppInfo.get_all().filter(app => app.should_show())
            .sort((a, b) => a.get_display_name().localeCompare(b.get_display_name()));
        for (const app of apps) {
            const row = new Adw.ActionRow({title: app.get_display_name(), use_markup: false, activatable: true});
            row.add_prefix(new Gtk.Image({gicon: app.get_icon(), pixel_size: 32}));
            row.connect('activated', () => {
                this._push(`app:${app.get_id()}`);
                dialog.close();
            });
            list.append(row);
        }
        list.set_filter_func(row => row.title.toLowerCase().includes(search.text.toLowerCase()));
        search.connect('search-changed', () => list.invalidate_filter());
        search.grab_focus();
    }

    _editCommand(index = -1) {
        const old = index >= 0 ? parse(this._list[index]) : null;
        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup();
        const name = new Adw.EntryRow({title: 'Название', text: old?.name ?? ''});
        const command = new Adw.EntryRow({title: 'Команда, например xdg-open https://youtube.com', text: old?.command ?? ''});
        group.add(name);
        group.add(command);
        page.add(group);

        let icon = old?.icon ?? ICONS[0], color = old?.color ?? COLORS[0];
        const choices = (title, values, current, make, pick) => {
            const part = new Adw.PreferencesGroup({title});
            const flow = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, max_children_per_line: 8, min_children_per_line: 7, homogeneous: true});
            let first = null;
            for (const value of values) {
                const toggle = new Gtk.ToggleButton({child: make(value), active: value === current, css_classes: ['flat', 'circular'], halign: Gtk.Align.CENTER,
                    width_request: 40, height_request: 40, tooltip_text: value});
                if (first)
                    toggle.group = first;
                first ??= toggle;
                toggle.connect('toggled', () => toggle.active && pick(value));
                flow.append(toggle);
            }
            part.add(flow);
            page.add(part);
        };
        choices('Значок', ICONS.includes(icon) ? ICONS : [icon, ...ICONS], icon, icon_name => new Gtk.Image({icon_name, pixel_size: 20}), value => {
            icon = value;
        });
        choices('Цвет', COLORS, color, value => {
            const dot = new Gtk.DrawingArea({content_width: 22, content_height: 22, halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER});
            const rgba = new Gdk.RGBA();
            rgba.parse(value);
            dot.set_draw_func((_a, cr, w, h) => {
                cr.arc(w / 2, h / 2, w / 2, 0, 2 * Math.PI);
                Gdk.cairo_set_source_rgba(cr, rgba);
                cr.fill();
                cr.$dispose();
            });
            return dot;
        }, value => {
            color = value;
        });

        const [dialog, bar] = this._dialog(old ? 'Изменить кнопку' : 'Своя команда', page, 460);
        const save = new Gtk.Button({label: 'Сохранить', css_classes: ['suggested-action']});
        const check = () => {
            save.sensitive = !!name.text.trim() && !!command.text.trim();
        };
        name.connect('changed', check);
        command.connect('changed', check);
        check();
        save.connect('clicked', () => {
            const entry = JSON.stringify({name: name.text.trim(), command: command.text.trim(), icon, color});
            if (old)
                this._list = this._list.map((e, i) => i === index ? entry : e);
            else
                this._push(entry);
            dialog.close();
        });
        bar.pack_end(save);
        name.grab_focus();
    }
}

export default class GlassUIPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(640, 780);
        const toggle = (group, key, title, subtitle) => {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
            return row;
        };

        const main = new Adw.PreferencesPage({title: 'GlassUI', icon_name: 'preferences-desktop-appearance-symbolic', name: 'glass'});
        window.add(main);
        const parts = new Adw.PreferencesGroup({title: 'Что оформлять', description: 'Выключенная часть возвращается к обычному виду GNOME'});
        main.add(parts);
        toggle(parts, 'island', 'Динамический остров', 'Музыка, таймер, запись, заряд устройств, уведомления');
        toggle(parts, 'menu', 'Меню приложений', 'Super или кнопка с точками. Обзор окон остаётся на Super+W');
        toggle(parts, 'menu-windows', 'Окна в меню приложений', 'Над приложениями стоят все открытые окна для быстрого переключения');
        toggle(parts, 'panel', 'Нижняя панель', 'Стекло под Dash to Panel');
        toggle(parts, 'popups', 'Всплывающие меню', 'Быстрые настройки, календарь, выбор языка, меню по правому щелчку');
        toggle(parts, 'files', 'Окна программ', 'Настройки, проводник, калькулятор и меню рабочего стола. Меняется после следующего входа в систему');
        toggle(parts, 'motion', 'Плавные меню', 'Меню программ и рабочего стола вырастают из места нажатия');
        toggle(parts, 'lock', 'Экран блокировки', 'Крупные часы сверху, обои размываются при вводе пароля');
        const look = new Adw.PreferencesGroup({title: 'Стекло'});
        main.add(look);
        const clarity = new Adw.ActionRow({title: 'Прозрачность', subtitle: 'Одна на остров, панель и меню'});
        const scale = new Gtk.Scale({adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 5, page_increment: 10}),
            draw_value: false, hexpand: true, width_request: 240, valign: Gtk.Align.CENTER});
        settings.bind('clarity', scale.adjustment, 'value', Gio.SettingsBindFlags.DEFAULT);
        clarity.add_suffix(scale);
        look.add(clarity);
        const updates = new Adw.PreferencesGroup({title: 'Обновления'});
        main.add(updates);
        toggle(updates, 'updates', 'Сообщать о новых версиях', 'Уведомлением с кнопкой «Обновить». Без нажатия ничего не ставится');
        const version = new Adw.ActionRow({title: `Версия ${this.metadata['version-name']}`, subtitle: 'Ответ придёт уведомлением'});
        const check = new Gtk.Button({label: 'Проверить', valign: Gtk.Align.CENTER});
        check.connect('clicked', () => settings.set_int64('update-check', Date.now()));
        version.add_suffix(check);
        updates.add(version);

        const page = new Adw.PreferencesPage({title: 'Остров', icon_name: 'preferences-system-symbolic', name: 'island'});
        window.add(page);
        const view = new Adw.PreferencesGroup({title: 'Вид'});
        const content = new Adw.PreferencesGroup({title: 'Что показывать',
            description: 'Клавиши Super+I раскрывают остров с любого места'});
        page.add(view);
        page.add(content);
        const shape = new Adw.ComboRow({
            title: 'Форма',
            subtitle: 'Капля парит под краем экрана, литой вырастает из самого края',
            model: Gtk.StringList.new(['Капля', 'Литой']),
            selected: SHAPES.indexOf(settings.get_string('shape')),
        });
        shape.connect('notify::selected', () => settings.set_string('shape', SHAPES[shape.selected]));
        view.add(shape);
        toggle(view, 'island-glass', 'Матовое стекло', 'Литой остров всегда чёрный');
        toggle(view, 'hide-under-windows', 'Прятаться под окнами', 'Чтобы вызвать остров, толкни мышью верхний край экрана посередине');
        toggle(content, 'track-peek', 'Название нового трека', 'На пару секунд, когда песня сменилась');
        toggle(content, 'system-popups', 'Громкость и яркость', 'Вместо окошка GNOME внизу экрана');
        toggle(content, 'notifications', 'Уведомления', 'С кнопками ответа. Срочные GNOME показывает сам');

        window.add(new ButtonsPage(window, settings).page);
    }
}
