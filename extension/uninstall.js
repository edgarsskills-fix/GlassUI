// «Удалить приложение» в меню значка. Сначала выясняем, откуда программа взялась,
// и показываем, что именно исчезнет. Без подтверждения ничего не удаляется.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ID} from './launcher.js';

import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

// Без этого система не загрузится или останешься без рабочего стола.
const VITAL = /^(base|filesystem|glibc|systemd.*|linux.*|pacman|sudo|polkit|gdm|gnome-shell|gnome-session|gnome-settings-daemon|gnome-control-center|mutter|nautilus|networkmanager|limine.*|grub|mkinitcpio|cachyos-.*(keyring|mirrorlist|settings).*)$/;

async function run(...argv) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    launcher.setenv('LC_ALL', 'C.UTF-8', true);
    const process = launcher.spawnv(argv);
    const [out, errors] = await process.communicate_utf8_async(null, null);
    return {ok: process.get_successful(), code: process.get_if_exited() ? process.get_exit_status() : -1, out: out.trim(), errors: errors.trim()};
}

const has = program => !!GLib.find_program_in_path(program);
const megabytes = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1).replace('.', ',')} ГБ` : `${Math.max(1, Math.round(bytes / 1e6))} МБ`;

// Что придётся сделать, чтобы программа исчезла: {text, remove} или {refuse}.
export async function examine(app, removeSelf) {
    const info = app.app_info, path = info.get_filename(), name = app.get_name();
    const home = path.startsWith(`${GLib.get_user_data_dir()}/`);

    if (app.get_id() === ID) {
        return {
            text: 'Остров, меню приложений и всё стекло исчезнут, вернётся обычный вид GNOME. Папка GlassUI уйдёт в корзину.',
            remove: async () => {
                removeSelf();
                return {ok: true};
            },
        };
    }

    const flatpak = info.get_string('X-Flatpak');
    if (flatpak && has('flatpak')) {
        const place = home ? '--user' : '--system';
        return {
            text: 'Программа из Flatpak. Её личные файлы и настройки останутся.',
            remove: () => run('flatpak', 'uninstall', place, '--noninteractive', '-y', flatpak),
        };
    }

    const game = /steam:\/\/rungameid\/(\d+)/.exec(info.get_commandline() ?? '')?.[1];
    if (game) {
        return {
            text: 'Это игра из Steam. Откроется Steam и сам спросит, удалять ли её.',
            button: 'Открыть Steam',
            remove: async () => {
                Gio.AppInfo.launch_default_for_uri(`steam://uninstall/${game}`, null);
                return {ok: true, silent: true};
            },
        };
    }

    if (home) {
        return {
            text: `Значок уйдёт из меню в корзину. Файлы самой программы, если они лежат отдельно, останутся на диске.`,
            button: 'Убрать значок',
            remove: async () => {
                Gio.File.new_for_path(path).trash(null);
                return {ok: true};
            },
        };
    }

    if (!has('pacman'))
        return {refuse: 'Не получилось понять, как эта программа установлена.'};
    const owner = await run('pacman', '-Qqo', '--', path);
    if (!owner.ok)
        return {refuse: 'Эту программу ставили не через менеджер пакетов, поэтому удалить её отсюда нельзя.'};
    const [pkg] = owner.out.split('\n');
    if (VITAL.test(pkg))
        return {refuse: `«${pkg}» — часть системы. Без неё компьютер может не загрузиться или остаться без рабочего стола.`};
    const plan = await run('pacman', '-Rs', '--print', '--print-format', '%n %s', '--', pkg);
    if (!plan.ok) {
        const needed = [...new Set([...`${plan.out}\n${plan.errors}`.matchAll(/required by (\S+)/g)].map(m => m[1]))];
        return {refuse: needed.length ? `Без неё не будут работать: ${needed.slice(0, 6).join(', ')}.` : `pacman отказался: ${plan.errors.split('\n')[0]}`};
    }
    const list = plan.out.split('\n').map(line => line.split(' ')).filter(([n]) => n);
    const vital = list.find(([n]) => VITAL.test(n));
    if (vital)
        return {refuse: `Вместе с ней удалилась бы часть системы: ${vital[0]}.`};
    const others = list.map(([n]) => n).filter(n => n !== pkg);
    const size = list.reduce((sum, [, bytes]) => sum + (Number(bytes) || 0), 0);
    const shown = others.slice(0, 8).join(', ') + (others.length > 8 ? ` и ещё ${others.length - 8}` : '');
    return {
        text: `Пакет ${pkg}${size ? `, освободится ${megabytes(size)}` : ''}. ` +
            `${others.length ? `Вместе с ним уйдёт то, что больше никому не нужно: ${shown}. ` : ''}` +
            'Личные файлы и настройки останутся. Система спросит пароль.',
        remove: () => run('pkexec', 'pacman', '-Rs', '--noconfirm', '--', pkg),
        name,
    };
}

export async function askToRemove(app, removeSelf) {
    const name = app.get_name(), icon = app.icon;
    let plan;
    try {
        plan = await examine(app, removeSelf);
    } catch (e) {
        plan = {refuse: e.message};
    }
    const dialog = new ModalDialog.ModalDialog({destroyOnClose: true});
    const content = new Dialog.MessageDialogContent({
        title: plan.refuse ? `«${name}» удалить нельзя` : `Удалить «${name}»?`,
        description: plan.refuse ?? plan.text,
    });
    dialog.contentLayout.add_child(content);
    const close = {label: plan.refuse ? 'Понятно' : 'Отмена', action: () => dialog.close(), key: Clutter.KEY_Escape, default: true};
    dialog.setButtons(plan.refuse ? [close] : [close, {
        label: plan.button ?? 'Удалить',
        action: () => {
            dialog.close();
            remove(name, icon, plan).catch(logError);
        },
    }]);
    dialog.open();
    return dialog;
}

async function remove(name, icon, plan) {
    let result;
    try {
        result = await plan.remove();
    } catch (e) {
        result = {ok: false, errors: e.message};
    }
    // 126 и 127 у pkexec: пароль не ввели.
    if (result.silent || result.code === 126 || result.code === 127)
        return;
    if (result.ok)
        Main.notify(`«${name}» удалено`, plan.button ? 'Значок лежит в корзине' : 'Личные файлы и настройки остались на месте');
    else
        Main.notifyError(`«${name}» удалить не получилось`, (result.errors || result.out || '').split('\n').at(-1).slice(0, 200));
}
