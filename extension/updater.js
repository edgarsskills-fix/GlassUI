// Обновления с GitHub: раз в несколько часов смотрит последний выпуск, сообщает уведомлением
// и ставит новую версию только по нажатию. Старая версия остаётся рядом на случай неудачи.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');

const REPO = 'edgarsskills-fix/dynamic-island';
const FEED = `https://api.github.com/repos/${REPO}/releases/latest`;
const TRUSTED = `https://github.com/${REPO}/releases/download/`;
const ARCHIVE = 'dynamic-island.tar.gz';
const FIRST = 20;
const PERIOD = 6 * 3600;
const RETRY = 30 * 60;
const MAX_BYTES = 20 * 1024 * 1024;

// Блокировка экрана выключает и включает расширение, а это должно пережить её.
const memory = {checked: 0, installed: null, offered: null};

const newer = (a, b) => {
    const [x, y] = [a, b].map(v => v.split('.').map(Number));
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if ((x[i] ?? 0) !== (y[i] ?? 0))
            return (x[i] ?? 0) > (y[i] ?? 0);
    }
    return false;
};

export class Updater {
    constructor(extension, settings) {
        this._version = extension.metadata['version-name'];
        this._uuid = extension.uuid;
        this._path = extension.path;
        this._settings = settings;
        this.feed = FEED;
        this.trusted = TRUSTED;
        this._session = new Soup.Session({user_agent: 'dynamic-island', timeout: 30});
        this._stop = new Gio.Cancellable();
        settings.connectObject('changed::updates', () => this._plan(FIRST),
            'changed::update-check', () => this.check(true).catch(logError), this);
        const passed = GLib.get_monotonic_time() / 1e6 - memory.checked;
        this._plan(memory.checked ? Math.max(FIRST, PERIOD - passed) : FIRST);
    }

    destroy() {
        this._settings.disconnectObject(this);
        this._stop.cancel();
        this._session.abort();
        this._plan(0);
        this._source?.destroy();
        this._source = null;
        // Уведомление ушло вместе с расширением, после разблокировки его надо показать снова.
        if (memory.offered)
            memory.checked = 0;
        memory.offered = null;
    }

