import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {springy} from './controls.js';
import {Marquee, Ring, Wave, fixed, iconButton, label, put} from './widgets.js';

const {CENTER} = Clutter.ActorAlign;
const VERTICAL = Clutter.Orientation.VERTICAL;

function alignRight(actor) {
    actor.clutter_text.set({x_align: Clutter.ActorAlign.END, x_expand: true});
}

export function buildIdle(ui) {
    const layer = new St.Widget({layout_manager: new Clutter.BinLayout()});
    ui.time = label('dynamic-island-time', {x_expand: true, y_expand: true, x_align: CENTER, y_align: CENTER});
    layer.add_child(ui.time);
    return layer;
}

export function buildMusic(ui) {
    const layer = fixed();
    ui.track = put(layer, new Marquee(), 38, 8);
    ui.waveSmall = put(layer, new Wave(), 148, 8, 24, 20);
    return layer;
}

export function buildPeek(ui) {
    const layer = fixed();
    const names = put(layer, new St.BoxLayout({orientation: VERTICAL}), 56, 9, 212, 36);
    ui.peekTitle = label('dynamic-island-title');
    ui.peekArtist = label('dynamic-island-small');
    names.add_child(ui.peekTitle);
    names.add_child(ui.peekArtist);
    ui.wavePeek = put(layer, new Wave(), 280, 16, 24, 20);
    return layer;
}

export function buildLevel(ui) {
    const layer = fixed();
    ui.levelIcon = put(layer, new St.Icon({icon_size: 18, style: 'color: #fff;'}), 14, 9);
    ui.levelText = put(layer, label('dynamic-island-title', {y_align: CENTER}), 44, 9, 200, 18);
    ui.levelTrack = put(layer, new St.Widget({style_class: 'dynamic-island-track', clip_to_allocation: true}), 44, 15, 152, 6);
    ui.levelFill = new St.Widget({style_class: 'dynamic-island-fill', height: 6, width: 0});
    ui.levelTrack.add_child(ui.levelFill);
    ui.levelValue = put(layer, label('dynamic-island-value'), 204, 9, 44, 18);
    alignRight(ui.levelValue);
    return layer;
}

export function buildInfo(ui) {
    const layer = new St.BoxLayout({style: 'padding: 0 16px; spacing: 10px;'});
    ui.infoIcon = new St.Icon({icon_size: 18, y_align: CENTER});
    ui.infoTitle = label('dynamic-island-title', {x_expand: true, y_align: CENTER});
    ui.infoValue = label('dynamic-island-value', {y_align: CENTER});
    for (const actor of [ui.infoIcon, ui.infoTitle, ui.infoValue])
        layer.add_child(actor);
    return layer;
}

export function buildDevice(ui) {
    const layer = fixed();
    ui.deviceRing = put(layer, new Ring(42), 8, 8, 42, 42);
    ui.deviceIcon = put(layer, new St.Icon({icon_size: 20, style: 'color: #fff;'}), 19, 19, 20, 20);
    ui.deviceIcon.set_pivot_point(0.5, 0.5);
    ui.deviceName = put(layer, label('dynamic-island-title'), 62, 11, 156, 19);
    ui.deviceState = put(layer, label('dynamic-island-small'), 62, 31, 156, 17);
    ui.devicePercent = put(layer, label('dynamic-island-percent'), 214, 17, 78, 26);
    alignRight(ui.devicePercent);
    return layer;
}

export function buildTimer(ui) {
    const layer = fixed();
    ui.timerRing = put(layer, new Ring(22), 8, 7, 22, 22);
    ui.timerLeft = put(layer, label('dynamic-island-count'), 60, 8, 78, 20);
    alignRight(ui.timerLeft);
    return layer;
}

export function buildRecord(ui) {
    const layer = fixed();
    put(layer, new St.Widget({style_class: 'dynamic-island-dot'}), 15, 13, 10, 10);
    ui.recordTime = put(layer, label('dynamic-island-count recording'), 34, 8, 66, 20);
    put(layer, new St.Icon({icon_name: 'media-playback-stop-symbolic', icon_size: 16, style: 'color: #fff;'}), 114, 10);
    return layer;
}

