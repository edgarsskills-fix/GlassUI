import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import GObject from 'gi://GObject';

import * as Mpris from 'resource:///org/gnome/shell/ui/mpris.js';

const PATH = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';
const DEFAULT_TINT = [[153, 193, 241], [220, 138, 221]];

// Выбирает главный проигрыватель: играющий сейчас, иначе последний игравший.
export const Media = GObject.registerClass({
    Signals: {'changed': {}},
}, class DynamicIslandMedia extends GObject.Object {
    _init() {
        super._init();
        this.player = null;
        this.tint = DEFAULT_TINT;
        this._cancellable = new Gio.Cancellable();
        this._source = new Mpris.MprisSource();
        this._source.connectObject(
            'player-added', (_s, player) => this._watch(player),
            'player-removed', (_s, player) => {
                player.disconnectObject(this);
                this._pick();
            }, this);
        for (const player of this._source.players)
            this._watch(player);
        this._pick();
    }

    _watch(player) {
        player.connectObject('changed', () => this._pick(), this);
        this._pick();
    }

    _pick() {
        const players = this._source.players;
        const playing = players.filter(p => p.status === 'Playing');
        if (playing.length)
            this.player = playing.includes(this.player) ? this.player : playing[0];
        else if (!players.includes(this.player))
            this.player = players.find(p => p.status === 'Paused') ?? null;
        this._loadCover();
        this.emit('changed');
    }

    get playing() {
        return this.player?.status === 'Playing';
    }

    get active() {
        return this.player !== null && this.player.status !== 'Stopped';
    }

    get title() {
        return this.player?.trackTitle ?? '';
    }

    get artist() {
        return this.player?.trackArtists?.join(', ') ?? '';
    }

    get cover() {
        const url = this.player?.trackCoverUrl;
        return url ? new Gio.FileIcon({file: Gio.File.new_for_uri(url)}) : null;
    }

    _meta(key) {
        const value = this.player?._playerProxy?.Metadata?.[key];
        return value?.deepUnpack?.() ?? value ?? null;
    }

    // Микросекунды; у трансляций длины нет.
    get length() {
        return Number(this._meta('mpris:length') ?? 0);
    }

    get canSeek() {
        return this.length > 0 && this.player?._playerProxy?.get_cached_property('CanSeek')?.deepUnpack() === true;
    }

    async position() {
        const player = this.player;
        if (!player)
            return 0;
        const reply = await this._call(player._busName, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [PLAYER, 'Position']), '(v)');
        return Number(reply.deepUnpack()[0].deepUnpack());
    }

    seek(position) {
        const track = this._meta('mpris:trackid');
        if (!this.canSeek || !track || !GLib.Variant.is_object_path(track))
            return;
        this._call(this.player._busName, PLAYER, 'SetPosition',
            new GLib.Variant('(ox)', [track, Math.round(position)]), null).catch(e => {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`Dynamic Island: ${e.message}`);
        });
    }

    _call(name, iface, method, args, reply) {
        return new Promise((resolve, reject) => {
            Gio.DBus.session.call(name, PATH, iface, method, args,
                reply ? new GLib.VariantType(reply) : null, Gio.DBusCallFlags.NO_AUTO_START, 2000,
                this._cancellable, (bus, res) => {
                    try {
                        resolve(bus.call_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                });
        });
    }

    // Цвет полосок берём из самой яркой краски обложки.
    _loadCover() {
        const url = this.player?.trackCoverUrl ?? '';
        if (url === this._tintUrl)
            return;
        this._tintUrl = url;
        this.tint = DEFAULT_TINT;
        if (!url)
            return;
        Gio.File.new_for_uri(url).read_async(GLib.PRIORITY_LOW, this._cancellable, (file, res) => {
            let stream;
            try {
                stream = file.read_finish(res);
            } catch {
                return;
            }
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 12, 12, false, this._cancellable, (_o, r) => {
                try {
                    const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(r);
                    if (this._tintUrl !== url)
                        return;
                    this.tint = pickTint(pixbuf);
                    this.emit('changed');
                } catch {
                    // Обложка не читается: остаётся обычный цвет.
                }
            });
        });
    }

    destroy() {
        this._cancellable.cancel();
        for (const player of this._source._players.values())
            player.disconnectObject(this);
        this._source.disconnectObject(this);
        this._source = null;
        this.player = null;
    }
});

// Две краски обложки: самая яркая и заметно другая по оттенку.
function pickTint(pixbuf) {
    const data = pixbuf.get_pixels();
    const [channels, stride] = [pixbuf.get_n_channels(), pixbuf.get_rowstride()];
    const colors = [];
    for (let y = 0; y < pixbuf.get_height(); y++) {
        for (let x = 0; x < pixbuf.get_width(); x++) {
            const i = y * stride + x * channels;
            const rgb = [data[i], data[i + 1], data[i + 2]];
            const max = Math.max(...rgb), min = Math.min(...rgb);
            colors.push({rgb, score: (max - min) + max * 0.35});
        }
    }
    colors.sort((a, b) => b.score - a.score);
    const first = colors[0].rgb;
    const distance = c => c.rgb.reduce((sum, v, i) => sum + Math.abs(v - first[i]), 0);
    const second = colors.slice(0, colors.length >> 1).find(c => distance(c) > 140)?.rgb ?? first;
    // На чёрном тёмные цвета не видны, поднимаем яркость.
    return [first, second].map(rgb => {
        const max = Math.max(...rgb, 1);
        const lift = max < 210 ? 210 / max : 1;
        return rgb.map(v => Math.min(255, Math.round(v * lift + (max < 60 ? 60 : 0))));
    });
}
