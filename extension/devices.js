import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeBluetooth from 'gi://GnomeBluetooth';

const UPOWER = 'org.freedesktop.UPower';
// Типы устройств UPower, у которых есть своя батарейка, и слово для каждого.
const KINDS = {5: ['input-mouse', 'Мышь'], 6: ['input-keyboard', 'Клавиатура'], 12: ['input-gaming', 'Геймпад'],
    17: ['audio-headset', 'Гарнитура'], 19: ['audio-headphones', 'Наушники']};
// Геймпад Xbox перед удачным подключением рвёт связь каждые пару секунд, такие рывки не показываем.
const SETTLE = 3500;
const GONE = 1800;
const LOW = [20, 10];

function niceName(name, icon) {
    if (icon === 'input-gaming' && /xbox/i.test(name))
        return 'Геймпад Xbox';
    if (icon === 'input-gaming' && /dualsense|dualshock|wireless controller/i.test(name))
        return 'Геймпад PlayStation';
    return name;
}

// Беспроводные устройства: кто подключён, сколько заряда и когда об этом сказать.
export class Devices {
    constructor(island) {
        this._island = island;
        this._list = new Map();
        this._cancellable = new Gio.Cancellable();
        this._watchBluetooth();
        this._watchUPower();
    }

    // Подключённые устройства с известным зарядом, для панели.
    get charged() {
        return [...this._list.values()].filter(d => d.connected && d.percent !== null);
    }

    // Всё новое об устройстве приходит сюда. first: оно уже было на месте, когда остров включился.
    update(key, {name, icon, connected, percent}, first = false) {
        if (!this._island)
            return;
        let device = this._list.get(key);
        if (!device) {
            if (!connected)
                return;
            device = {key, connected: false, announced: first, warned: 101, percent: null};
            this._list.set(key, device);
        }
        const before = device.connected;
        Object.assign(device, {name: niceName(name, icon), icon: `${icon}-symbolic`, connected, percent: connected ? percent : device.percent});
        const timer = `device ${key}`;
        if (connected && !device.announced) {
            // Заряд приходит, только когда связь установилась, поэтому его и ждём.
            if (percent !== null)
                this._announce(device);
            else if (!before)
                this._island.later(timer, SETTLE, () => this._announce(device));
        } else if (connected && !before) {
            this._island.cancel(timer);
        } else if (!connected && before) {
            this._island.cancel(timer);
            if (device.announced) {
                this._island.later(timer, GONE, () => {
                    device.announced = false;
                    device.warned = 101;
                    this._island.showDevice(device, 'Отключено');
                });
            }
        }
        if (connected && device.announced)
            this._checkLow(device);
    }

    _announce(device) {
        this._island.cancel(`device ${device.key}`);
        device.announced = true;
        const low = device.percent !== null && device.percent <= LOW[0];
        if (low)
            device.warned = device.percent;
        this._island.showDevice(device, low ? 'Пора зарядить' : 'Подключено');
    }

    // Предупреждаем один раз на 20 % и один раз на 10 %.
    _checkLow(device) {
        const {percent, warned} = device;
        if (percent === null)
            return;
        if (percent > LOW[0] + 10)
            device.warned = 101;
        else if (LOW.some(limit => percent <= limit && warned > limit)) {
            device.warned = percent;
            this._island.showDevice(device, 'Пора зарядить');
        }
    }

    _watchBluetooth() {
        try {
            this._client = new GnomeBluetooth.Client();
        } catch {
            return;
        }
        this._watched = new Map();
        const watch = (device, first) => {
            const key = device.get_object_path();
            if (this._watched.has(key))
                return;
            this._watched.set(key, device);
            const read = start => {
                const icon = device.icon || 'bluetooth';
                // Служебные «двойники» наушников без типа не показываем.
                if (icon === 'bluetooth' && !device.type)
                    return;
                const known = device.battery_type === GnomeBluetooth.BatteryType.PERCENTAGE && device.battery_percentage > 0;
                this.update(key, {name: device.alias || device.name || 'Bluetooth', icon, connected: device.connected,
                    percent: known ? Math.round(device.battery_percentage) : null}, start);
            };
            device.connectObject('notify::connected', () => read(false), 'notify::battery-percentage', () => read(false),
                'notify::battery-type', () => read(false), this);
            read(first);
        };
        const store = this._client.get_devices();
        for (let i = 0; i < store.get_n_items(); i++)
            watch(store.get_item(i), true);
        // Список приходит чуть позже запуска: то, что уже подключено, не объявляем.
        const start = GLib.get_monotonic_time();
        this._client.connectObject('device-added', (_c, device) => watch(device, GLib.get_monotonic_time() - start < 3e6),
            'device-removed', (_c, path) => {
                this._watched.get(path)?.disconnectObject(this);
                this._watched.delete(path);
                this._list.delete(path);
            }, this);
    }

    // Мыши и клавиатуры с USB-приёмником, которые сообщают заряд.
    _watchUPower() {
        const bus = Gio.DBus.system;
        const root = '/org/freedesktop/UPower';
        this._proxies = new Map();
        const add = (path, first) => Gio.DBusProxy.new(bus, Gio.DBusProxyFlags.NONE, null, UPOWER, path, `${UPOWER}.Device`,
            this._cancellable, (_o, res) => {
                let proxy;
                try {
                    proxy = Gio.DBusProxy.new_finish(res);
                } catch {
                    return;
                }
                const get = key => proxy.get_cached_property(key)?.deepUnpack();
                const kind = KINDS[get('Type')];
                // Устройства Bluetooth уже приходят из списка Bluetooth.
                if (!kind || get('NativePath')?.startsWith('/org/bluez'))
                    return;
                const read = start => this.update(path, {name: get('Model') || kind[1], icon: kind[0], connected: true,
                    percent: Math.round(get('Percentage'))}, start);
                proxy.connectObject('g-properties-changed', () => read(false), this);
                this._proxies.set(path, proxy);
                read(first);
            });
        bus.call(UPOWER, root, UPOWER, 'EnumerateDevices', null, new GLib.VariantType('(ao)'), Gio.DBusCallFlags.NONE, 3000,
            this._cancellable, (_b, res) => {
                try {
                    bus.call_finish(res).deepUnpack()[0].forEach(path => add(path, true));
                } catch {
                    // UPower не отвечает.
                }
            });
        this._signal = bus.signal_subscribe(UPOWER, UPOWER, null, root, null, Gio.DBusSignalFlags.NONE, (_b, _s, _p, _i, name, args) => {
            const [path] = args.deepUnpack();
            if (name === 'DeviceAdded') {
                add(path, false);
            } else if (name === 'DeviceRemoved' && this._proxies.has(path)) {
                this._proxies.get(path).disconnectObject(this);
                this._proxies.delete(path);
                const device = this._list.get(path);
                this.update(path, {name: device.name, icon: device.icon.replace('-symbolic', ''), connected: false, percent: null});
            }
        });
    }

    destroy() {
        this._cancellable.cancel();
        this._island = null;
        this._client?.disconnectObject(this);
        for (const device of this._watched?.values() ?? [])
            device.disconnectObject(this);
        for (const proxy of this._proxies.values())
            proxy.disconnectObject(this);
        Gio.DBus.system.signal_unsubscribe(this._signal);
        this._client = null;
    }
}
