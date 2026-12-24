import GLib from 'gi://GLib';

const now = () => Math.floor(GLib.get_real_time() / 1e6);

// Таймер хранится в настройках: блокировка экрана выключает расширения, а отсчёт продолжается.
export class Timer {
    constructor(settings) {
        this._settings = settings;
    }

    get _end() {
        return Number(this._settings.get_int64('timer-end'));
    }

    get total() {
        return this._settings.get_int('timer-total');
    }

    get active() {
        return this.total > 0;
    }

    get paused() {
        return this.active && this._settings.get_int('timer-left') > 0;
    }

    get left() {
        return this.paused ? this._settings.get_int('timer-left') : Math.max(0, this._end - now());
    }

    get expired() {
        return this.active && !this.paused && this.left === 0;
    }

    _save(end, total, left) {
        this._settings.set_int64('timer-end', end);
        this._settings.set_int('timer-left', left);
        this._settings.set_int('timer-total', total);
    }

    start(seconds) {
        this._save(now() + seconds, seconds, 0);
    }

    add(seconds) {
        const left = this.left + seconds, total = Math.max(this.total, left);
        if (this.paused)
            this._save(0, total, left);
        else
            this._save(now() + left, total, 0);
    }

    toggle() {
        if (this.paused)
            this._save(now() + this.left, this.total, 0);
        else
            this._save(0, this.total, Math.max(1, this.left));
    }

    stop() {
        this._save(0, 0, 0);
    }
}
