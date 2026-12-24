// Стекло в окнах программ GNOME и в меню рабочего стола. Размывает сам GNOME, от нас только
// несколько правил в личном файле стилей GTK. Списки, карточки и текст остаются на сплошном фоне.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BEGIN = '/* GlassUI: начало */', END = '/* GlassUI: конец */';
const BLOCK = `${BEGIN}
/* Окно пропускает фон, всё внутри него сохраняет свои сплошные цвета. Развёрнутые окна обычные. */
window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow) { --window-bg-color: color-mix(in srgb, @window_bg_color 74%, transparent); backdrop-filter: blur(30px); }
window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow) > * { --window-bg-color: @window_bg_color; }
window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow) .content-pane { background-color: color-mix(in srgb, @window_bg_color 70%, transparent); }
window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow) .sidebar-pane { background-color: color-mix(in srgb, @sidebar_bg_color 24%, transparent); }
/* Проводник: стекло только сбоку, область с файлами сплошная. */
window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow).view { background-color: color-mix(in srgb, @window_bg_color 74%, transparent); }
window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow).view .content-pane { background-color: @view_bg_color; }
popover:not(.desktopmenu):not(.fileitemmenu) > contents { background-color: color-mix(in srgb, @popover_bg_color 80%, transparent); backdrop-filter: blur(24px); }
/* Меню рабочего стола и его подменю: тёмное стекло, как у меню GNOME. */
popover.desktopmenu > contents, popover.fileitemmenu > contents, popover.desktopmenu popover:not(.desktopmenu):not(.fileitemmenu) > contents, popover.fileitemmenu popover:not(.desktopmenu):not(.fileitemmenu) > contents {
  background-color: rgb(26 26 32 / 66%); color: white; border: 1px solid rgb(255 255 255 / 16%); border-radius: 18px; padding: 6px; box-shadow: 0 6px 18px rgb(0 0 0 / 28%); backdrop-filter: blur(24px); }
popover.desktopmenu > arrow, popover.fileitemmenu > arrow { background: none; border: none; }
popover.desktopmenu modelbutton, popover.fileitemmenu modelbutton { border-radius: 11px; color: white; }
popover.desktopmenu modelbutton:hover, popover.fileitemmenu modelbutton:hover, popover.desktopmenu modelbutton:selected, popover.fileitemmenu modelbutton:selected { background-color: rgb(255 255 255 / 15%); color: white; }
popover.desktopmenu modelbutton:disabled, popover.fileitemmenu modelbutton:disabled { color: rgb(255 255 255 / 40%); }
popover.desktopmenu separator, popover.fileitemmenu separator { background-color: rgb(255 255 255 / 13%); }
@media (prefers-contrast: more) {
  window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow) { --window-bg-color: @window_bg_color; backdrop-filter: none; }
  window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow).view { background-color: @view_bg_color; }
  window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow) .content-pane { background-color: @window_bg_color; }
  window.csd:not(.maximized):not(.fullscreen):not(.desktopwindow) .sidebar-pane { background-color: @sidebar_bg_color; }
  popover:not(.desktopmenu):not(.fileitemmenu) > contents { background-color: @popover_bg_color; backdrop-filter: none; }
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