export function buildNotice(ui) {
    const layer = fixed();
    ui.noticeOpen = put(layer, new St.Button({style_class: 'dynamic-island-hit', can_focus: true}), 0, 0, 400, 88);
    ui.noticeOpen.connect('clicked', () => ui.notice?.activate?.());
    ui.noticeIcon = put(layer, new St.Icon({icon_size: 40, style: 'color: #fff;'}), 20, 20);
    ui.noticeSource = put(layer, label('dynamic-island-small'), 74, 14, 270, 16);
    ui.noticeTitle = put(layer, label('dynamic-island-title'), 74, 31, 280, 19);
    ui.noticeBody = put(layer, label('dynamic-island-body'), 74, 51, 306, 36);
    ui.noticeBody.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR});
    put(layer, iconButton('dynamic-island-close', 'window-close-symbolic', 'Закрыть уведомление',
        () => ui.notice?.dismiss?.()), 362, 12, 26, 26);
    ui.noticeActions = put(layer, new St.Widget({layout_manager:
        new Clutter.BoxLayout({homogeneous: true, spacing: 8})}), 20, 94, 360, 32);
    return layer;
}

export function buildPlayer(ui, island) {
    const layer = fixed();
    const media = () => island.media;
    const raise = put(layer, new St.Button({accessible_name: 'Открыть проигрыватель', can_focus: true}), 20, 20, 64, 64);
    raise.connect('clicked', () => {
        media().player?.raise();
        island.collapse();
    });
    const names = put(layer, new St.BoxLayout({orientation: VERTICAL, style: 'spacing: 2px;'}), 98, 30, 240, 46);
    ui.title = label('dynamic-island-big-title');
    ui.artist = label('dynamic-island-dim');
    names.add_child(ui.title);
    names.add_child(ui.artist);
    ui.waveBig = put(layer, new Wave(), 356, 42, 24, 20);

    ui.elapsed = put(layer, label('dynamic-island-position'), 20, 101, 46, 18);
    ui.remaining = put(layer, label('dynamic-island-position'), 330, 101, 50, 18);
    alignRight(ui.remaining);
    ui.slider = put(layer, new Slider(0), 66, 99, 268, 20);
    ui.slider.add_style_class_name('dynamic-island-slider');
    ui.slider.accessible_name = 'Позиция в треке';
    ui.slider.connect('drag-begin', () => {
        ui.dragging = true;
    });
    ui.slider.connect('drag-end', () => {
        ui.dragging = false;
        island.seek();
    });
    ui.slider.connect('notify::value', () => {
        if (ui.settingSlider)
            return;
        island.showPosition(ui.slider.value * media().length);
        if (!ui.dragging)
            island.seek();
    });

    // Стрелки улетают в сторону перемотки, а с другой стороны прилетают новые.
    const fly = (button, side) => {
        const icon = button.child;
        icon.remove_all_transitions();
        icon.set({translation_x: 0, opacity: 255, scale_x: 1, scale_y: 1});
        icon.ease({translation_x: 15 * side, opacity: 0, scale_x: 0.6, scale_y: 0.6, duration: 120, mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                icon.translation_x = -15 * side;
                icon.ease({translation_x: 0, opacity: 255, scale_x: 1, scale_y: 1, duration: 340, mode: Clutter.AnimationMode.EASE_OUT_BACK});
            }});
    };
    put(layer, iconButton('dynamic-island-control small', 'view-grid-symbolic', 'Панель', () => island.openPage('home')), 20, 130, 44, 44);
    ui.previous = put(layer, iconButton('dynamic-island-control', 'media-seek-backward-symbolic', 'Предыдущий трек', button => {
        fly(button, -1);
        media().player?.previous();
    }), 104, 126, 52, 52);
    ui.playPause = put(layer, iconButton('dynamic-island-control big', 'media-playback-start-symbolic', 'Воспроизвести',
        () => media().player?.playPause()), 174, 126, 52, 52);
    ui.next = put(layer, iconButton('dynamic-island-control', 'media-seek-forward-symbolic', 'Следующий трек', button => {
        fly(button, 1);
        media().player?.next();
    }), 244, 126, 52, 52);
    put(layer, iconButton('dynamic-island-control small', 'audio-speakers-symbolic', 'Сменить устройство вывода',
        () => island.nextOutput()), 336, 130, 44, 44);
    for (const button of layer.get_children().filter(c => c.has_style_class_name?.('dynamic-island-control')))
        springy(button, island.root, {hover: 1.08, press: 0.8});
    return layer;
}

