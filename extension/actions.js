import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import {showScreenRecordingUI, showScreenshotUI} from 'resource:///org/gnome/shell/ui/screenshot.js';

const PROPERTIES = 'org.freedesktop.DBus.Properties';

// Одно свойство чужой службы: читаем из кэша, пишем через D-Bus.
class Property {
    constructor(bus, name, path, iface, key, type, cancellable) {
        Object.assign(this, {_bus: bus, _name: name, _path: path, _iface: iface, _key: key, _type: type});
        Gio.DBusProxy.new_for_bus(bus, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, name, path, iface, cancellable, (_o, res) => {
            try {
                this._proxy = Gio.DBusProxy.new_for_bus_finish(res);
            } catch {
                // Такой службы нет.
            }
        });
    }

    get value() {
        return this._proxy?.get_cached_property(this._key)?.deepUnpack();
    }

    set value(value) {
        this._proxy?.get_connection().call(this._name, this._path, PROPERTIES, 'Set',
            new GLib.Variant('(ssv)', [this._iface, this._key, new GLib.Variant(this._type, value)]),
            null, Gio.DBusCallFlags.NONE, 3000, null, (bus, res) => {
                try {
                    bus.call_finish(res);
                } catch (e) {
                    console.warn(`Dynamic Island: ${e.message}`);
                }
            });
    }
}

// Что делает каждая кнопка и включена ли она сейчас.
export class Actions {
    constructor(island) {
        this._island = island;
        this._cancellable = new Gio.Cancellable();
        const schema = schema_id => new Gio.Settings({schema_id});
        const notifications = schema('org.gnome.desktop.notifications');
        const look = schema('org.gnome.desktop.interface');
        const light = schema('org.gnome.settings-daemon.plugins.color');
        const {SYSTEM, SESSION} = Gio.BusType;
        const wifi = new Property(SYSTEM, 'org.freedesktop.NetworkManager', '/org/freedesktop/NetworkManager',
            'org.freedesktop.NetworkManager', 'WirelessEnabled', 'b', this._cancellable);
        const bluetooth = new Property(SESSION, 'org.gnome.SettingsDaemon.Rfkill', '/org/gnome/SettingsDaemon/Rfkill',
            'org.gnome.SettingsDaemon.Rfkill', 'BluetoothAirplaneMode', 'b', this._cancellable);
        const profile = new Property(SYSTEM, 'org.freedesktop.UPower.PowerProfiles', '/org/freedesktop/UPower/PowerProfiles',
            'org.freedesktop.UPower.PowerProfiles', 'ActiveProfile', 's', this._cancellable);
        const dark = () => look.get_string('color-scheme') === 'prefer-dark';
        const system = island.system;
        this._builtin = {
            dnd: [() => !notifications.get_boolean('show-banners'), on => notifications.set_boolean('show-banners', on)],
            mic: [() => system.micMuted, () => system.toggleMic()],
            mute: [() => system.soundMuted, () => system.toggleSound()],
            dark: [dark, on => {
                Main.layoutManager.screenTransition.run();
                look.set_string('color-scheme', on ? 'default' : 'prefer-dark');
            }],
            night: [() => light.get_boolean('night-light-enabled'), on => light.set_boolean('night-light-enabled', !on)],
            screenshot: [null, () => island.vanish(() => showScreenshotUI())],
            record: [() => system.recordingSince > 0, on => {
                if (on)
                    system.stopRecording();
                else
                    island.vanish(() => showScreenRecordingUI());
            }],
            wifi: [() => wifi.value === true, on => {
                wifi.value = !on;
            }],
            bluetooth: [() => bluetooth.value === false, on => {
                bluetooth.value = on;
            }],
            performance: [() => profile.value === 'performance', on => {
                profile.value = on ? 'balanced' : 'performance';
            }],
            awake: [() => !!this._cookie, () => this._toggleAwake()],
            lock: [null, () => island.vanish(() => Main.screenShield?.lock(true))],
        };
    }

    // Кнопка из настроек, дополненная значком и названием приложения.
    resolve(spec) {
        if (spec?.kind !== 'app')
            return spec;
        const app = Shell.AppSystem.get_default().lookup_app(spec.id);
        return app ? {...spec, app, name: app.get_name(), gicon: app.icon} : null;
    }

    // Переключатель вернёт true или false, обычная кнопка null.
    state(spec) {
        if (spec.kind === 'builtin')
            return this._builtin[spec.id][0]?.() ?? null;
        return null;
    }

    run(spec) {
        switch (spec.kind) {
        case 'builtin':
            this._builtin[spec.id][1](this.state(spec));
            break;
        case 'app':
            this._island.collapse();
            spec.app.activate();
            break;
        case 'command':
            this._island.collapse();
            Util.spawn(['sh', '-c', spec.command]);
            break;
        }
    }

    _session(method, args, reply, done) {
        Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager',
            method, args, reply, Gio.DBusCallFlags.NO_AUTO_START, 2000, null, (bus, res) => {
                try {
                    done?.(bus.call_finish(res));
                } catch (e) {
                    console.warn(`Dynamic Island: ${e.message}`);
                }
            });
    }

    _toggleAwake() {
        if (this._cookie) {
            this._session('Uninhibit', new GLib.Variant('(u)', [this._cookie]), null);
            this._cookie = 0;
            return;
        }
        // 4 запрещает сон, 8 гашение экрана.
        this._session('Inhibit', new GLib.Variant('(susu)', ['dynamic-island', 0, 'Кнопка «Не засыпать»', 12]),
            new GLib.VariantType('(u)'), reply => {
                [this._cookie] = reply.deepUnpack();
                if (!this._island)
                    this._toggleAwake();
            });
    }

    destroy() {
        this._cancellable.cancel();
        this._island = null;
        if (this._cookie)
            this._toggleAwake();
    }
}
