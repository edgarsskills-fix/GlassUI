import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Запускает помощника только пока волна видна. Он отдаёт шесть уровней строкой «12 40 …».
export class Spectrum {
    constructor(path) {
        this.command = [path];
        this.levels = null;
        this._failed = false;
    }

    get running() {
        return !!this._process;
    }

    start() {
        if (this._process || this._failed)
            return;
        try {
            this._process = Gio.Subprocess.new(this.command,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch {
            // Помощник не собран: рисуем волну по формуле.
            this._failed = true;
            return;
        }
        this._cancellable = new Gio.Cancellable();
        this._read(new Gio.DataInputStream({base_stream: this._process.get_stdout_pipe()}), this._cancellable);
    }

    _read(stream, cancellable) {
        stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (_s, res) => {
            let line;
            try {
                [line] = stream.read_line_finish_utf8(res);
            } catch {
                return;
            }
            if (cancellable.is_cancelled())
                return;
            if (line === null) {
                this._failed = this.levels === null;
                this._process = null;
                return;
            }
            const levels = line.split(' ').map(v => Number(v) / 100);
            if (levels.length === 6)
                this.levels = levels;
            this._read(stream, cancellable);
        });
    }

    // Уровни в эту секунду. Без помощника волна двигается по формуле.
    at(time) {
        if (!this._failed)
            return this.levels ?? [0, 0, 0, 0, 0, 0];
        return [0, 1, 2, 3, 4, 5].map(i =>
            0.15 + 0.75 * Math.abs(Math.sin(time * (3.1 + i * 0.6) + i * 1.9) * Math.cos(time * (1.7 + i * 0.3) + i)));
    }

    stop() {
        this._cancellable?.cancel();
        this._process?.force_exit();
        this._process = this._cancellable = null;
        this.levels = null;
        this._failed = false;
    }
}
