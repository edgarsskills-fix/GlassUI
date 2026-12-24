// Стеклянная боковая панель проводника. Размывает сам GNOME, от нас только несколько строк
// в личном файле стилей GTK. Область с файлами остаётся сплошной, чтобы имена читались.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BEGIN = '/* GlassUI: начало */', END = '/* GlassUI: конец */';
const BLOCK = `${BEGIN}
window.view { background-color: transparent; }
window.view .content-pane { background-color: var(--window-bg-color); }
window.view .sidebar-pane { background-color: color-mix(in srgb, var(--sidebar-bg-color) 74%, transparent); backdrop-filter: blur(24px); }
@media (prefers-color-scheme: dark) {
  window.view .sidebar-pane { background-color: color-mix(in srgb, var(--sidebar-bg-color) 58%, transparent); }
}
@media (prefers-contrast: more) {
  window.view .sidebar-pane { background-color: var(--sidebar-bg-color); backdrop-filter: none; }
}
${END}
`;

export class FilesGlass {
    constructor(settings) {
        this._settings = settings;
        settings.connectObject('changed::files', () => this._sync(), this);
        this._sync();
    }

    // Блокировка экрана выключает расширение, поэтому стиль при этом не трогаем: его убирает только сама настройка.
    destroy() {
        this._settings.disconnectObject(this);
    }

    _sync() {
        const path = `${GLib.get_user_config_dir()}/gtk-4.0/gtk.css`;
        let text = '';
        try {
            text = new TextDecoder().decode(GLib.file_get_contents(path)[1]);
        } catch {
            // Своего файла стилей ещё нет.
        }
        const from = text.indexOf(BEGIN), to = text.indexOf(END);
        let own = from >= 0 && to > from ? text.slice(0, from) + text.slice(to + END.length).replace(/^\n/, '') : text;
        if (this._settings.get_boolean('files'))
            own = `${own && !own.endsWith('\n') ? `${own}\n` : own}${BLOCK}`;
        if (own === text)
            return;
        try {
            const file = Gio.File.new_for_path(path);
            if (!own) {
                file.delete(null);
                return;
            }
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
            // Файл стилей может быть ссылкой в чужую папку настроек, поэтому пишем сквозь неё.
            file.replace_contents(new TextEncoder().encode(own), null, false, Gio.FileCreateFlags.NONE, null);
        } catch (e) {
            console.warn(`GlassUI: стиль проводника не записан: ${e.message}`);
        }
    }
}
