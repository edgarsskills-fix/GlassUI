import Clutter from 'gi://Clutter';

const STEP = 1 / 500;

// Набор пружин с общим таймером. Цель можно менять на ходу: скорость сохраняется,
// поэтому прерванная анимация продолжается без рывка. В покое кадры не рисуются.
export class Springs {
    constructor(actor, paint) {
        this._paint = paint;
        this._springs = new Map();
        this._timeline = new Clutter.Timeline({actor, duration: 1000, repeat_count: -1});
        this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta()));
    }

    add(name, value, {stiffness = 300, damping = 25, epsilon = 0.02} = {}) {
        this._springs.set(name, {value, target: value, velocity: 0, stiffness, damping, epsilon});
    }

    get(name) {
        return this._springs.get(name).value;
    }

    get running() {
        return this._timeline.is_playing();
    }

    // Толчок: пружина качнётся и вернётся.
    kick(name, velocity) {
        if (!this._timeline)
            return;
        this._springs.get(name).velocity += velocity;
        if (!this.running)
            this._timeline.start();
    }

    tune(name, options) {
        Object.assign(this._springs.get(name) ?? {}, options);
    }

    to(targets, animate, options = {}) {
        if (!this._timeline)
            return;
        let moving = false;
        for (const [name, target] of Object.entries(targets)) {
            const s = this._springs.get(name);
            Object.assign(s, options[name]);
            s.target = target;
            if (!animate) {
                s.value = target;
                s.velocity = 0;
            } else if (s.value !== target || s.velocity !== 0) {
                moving = true;
            }
        }
        if (!animate) {
            this._timeline.stop();
            this._paint();
        } else if (moving && !this.running) {
            this._timeline.start();
        }
    }

    _tick(ms) {
        // После долгой паузы кадра не прыгаем далеко вперёд.
        const time = Math.min(ms, 40) / 1000;
        if (time <= 0)
            return;
        const steps = Math.ceil(time / STEP);
        const dt = time / steps;
        let moving = false;
        for (const s of this._springs.values()) {
            for (let i = 0; i < steps; i++) {
                s.velocity += (s.stiffness * (s.target - s.value) - s.damping * s.velocity) * dt;
                s.value += s.velocity * dt;
            }
            if (Math.abs(s.value - s.target) < s.epsilon && Math.abs(s.velocity) < s.epsilon * 20) {
                s.value = s.target;
                s.velocity = 0;
            } else {
                moving = true;
            }
        }
        if (!moving)
            this._timeline.stop();
        this._paint();
    }

    destroy() {
        this._timeline?.stop();
        this._timeline = null;
        this._springs.clear();
    }
}
