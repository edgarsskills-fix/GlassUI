import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {LIMIT} from './catalog.js';
import {FilesGlass} from './files.js';
import {Island} from './island.js';
import {addLauncher, removeLauncher} from './launcher.js';
import {Lock} from './lock.js';
import {Menu} from './menu.js';
import {Motion} from './motion.js';
import {Panels} from './panel.js';
import {Popups} from './popups.js';
import {Updater} from './updater.js';

// Прежние отдельные расширения. Вместе с GlassUI они рисовали бы всё дважды.
const OLD = ['dynamic-island@edgarsskills', 'glass-desktop@edgarsskills'];
// Только эти части живут и на заблокированном экране: остальным там делать нечего, а остров показал бы чужие письма.
const LOCKED = ['files', 'lock'];
const SWITCHES = ['dnd', 'dark', 'night', 'wifi', 'bluetooth'];

// GlassUI собран из частей. Каждая включается своей настройкой и не зависит от других:
//   остров — что происходит сейчас, меню — запуск программ, панель — открытые окна,
//   быстрые настройки — переключатели системы.
export default class GlassUIExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._parts = {};
        const settings = this._settings;
        const glassy = () => !St.Settings.get().high_contrast;
        this._recipes = {
            island: () => settings.get_boolean('island') && new Island(this, settings),
            panels: () => settings.get_boolean('panel') && glassy() && new Panels(settings),
            menu: () => settings.get_boolean('menu') && new Menu(settings, () => this.openPreferences(), () => this._removeSelf()),
            popups: () => settings.get_boolean('popups') && glassy() && new Popups(settings),
            files: () => new FilesGlass(settings),
            lock: () => settings.get_boolean('lock') && new Lock(),
            motion: () => settings.get_boolean('motion') && new Motion(),
            updater: () => new Updater(this, settings),
        };
        this._retireOld();
        addLauncher(this);
        for (const name of Object.keys(this._recipes))
            this._restart(name);

        settings.connectObject(
            'changed::island', () => this._restart('island', 'popups'),
            'changed::panel', () => this._restart('panels'),
            'changed::menu', () => this._restart('menu'),
            'changed::popups', () => this._restart('popups'),
            'changed::lock', () => this._restart('lock'),
            'changed::motion', () => this._restart('motion'),
            'changed::clarity', () => this._restart('panels', 'menu', 'popups'), this);
        St.Settings.get().connectObject('notify::high-contrast', () => this._restart('panels', 'menu', 'popups'), this);
        this._locked = Main.sessionMode.isLocked;
        Main.sessionMode.connectObject('updated', () => {
            const locked = Main.sessionMode.isLocked;
            if (locked === this._locked)
                return;
            this._locked = locked;
            const names = Object.keys(this._recipes).filter(name => !LOCKED.includes(name));
            this._restart(...locked ? names.reverse() : names);
        }, this);
    }

    _restart(...names) {
        for (const name of names) {
            this._stop(name);
            if (Main.sessionMode.isLocked && !LOCKED.includes(name))
                continue;
            try {
                this._parts[name] = this._recipes[name]() || null;
            } catch (e) {
                // Сломанная часть не должна утянуть за собой остальные.
                console.error(`GlassUI: часть «${name}» не запустилась: ${e.message}\n${e.stack}`);
            }
        }
    }

    _stop(name) {
        try {
            this._parts[name]?.destroy();
        } catch (e) {
            console.error(`GlassUI: часть «${name}» не остановилась: ${e.message}\n${e.stack}`);
        }
        this._parts[name] = null;
    }

    // Первый запуск вместо прежних расширений: забираем их настройки, выключаем и убираем папки в корзину.
    _retireOld() {
        const enabled = global.settings.get_strv('enabled-extensions');
        if (!enabled.some(uuid => OLD.includes(uuid)))
            return;
        global.settings.set_strv('enabled-extensions', enabled.filter(uuid => !OLD.includes(uuid)));
        for (const uuid of OLD) {
            const folder = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/gnome-shell/extensions/${uuid}`);
            if (!folder.query_exists(null))
                continue;
            try {
                this._inherit(folder.get_child('schemas').get_path());
                folder.trash(null);
            } catch (e) {
                console.warn(`GlassUI: прежнее расширение ${uuid}: ${e.message}`);
            }
        }
    }

    _inherit(schemas) {
        const source = Gio.SettingsSchemaSource.new_from_directory(schemas, null, true);
        const [ids] = source.list_schemas(false);
        for (const id of ids) {
            const old = new Gio.Settings({settings_schema: source.lookup(id, false)});
            for (const key of old.settings_schema.list_keys()) {
                const value = old.get_user_value(key);
                const name = {'glass': 'island-glass', 'glass-clarity': 'clarity'}[key] ?? key;
                if (!value || /^(timer-|update-check)/.test(key) || !this._settings.settings_schema.has_key(name))
                    continue;
                if (name === 'buttons') {
                    // Переключатели теперь живут в быстрых настройках, на острове остаются инструменты и свои кнопки.
                    const kept = value.deepUnpack().filter(entry => !SWITCHES.includes(entry));
                    this._settings.set_strv('buttons', [...new Set([...this._settings.get_default_value('buttons').deepUnpack(), ...kept])].slice(0, LIMIT));
                } else {
                    this._settings.set_value(name, value);
                }
            }
        }
    }

    // GlassUI удаляют его же пунктом меню: возвращаем всё как было, папка уходит в корзину.
    _removeSelf() {
        const {uuid, path} = this;
        // Проводник убирает свои строки из стилей сам, как только его часть выключена.
        this._settings.set_boolean('files', false);
        removeLauncher();
        Gio.File.new_for_path(path).trash(null);
        global.settings.set_strv('enabled-extensions', global.settings.get_strv('enabled-extensions').filter(id => id !== uuid));
    }

    disable() {
        this._settings.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        for (const name of Object.keys(this._parts).reverse())
            this._stop(name);
        this._parts = this._recipes = this._settings = null;
    }
}
