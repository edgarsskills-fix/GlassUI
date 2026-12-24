import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

import {Devices} from './devices.js';

const UPOWER = 'org.freedesktop.UPower';
const NOTICE_TIME = 5000;
// Важное висит, пока его не закроют или не нажмут.
const CRITICAL_TIME = 24 * 3600 * 1000;

function proxy(path, iface, cancellable, changed) {
    Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null, UPOWER, path, iface, cancellable, (_o, res) => {
        try {
            changed(Gio.DBusProxy.new_for_bus_finish(res));
        } catch {
            // Нет UPower или расширение уже выключили.
        }
    });
}

function plain(text, markup) {
    let s = text ?? '';
    if (markup)
        s = s.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&');
    return s.replace(/\s+/g, ' ').trim();
}

// Всё, что приходит от системы: громкость, питание, устройства, уведомления, запись экрана.
export class System {
    constructor(island, settings) {
        this._island = island;
        this._settings = settings;
        this._cancellable = new Gio.Cancellable();
        this._injections = new InjectionManager();
        this.mixer = getMixerControl();
        this._hookLevels();
        this._hookNotifications();
        this._watchPower();
        this.devices = new Devices(island);
        this.mixer.connectObject('default-sink-changed', () => island.outputChanged(), this);
        Main.screenshotUI.connectObject('notify::screencast-in-progress', () => this._syncRecording(), this);
        this._syncRecording();
    }

    destroy() {
        this._cancellable.cancel();
        this._injections.clear();
        this.mixer.disconnectObject(this);
        Main.screenshotUI.disconnectObject(this);
        this._upower?.disconnectObject(this);
        this.devices.destroy();
        this._notification?.disconnectObject(this);
        this._notification = null;
        this._island = null;
    }

    // ---------- Громкость, яркость и прочие всплывашки

    _hookLevels() {
        const system = this;
        const take = (icon, text, level, max) => system._settings.get_boolean('system-popups') &&
            system._island.showLevel(icon, text, level, max);
        const manager = Main.osdWindowManager;
        this._injections.overrideMethod(manager, 'showAll', original => function (icon, text, level, max) {
            if (!take(icon, text, level, max))
                original.call(this, icon, text, level, max);
        });
        this._injections.overrideMethod(manager, 'show', original => function (icon, text, levels) {
            const primary = Main.layoutManager.primaryIndex;
            const own = levels[primary];
            if (own && take(icon, text, own.level, own.maxLevel)) {
                levels = {...levels};
                delete levels[primary];
            }
            original.call(this, icon, text, levels);
        });
    }

    changeVolume(delta) {
        const sink = this.mixer.get_default_sink();
        if (!sink)
            return;
        const max = this.mixer.get_vol_max_norm();
        const volume = Math.max(0, Math.min(max, sink.volume + delta * max));
        if (delta > 0 && sink.is_muted)
            sink.change_is_muted(false);
        sink.volume = volume;
        sink.push_volume();
        const level = volume / max;
        const name = level === 0 ? 'muted' : level < 0.34 ? 'low' : level < 0.67 ? 'medium' : 'high';
        this._island.showLevel(new Gio.ThemedIcon({name: `audio-volume-${name}-symbolic`}), null, level, 1);
    }

    // Следующее устройство вывода: колонки, наушники, телевизор.
    nextOutput() {
        const items = Main.panel.statusArea.quickSettings?._volumeOutput?._output?._deviceItems;
        const ids = items ? [...items.keys()] : [];
        if (ids.length < 2)
            return null;
        const current = this.mixer.lookup_device_from_stream(this.mixer.get_default_sink())?.get_id();
        const device = this.mixer.lookup_output_id(ids[(ids.indexOf(current) + 1) % ids.length]);
        this.mixer.change_output(device);
        return device.get_description();
    }

    get micMuted() {
        return this.mixer.get_default_source()?.is_muted ?? true;
    }

    get soundMuted() {
        return this.mixer.get_default_sink()?.is_muted ?? false;
    }

    toggleSound() {
        const sink = this.mixer.get_default_sink();
        sink?.change_is_muted(!sink.is_muted);
    }

    toggleMic() {
        const source = this.mixer.get_default_source();
        source?.change_is_muted(!source.is_muted);
    }

    // ---------- Питание