    _plan(seconds) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        if (!seconds || !this._settings.get_boolean('updates'))
            return;
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, Math.ceil(seconds), () => {
            this._timer = 0;
            this.check(false).catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _get(url, accept) {
        const message = Soup.Message.new('GET', url);
        message.request_headers.append('Accept', accept);
        const bytes = await this._session.send_and_read_async(message, GLib.PRIORITY_LOW, this._stop);
        if (message.status_code !== Soup.Status.OK)
            throw new Error(`GitHub ответил ${message.status_code}`);
        return bytes;
    }

    // asked: проверку попросил человек, поэтому отвечаем в любом случае.
    async check(asked) {
        if (this._busy)
            return;
        this._busy = true;
        let next = PERIOD;
        try {
            const release = JSON.parse(new TextDecoder().decode((await this._get(this.feed, 'application/vnd.github+json')).get_data()));
            memory.checked = GLib.get_monotonic_time() / 1e6;
            const version = `${release.tag_name}`.replace(/^v/, '');
            const asset = release.assets?.find(a => a.name === ARCHIVE);
            const known = memory.installed ?? this._version;
            if (/^\d+(\.\d+)*$/.test(version) && asset && newer(version, known)) {
                if (asked || memory.offered !== version)
                    this._offer(version, asset, release.body);
            } else if (asked) {
                this._tell(memory.installed ? `Версия ${memory.installed} уже установлена` : 'Обновлений нет',
                    memory.installed ? 'Она заработает после следующего входа в систему' : `У тебя последняя версия, ${this._version}`);
            }
        } catch (e) {
            if (this._stop.is_cancelled())
                return;
            next = RETRY;
            if (asked)
                this._tell('Не получилось проверить обновления', e.message);
        } finally {
            this._busy = false;
            if (!this._stop.is_cancelled())
                this._plan(next);
        }
    }

    _tell(title, body, actions = []) {
        // Вместе с последним уведомлением GNOME убирает и его источник.
        this._note?.destroy();
        if (!this._source) {
            this._source = new MessageTray.Source({title: 'Динамический остров', iconName: 'software-update-available-symbolic'});
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        const note = this._note = new MessageTray.Notification({source: this._source, title, body,
            iconName: 'software-update-available-symbolic'});
        note.connect('destroy', () => {
            if (this._note === note)
                this._note = null;
        });
        for (const [label, action] of actions)
            note.addAction(label, action);
        this._source.addNotification(note);
    }

    _offer(version, asset, body) {
        memory.offered = version;
        const about = `${body ?? ''}`.split('\n').filter(line => !line.startsWith('#')).map(line => line.replace(/^[\s#*-]+/, '').replace(/[*`]/g, '').trim()).find(Boolean);
        this._tell(`Вышла версия ${version}`, about?.slice(0, 160) || `Сейчас стоит ${this._version}`, [
            ['Обновить', () => this.install(version, asset).catch(logError)],
            ['Что нового', () => Gio.AppInfo.launch_default_for_uri(`https://github.com/${REPO}/releases/tag/v${version}`, null)],
        ]);
    }

    async install(version, asset) {
        if (this._installing)
            return;
        this._installing = true;
        try {
            await this._install(version, asset);
            memory.installed = version;
            this._tell(`Версия ${version} установлена`, 'Заработает после следующего входа в систему', [
                // GNOME сам переспросит и напомнит о несохранённом.
                ['Выйти сейчас', () => Gio.Subprocess.new(['gnome-session-quit', '--logout'], Gio.SubprocessFlags.NONE)],
            ]);
        } catch (e) {
            if (!this._stop.is_cancelled())
                this._tell('Обновить не получилось', `${e.message}. Работает прежняя версия`);
        } finally {
            this._installing = false;
            memory.offered = null;
        }
    }

    async _install(version, asset) {
        const target = Gio.File.new_for_path(this._path);
        const kind = target.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        if (kind !== Gio.FileType.DIRECTORY || !this._path.startsWith(`${GLib.get_user_data_dir()}/`))
            throw new Error('Остров установлен не в домашнюю папку');
        const wanted = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? '')?.[1];
        if (!wanted || !asset.browser_download_url?.startsWith(this.trusted) || asset.size > MAX_BYTES)
            throw new Error('В выпуске что-то не так с файлом');
        const bytes = await this._get(asset.browser_download_url, 'application/octet-stream');
        if (GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes) !== wanted)
            throw new Error('Файл скачался с ошибкой');

        // Рядом с расширениями, на том же диске: тогда замена папки происходит одним движением.
        const work = `${GLib.get_user_data_dir()}/gnome-shell/dynamic-island-update`;
        await this._run(['rm', '-rf', '--', `${work}/new`]);
        GLib.mkdir_with_parents(`${work}/new`, 0o755);
        const archive = Gio.File.new_for_path(`${work}/${ARCHIVE}`);
        await archive.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, this._stop);
        await this._run(['tar', '-xzf', archive.get_path(), '-C', `${work}/new`, '--no-same-owner', '--no-same-permissions']);
        const metadata = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${work}/new/metadata.json`)[1]));
        if (metadata.uuid !== this._uuid || metadata['version-name'] !== version)
            throw new Error('В архиве другая программа');
        const shell = Config.PACKAGE_VERSION.split('.')[0];
        if (!metadata['shell-version'].includes(shell))
            throw new Error(`Новая версия не рассчитана на GNOME ${shell}`);
        await this._run(['glib-compile-schemas', '--strict', `${work}/new/schemas`]);

        await this._run(['rm', '-rf', '--', `${work}/old`]);
        if (this._stop.is_cancelled())
            throw new Error('Прервано');
        if (GLib.rename(this._path, `${work}/old`) !== 0)
            throw new Error('Не удалось убрать прежнюю версию');
        if (GLib.rename(`${work}/new`, this._path) !== 0) {
            GLib.rename(`${work}/old`, this._path);
            throw new Error('Не удалось поставить новую версию');
        }
        archive.delete(null);
    }

    async _run(argv) {
        const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE);
        const [, errors] = await process.communicate_utf8_async(null, null);
        if (!process.get_successful())
            throw new Error(`${argv[0]}: ${(errors ?? '').trim().split('\n')[0]}`);
    }
}
