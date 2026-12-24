import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

export function label(style_class, params = {}) {
    const actor = new St.Label({style_class, ...params});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return actor;
}

export function fixed(params = {}) {
    return new St.Widget({layout_manager: new Clutter.FixedLayout(), ...params});
}

export function put(layer, actor, x, y, width = -1, height = -1) {
    actor.set_position(x, y);
    actor.set_size(width, height);
    layer.add_child(actor);
    return actor;
}

export function iconButton(style_class, icon_name, accessible_name, action) {
    const button = new St.Button({style_class, can_focus: true, accessible_name, child: new St.Icon({icon_name})});
    button.child.set_pivot_point(0.5, 0.5);
    button.connect('clicked', () => action(button));
    return button;
}

export function formatTime(us) {
    const s = Math.max(0, Math.floor(us / 1e6));
    const [h, m, sec] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, `${s % 60}`.padStart(2, '0')];
    return h ? `${h}:${`${m}`.padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export const RoundedCover = GObject.registerClass(
class DynamicIslandRoundedCover2 extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, 'uniform float radius; uniform float inset;', `
            vec2 q = abs(cogl_tex_coord0_in.xy - vec2(0.5)) - vec2(0.5 - inset - radius);
            float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
            cogl_color_out *= 1.0 - smoothstep(-0.5, 0.5, d / max(fwidth(d), 0.0001));`);
    }
});

const EdgeEffect = GObject.registerClass(
class DynamicIslandEdgeEffect extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, 'uniform float left; uniform float soft;', `
            float x = cogl_tex_coord0_in.x;
            cogl_color_out *= clamp((1.0 - x) / soft, 0.0, 1.0) * mix(1.0, clamp(x / soft, 0.0, 1.0), left);`);
    }
});

const WaveEffect = GObject.registerClass(
class DynamicIslandWaveEffect extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            'uniform vec3 la; uniform vec3 lb; uniform vec3 ca; uniform vec3 cb;', `
            vec2 p = cogl_tex_coord0_in.xy * vec2(24.0, 20.0);
            float i = clamp(floor(p.x / 4.0), 0.0, 5.0);
            float level = i < 0.5 ? la.x : i < 1.5 ? la.y : i < 2.5 ? la.z : i < 3.5 ? lb.x : i < 4.5 ? lb.y : lb.z;
            vec2 q = abs(p - vec2(i * 4.0 + 2.0, 10.0));
            q.y = max(q.y - 7.8 * level, 0.0);
            float d = length(q) - 1.4;
            float a = (1.0 - smoothstep(-0.5, 0.5, d / max(fwidth(p.y), 0.0001))) * cogl_color_in.a;
            cogl_color_out = vec4(mix(ca, cb, i / 5.0) * a, a);`);
    }
});

// Место каждой полосы частот: бас в середине, верхи по краям, как на iOS.
const ORDER = [4, 2, 0, 1, 3, 5];

// Волна из шести столбиков. Рисует один шейдер, поэтому раскладка окна не пересчитывается.
export const Wave = GObject.registerClass(
class DynamicIslandWave extends St.Widget {
    _init(params) {
        super._init({...params, width: 24, height: 20, style: 'background-color: #fff;'});
        this._levels = new Array(6).fill(0);
        this._target = new Array(6).fill(0);
        this._effect = new WaveEffect();
        this.add_effect(this._effect);
        this.setColors([153, 193, 241], [153, 193, 241]);
        this._push();
    }

    setColors(a, b) {
        this._effect.set_uniform_float('ca', 3, a.map(v => v / 255));
        this._effect.set_uniform_float('cb', 3, b.map(v => v / 255));
    }

    set levels(levels) {
        this._target = ORDER.map(i => levels[i]);
    }

    // Возвращает true, пока столбики ещё движутся.
    tick() {
        let moving = false;
        this._levels = this._levels.map((v, i) => {
            const next = v + (this._target[i] - v) * 0.45;
            if (Math.abs(next - this._target[i]) < 0.004)
                return this._target[i];
            moving = true;
            return next;
        });
        this._push();
        return moving;
    }

    _push() {
        this._effect.set_uniform_float('la', 3, this._levels.slice(0, 3));
        this._effect.set_uniform_float('lb', 3, this._levels.slice(3));
        this._effect.queue_repaint();
    }
});

export const Ring = GObject.registerClass(
class DynamicIslandRing extends St.DrawingArea {
    _init(size, params = {}) {
        super._init({...params, width: size, height: size});
        this._progress = 1;
        this._rgb = [1, 0.62, 0.04];
    }

    set color(hex) {
        this._rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
        this.queue_repaint();
    }

    // Плавно заполняется от нуля, на каждом шаге сообщая долю пути.
    fillTo(value, animate, step) {
        this._timeline?.stop();
        if (!animate) {
            this.progress = value;
            step(1);
            return;
        }
        this.progress = 0;
        step(0);
        this._timeline = new Clutter.Timeline({actor: this, duration: 900, delay: 180, progress_mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        this._timeline.connect('new-frame', timeline => {
            const share = timeline.get_progress();
            this.progress = value * share;
            step(share);
        });
        this._timeline.start();
    }

    set progress(value) {
        this._progress = Math.max(0, Math.min(1, value));
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const line = w * 0.13, r = (w - line) / 2;
        cr.setLineWidth(line);
        cr.setLineCap(1);
        cr.setSourceRGBA(...this._rgb, 0.28);
        cr.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
        cr.stroke();
        if (this._progress > 0) {
            cr.setSourceRGBA(...this._rgb, 1);
            cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * this._progress);
            cr.stroke();
        }
        cr.$dispose();
    }
});

// Название песни в свёрнутом острове. Длинное один раз проезжает целиком и замирает на начале.
export const Marquee = GObject.registerClass(
class DynamicIslandMarquee extends St.Widget {
    _init() {
        super._init({layout_manager: new Clutter.FixedLayout(), clip_to_allocation: true});
        this._labels = [0, 1].map(() => {
            const actor = new St.Label({style_class: 'dynamic-island-title'});
            this.add_child(actor);
            return actor;
        });
        // Края тают сами, поэтому фон под названием может быть любым.
        this._edges = new EdgeEffect();
        this._edges.enabled = false;
        this.add_effect(this._edges);

    }

    // Возвращает ширину, которую заняло название.
    setText(text, limit, animate) {
        if (text !== this._text) {
            this._text = text;
            this.stop();
            for (const actor of this._labels)
                actor.text = text;
            this.remove_transition('opacity');
            this.opacity = 255;
            if (animate) {
                this.opacity = 0;
                this.ease({opacity: 255, duration: 320, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            }
        }
        this._length = text ? Math.ceil(this._labels[0].get_preferred_width(-1)[1]) : 0;
        const width = Math.min(this._length, limit), height = 20;
        this.set_size(width, height);
        this._labels[1].x = this._length + 36;
        this._labels[1].visible = this._edges.enabled = this.overflows;
        this._edge(0);
        return width;
    }

    get overflows() {
        return this._length > this.width;
    }

    run() {
        this.stop();
        if (!this.overflows)
            return;
        const distance = this._labels[1].x;
        const options = {translation_x: -distance, delay: 1400, duration: distance * 28, mode: Clutter.AnimationMode.EASE_IN_OUT_SINE};
        this._labels[1].ease(options);
        this._labels[0].ease({...options, onComplete: () => this.stop()});
        this._moving = this._labels[0].connect('notify::translation-x', () => this._edge(Math.min(1, -this._labels[0].translation_x / 10)));
    }

    stop() {
        for (const actor of this._labels) {
            actor.remove_all_transitions();
            actor.translation_x = 0;
        }
        if (this._moving)
            this._labels[0].disconnect(this._moving);
        this._moving = 0;
        this._edge(0);
    }

    // Слева край тает, только пока строка едет.
    _edge(left) {
        this._edges.set_uniform_float('left', 1, [left]);
        this._edges.set_uniform_float('soft', 1, [16 / Math.max(16, this.width)]);
        this._edges.queue_repaint();
    }
});
