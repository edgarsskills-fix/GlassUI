// Значок GlassUI в меню приложений: открывает окно настроек.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const ID = 'io.github.edgarsskills_fix.GlassUI.desktop';
const PATH = () => `${GLib.get_user_data_dir()}/applications/${ID}`;

export function addLauncher(extension) {
    const text = `[Desktop Entry]
Type=Application
Name=GlassUI
Comment=Остров, меню приложений, панель и стекло: настройки оболочки
Comment[en]=Settings of the GlassUI shell
Exec=gnome-extensions prefs ${extension.uuid}
Icon=${extension.path}/icon.svg
Terminal=false
StartupNotify=false
Categories=Settings;GNOME;GTK;
Keywords=glass;island;остров;стекло;панель;меню;настройки;
`;
    try {
        const file = Gio.File.new_for_path(PATH());
        if (file.query_exists(null) && new TextDecoder().decode(file.load_contents(null)[1]) === text)
            return;
        GLib.mkdir_with_parents(GLib.path_get_dirname(PATH()), 0o755);
        file.replace_contents(new TextEncoder().encode(text), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    } catch (e) {
        console.warn(`GlassUI: значок не записан: ${e.message}`);
    }
}

export function removeLauncher() {
    GLib.unlink(PATH());
}
