// Готовые кнопки. Файл общий для острова и окна настроек, поэтому здесь только данные.
// motion: как двигается значок при нажатии, color: чем заливается включённая кнопка.
export const CATALOG = {
    dnd: {name: 'Не беспокоить', icon: 'preferences-system-notifications-symbolic', iconOn: 'notifications-disabled-symbolic', color: '#5e5ce6', motion: 'swing'},
    mic: {name: 'Выключить микрофон', icon: 'audio-input-microphone-symbolic', iconOn: 'microphone-disabled-symbolic', color: '#ff453a', motion: 'pop'},
    mute: {name: 'Выключить звук', icon: 'audio-volume-high-symbolic', iconOn: 'audio-volume-muted-symbolic', color: '#ff453a', motion: 'pop'},
    dark: {name: 'Тёмная тема', icon: 'dark-mode-symbolic', color: '#ffffff', ink: '#000000', motion: 'turn'},
    night: {name: 'Ночной свет', icon: 'night-light-symbolic', color: '#ff9f0a', motion: 'orbit'},
    screenshot: {name: 'Снимок экрана', icon: 'camera-photo-symbolic', color: '#ffffff', ink: '#000000', motion: 'shutter'},
    record: {name: 'Запись экрана', icon: 'media-record-symbolic', iconOn: 'media-playback-stop-symbolic', color: '#ff453a', motion: 'pop'},
    wifi: {name: 'Wi-Fi', icon: 'network-wireless-symbolic', color: '#0a84ff', motion: 'pop'},
    bluetooth: {name: 'Bluetooth', icon: 'bluetooth-active-symbolic', color: '#0a84ff', motion: 'swing'},
    performance: {name: 'Полная мощность', icon: 'power-profile-performance-symbolic', color: '#ff375f', motion: 'orbit'},
    awake: {name: 'Не засыпать', icon: 'view-reveal-symbolic', color: '#30d158', motion: 'pop'},
    lock: {name: 'Заблокировать', icon: 'system-lock-screen-symbolic', color: '#8e8e93', motion: 'bounce'},
};

export const LIMIT = 12;
export const COLORS = ['#0a84ff', '#5e5ce6', '#bf5af2', '#ff375f', '#ff453a', '#ff9f0a', '#30d158', '#8e8e93'];
export const ICONS = ['system-run', 'utilities-terminal', 'web-browser', 'folder', 'input-gaming', 'applications-games',
    'accessories-calculator', 'mail-unread', 'starred', 'user-home', 'insert-link', 'view-refresh', 'weather-clear',
    'applications-system'].map(name => `${name}-symbolic`);

// Запись кнопки: «dnd», «app:org.gnome.Nautilus.desktop» или JSON {name, command, icon, color}.
export function parse(entry) {
    if (entry in CATALOG)
        return {kind: 'builtin', id: entry, ...CATALOG[entry]};
    if (entry.startsWith('app:'))
        return {kind: 'app', id: entry.slice(4), color: '#8e8e93', motion: 'bounce'};
    try {
        const {name, command, icon, color} = JSON.parse(entry);
        if (typeof name === 'string' && typeof command === 'string' && command) {
            return {kind: 'command', name, command, icon: icon || ICONS[0],
                color: COLORS.includes(color) ? color : COLORS[0], motion: 'bounce'};
        }
    } catch {
        // Испорченная запись: такой кнопки просто не будет.
    }
    return null;
}