export function buildHome(ui, island) {
    const layer = fixed();
    ui.bigTime = put(layer, label('dynamic-island-big-time'), 22, 12, 160, 46);
    ui.date = put(layer, label('dynamic-island-dim'), 22, 56, 215, 20);
    // Заряд геймпада, мыши и наушников справа под батареей.
    ui.devices = put(layer, new St.BoxLayout({style: 'spacing: 6px;'}), 200, 56, 178, 20);
    const status = put(layer, new St.BoxLayout({style: 'spacing: 8px;'}), 200, 22, 178, 28);
    status.add_child(new St.Widget({x_expand: true}));
    ui.toPlayer = iconButton('dynamic-island-close', 'audio-x-generic-symbolic', 'К плееру', () => island.openPage('player'));
    ui.batteryIcon = new St.Icon({icon_size: 18, y_align: CENTER, style: 'color: #fff;'});
    ui.batteryText = label('dynamic-island-value', {y_align: CENTER});
    const edit = iconButton('dynamic-island-close', 'document-edit-symbolic', 'Изменить кнопки', () => island.grid.setEditing(!island.grid.editing));
    springy(edit, island.root, {hover: 1.12, press: 0.8});
    springy(ui.toPlayer, island.root, {hover: 1.12, press: 0.8});
    for (const actor of [edit, ui.toPlayer, ui.batteryIcon, ui.batteryText])
        status.add_child(actor);

    put(layer, island.grid.actor, 22, 88, 356, 44);

    ui.presets = put(layer, new St.BoxLayout({style: 'spacing: 8px;'}), 22, 148, 356, 36);
    ui.presets.add_child(new St.Icon({icon_name: 'alarm-symbolic', icon_size: 18, y_align: CENTER, style: 'color: #ff9f0a; margin-right: 4px;'}));
    for (const minutes of [5, 10, 25, 45]) {
        const chip = new St.Button({style_class: 'dynamic-island-chip', label: `${minutes} мин`, can_focus: true, x_expand: true,
            accessible_name: `Таймер на ${minutes} минут`});
        chip.connect('clicked', () => island.startTimer(minutes * 60));
        ui.presets.add_child(springy(chip, island.root));
    }
    ui.countdown = put(layer, new St.BoxLayout({style: 'spacing: 8px;'}), 22, 148, 356, 36);
    ui.homeRing = new Ring(26, {y_align: CENTER});
    ui.homeLeft = label('dynamic-island-count large', {x_expand: true, y_align: CENTER});
    const more = new St.Button({style_class: 'dynamic-island-chip', label: '+1 мин', can_focus: true, accessible_name: 'Добавить минуту'});
    more.connect('clicked', () => island.changeTimer(t => t.add(60)));
    ui.timerPause = iconButton('dynamic-island-chip icon', 'media-playback-pause-symbolic', 'Пауза таймера', () => island.changeTimer(t => t.toggle()));
    const stop = iconButton('dynamic-island-chip icon', 'window-close-symbolic', 'Отменить таймер', () => island.changeTimer(t => t.stop()));
    for (const actor of [ui.homeRing, ui.homeLeft, more, ui.timerPause, stop])
        ui.countdown.add_child(actor);
    for (const button of [more, ui.timerPause, stop])
        springy(button, island.root);

    const editRow = put(layer, new St.BoxLayout({style: 'spacing: 8px;'}), 22, 148, 356, 36);
    for (const [text, style, action] of [
        ['Добавить кнопку', '', () => {
            island.collapse();
            island.openPreferences();
        }],
        ['Готово', ' accent', () => island.grid.setEditing(false)],
    ]) {
        const chip = new St.Button({style_class: `dynamic-island-chip${style}`, label: text, can_focus: true, x_expand: true, accessible_name: text});
        chip.connect('clicked', action);
        editRow.add_child(springy(chip, island.root));
    }
    ui.rows = {presets: ui.presets, countdown: ui.countdown, edit: editRow};
    for (const row of Object.values(ui.rows))
        row.hide();
    return layer;
}