    _watchPower() {
        proxy(`/${UPOWER.replaceAll('.', '/')}/devices/DisplayDevice`, `${UPOWER}.Device`, this._cancellable, battery => {
            this._battery = battery;
        });
        proxy(`/${UPOWER.replaceAll('.', '/')}`, UPOWER, this._cancellable, upower => {
            this._upower = upower;
            let last = upower.get_cached_property('OnBattery')?.deepUnpack();
            upower.connectObject('g-properties-changed', () => {
                const now = upower.get_cached_property('OnBattery')?.deepUnpack();
                if (now !== last)
                    this.powerChanged(now);
                last = now;
            }, this);
        });
    }

    get battery() {
        const get = key => this._battery?.get_cached_property(key)?.deepUnpack();
        if (!get('IsPresent'))
            return null;
        const percent = Math.round(get('Percentage'));
        const onBattery = this._upower?.get_cached_property('OnBattery')?.deepUnpack() ?? false;
        const step = Math.round(percent / 10) * 10;
        return {percent, onBattery, icon: `battery-level-${step}${onBattery ? '' : step === 100 ? '-charged' : '-charging'}-symbolic`};
    }

    powerChanged(onBattery) {
        const battery = this.battery;
        if (!battery)
            return;
        const step = Math.round(battery.percent / 10) * 10;
        this._island?.showInfo({
            icon: `battery-level-${step}${onBattery ? '' : step === 100 ? '-charged' : '-charging'}-symbolic`,
            title: onBattery ? 'От батареи' : 'Питание подключено',
            value: `${battery.percent} %`,
            color: onBattery ? (battery.percent <= 20 ? '#ff6b62' : '#ffffff') : '#4cd964',
        });
    }

    // ---------- Уведомления

    _hookNotifications() {
        const system = this;
        this._injections.overrideMethod(Main.messageTray, '_showNotification', original => function () {
            const next = this._notificationQueue[0];
            const island = system._settings.get_boolean('notifications');
            // Остров вот-вот вернётся, раскрыт или занят другим уведомлением: следующее ждёт в очереди.
            if (island && (system._island.resting || system._island.expanded || system._island.busy && system._notification !== next))
                return;
            if (!island || !system._island.canShow(3)) {
                original.call(this);
                return;
            }
            this._notificationQueue.shift();
            this.emit('queue-changed');
            system._present(next);
        });
    }

    _present(notification) {
        const update = notification === this._notification;
        this._notification?.disconnectObject(this);
        this._notification = notification;
        notification.acknowledged = true;
        notification.playSound();
        notification.connectObject('destroy', () => {
            // Уже удалено, поэтому отписываться и гасить его не нужно.
            this._notification = null;
            this._island?.endToast('notice');
            this.queueNext();
        }, this);
        const close = () => this._island.endToast('notice');
        this._island.showNotice({
            icon: notification.gicon ?? notification.source.icon,
            source: notification.source.title ?? '',
            title: plain(notification.title, false),
            body: plain(notification.body, notification.useBodyMarkup),
            actions: notification.actions.slice(0, 3).map(action => ({
                label: action.label,
                run: () => {
                    action.activate();
                    if (this._notification === notification)
                        close();
                },
            })),
            activate: () => {
                notification.activate();
                if (this._notification === notification)
                    close();
            },
            dismiss: () => notification.destroy(),
            done: () => this._finished(notification),
        }, notification.urgency === MessageTray.Urgency.CRITICAL ? CRITICAL_TIME : NOTICE_TIME, update);
    }

    _finished(notification) {
        if (this._notification !== notification)
            return;
        notification.disconnectObject(this);
        this._notification = null;
        if (notification.isTransient)
            notification.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        this.queueNext();
    }

    queueNext() {
        GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
            if (this._island)
                Main.messageTray._updateState();
        });
    }

    // ---------- Запись экрана

    _syncRecording() {
        const recording = Main.screenshotUI.screencast_in_progress;
        if (recording && !this.recordingSince)
            this.recordingSince = GLib.get_monotonic_time();
        else if (!recording)
            this.recordingSince = 0;
        this._island.activitiesChanged();
    }

    stopRecording() {
        Main.screenshotUI.stopScreencast().catch(e => console.warn(`GlassUI: ${e.message}`));
    }
}
