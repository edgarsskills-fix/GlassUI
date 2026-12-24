// Матовое стекло, общее для острова, панели и всех меню: кусок экрана за фигурой уменьшается вчетверо,
// размывается и рисуется под ней. Скругления считаются в шейдере.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Mtk from 'gi://Mtk';

const DOWN = 4;
// Поле вокруг острова, откуда размытие берёт соседние цвета, в точках экрана.
const PAD = 24;
// Как часто заново размывать движущийся фон, в микросекундах. Сам остров рисуется
// с частотой экрана, а у размытого пятна за ним 20 или 30 кадров глаз не отличит.
const FRESH = {calm: 48000, lively: 31000};
// Мелкие перемены под стеклом догоняем с небольшой задержкой, миллисекунды.
const CATCH_UP = 60;

const SAMPLE = 'uniform vec2 dir; uniform vec4 lim;';
const at = (offset, weight) => `cogl_texel += texture2D(cogl_sampler, clamp(cogl_tex_coord.st + (${offset}), lim.xy, lim.zw)) * ${weight};`;
// Квадрат 4x4 точки за четыре чтения.
const SHRINK = `cogl_texel = vec4(0.0);
    ${[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, y]) => at(`dir * vec2(${x}.0, ${y}.0)`, '0.25')).join('\n')}`;
// Гауссово размытие, соседние точки читаются парами.
const SOFTEN = `cogl_texel = vec4(0.0);
    ${at('vec2(0.0)', '0.1330')}
    ${[[1.4784, 0.2330], [3.4500, 0.1395], [5.4222, 0.0611]].map(([o, w]) =>
        `${at(`dir * ${o}`, w)} ${at(`-dir * ${o}`, w)}`).join('\n')}`;

const SHAPE = `
uniform vec4 map; uniform vec4 lim; uniform vec4 body; uniform vec4 drop; uniform vec3 look; uniform float fade;
float glass_distance(vec2 p) {
    vec2 q = abs(p - body.xy) - body.zw + look.x;
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - look.x;
    if (drop.z > 0.0) {
        float e = length(p - drop.xy) - drop.z;
        float k = max(drop.w, 0.01);
        float t = max(k - abs(d - e), 0.0) / k;
        d = min(d, e) - t * t * k * 0.25;
    }
    return d;
}`;
const GLASS = `
    vec2 uv = cogl_tex_coord0_in.st;
    float d = glass_distance(uv * map.xy + map.zw);
    vec3 c = texture2D(cogl_sampler0, clamp(uv, lim.xy, lim.zw)).rgb;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    // Цвета сочнее, а светлое прижато, чтобы белый текст читался над любым окном.
    c = max(mix(vec3(l), c, 1.6), 0.0) * 0.40 / (0.40 + l);
    c = mix(c, vec3(0.030, 0.030, 0.036), look.z);
    // Тонкий блик по краю, сверху ярче.
    float y = clamp((uv.y * map.y + map.w - body.y) / body.w * 0.5 + 0.5, 0.0, 1.0);
    float rim = 1.0 - smoothstep(0.0, 1.3, abs(d + 0.7));
    c += rim * mix(0.17, 0.055, y) + 0.018 * (1.0 - y);
    // Лёгкий шум прячет ступеньки на плавных переходах.
    c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
    float a = clamp(0.5 - d / look.y, 0.0, 1.0) * fade;
    cogl_color_out = vec4(clamp(c, 0.0, 1.0) * a, a);`;

// Меняет число в шейдере, только если оно правда другое: лишняя запись заставляет
// видеодрайвер заново собирать состояние.
class Uniforms {
    constructor(pipeline, names) {
        this._pipeline = pipeline;
        this._at = Object.fromEntries(names.map(name => [name, pipeline.get_uniform_location(name)]));
        this._now = {};
    }

    set(name, values) {
        if (this._now[name]?.every((v, i) => v === values[i]))
            return;
        this._now[name] = values;
        this._pipeline.set_uniform_float(this._at[name], values.length, 1, values);
    }
}

// Сниппеты общие для всех стёкол: тогда видеодрайвер собирает шейдер один раз,
// и меню открывается без заминки.
const snippets = new Map();
function snippetFor(hook, declarations, code) {
    if (!snippets.has(code)) {
        const snippet = Cogl.Snippet.new(hook, declarations, null);
        snippet.set_replace(code);
        snippets.set(code, snippet);
    }
    return snippets.get(code);
}

function layerPipeline(context, texture, code) {
    const pipeline = Cogl.Pipeline.new(context);
    pipeline.set_layer_texture(0, texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    if (code) {
        pipeline.add_layer_snippet(0, snippetFor(Cogl.SnippetHook.TEXTURE_LOOKUP, SAMPLE, code));
        pipeline.set_blend('RGBA = ADD (SRC_COLOR, 0)');
    }
    return pipeline;
}

export const Glass = GObject.registerClass({
    Signals: {'failed': {}},
}, class GlassUISurface extends Clutter.Actor {
    _init() {
        super._init({reactive: false, visible: false});
        this._shape = {body: [0, 0, 1, 1], radius: 1, drop: [0, 0, 0, 0]};
        this._veil = 0.2;
        this._fade = 1;
        this._last = 0;
        this.fresh = FRESH.calm;
        this.catchUp = CATCH_UP;
        this._grabs = 0;
        this.connect('destroy', () => {
            this._cancel();
            this._drop();
        });
    }

    get broken() {
        return !!this._broken;
    }

    // Где экран и во сколько раз его точки крупнее настоящих пикселей.
    setMonitor(monitor, scale) {
        const same = this._monitor && this._scale === scale && ['x', 'y', 'width', 'height'].every(k => this._monitor[k] === monitor[k]);
        if (same)
            return;
        this._monitor = {x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height};
        this._scale = scale;
        this._drop();
        this.queue_redraw();
    }

    // 0 — почти чёрный остров, 1 — самый прозрачный.
    set clarity(value) {
        this._veil = 0.8 - 0.8 * Math.max(0, Math.min(1, value));
        this.queue_redraw();
    }

    // Раскрытый остров большой, а в обзоре фон едет быстро: там размываем чаще.
    set lively(value) {
        this.fresh = value ? FRESH.lively : FRESH.calm;
    }

    // Под островом окно: мелкие перемены там приходят кусочками, их надо догонять.
    set busy(value) {
        this._busy = value;
        this.queue_redraw();
    }

    // Прямоугольник острова и пузырёк в координатах родителя.
    setShape(body, radius, drop) {
        const right = Math.max(body.x + body.width, drop ? drop.x + drop.r : 0);
        const x = Math.floor(body.x) - 1, y = Math.floor(body.y) - 1;
        const width = Math.ceil(right) + 1 - x, height = Math.ceil(body.y + body.height) + 1 - y;
        if (x !== this.x || y !== this.y)
            this.set_position(x, y);
        if (width !== this.width || height !== this.height)
            this.set_size(width, height);
        this._shape = {
            body: [body.x - x + body.width / 2, body.y - y + body.height / 2, body.width / 2, body.height / 2],
            radius: Math.min(radius, body.height / 2, body.width / 2),
            drop: drop ? [drop.x - x, drop.y - y, drop.r, drop.pull] : [0, 0, 0, 0],
        };
        this.queue_redraw();
    }

    // Рисуем мимо обычной прозрачности Clutter, поэтому проявление считаем сами.
    set fade(value) {
        this._fade = Math.max(0, Math.min(1, value));
        this.queue_redraw();
    }

    // Самый большой размер, до которого стекло дорастёт. По нему берётся память видеокарты.
    set limit(size) {
        if (this._limit?.[0] === size[0] && this._limit?.[1] === size[1]) {
            this._area = null;
            return;
        }
        this._limit = size;
        this._drop();
    }

    // Полоса у края экрана: блик нужен только сверху, поэтому остальные края уводим за её пределы.
    setBar(width, height) {
        if (width !== this.width || height !== this.height) {
            this._drop();
            this.set_size(width, height);
        }
        this._shape = {body: [width / 2, height / 2 + 4, width / 2 + 8, height / 2 + 4], radius: 0, drop: [0, 0, 0, 0]};
        this.queue_redraw();
    }

    _drop() {
        this._gpu = null;
        this._area = null;
    }

    _cancel() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    _again(ms) {
        this._timer ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timer = 0;
            this.queue_redraw();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Память видеокарты берём один раз под самый большой остров.
    _prepare() {
        const context = this.get_context().get_backend().get_cogl_context();
        const [w, h] = this._limit ?? [this.width, this.height];
        const width = Math.ceil((w + 2 * PAD) * this._scale) + DOWN, height = Math.ceil((h + 2 * PAD) * this._scale) + DOWN;
        const small = [Math.ceil(width / DOWN), Math.ceil(height / DOWN)];
        const target = (w, h) => {
            const texture = Cogl.Texture2D.new_with_size(context, w, h);
            const buffer = Cogl.Offscreen.new_with_texture(texture);
            buffer.allocate();
            buffer.orthographic(0, 0, w, h, -1, 1);
            return {texture, buffer, w, h};
        };
        const full = target(width, height), a = target(...small), b = target(...small);
        const pass = (from, to, code) => {
            const pipeline = layerPipeline(context, from.texture, code);
            return {from, to, pipeline, uniforms: new Uniforms(pipeline, ['dir', 'lim'])};
        };
        const glass = layerPipeline(context, a.texture, null);
        glass.add_snippet(snippetFor(Cogl.SnippetHook.FRAGMENT, SHAPE, GLASS));
        const uniforms = new Uniforms(glass, ['map', 'lim', 'body', 'drop', 'look', 'fade']);
        this._gpu = {full, a, b, shrink: pass(full, a, SHRINK), across: pass(a, b, SOFTEN), along: pass(b, a, SOFTEN), glass, uniforms};
    }

    // Один проход: w и h — занятая часть картинки, остальное в ней осталось от прошлых размеров.
    _run({from, to, pipeline, uniforms}, step, [fw, fh], [w, h]) {
        uniforms.set('dir', step);
        uniforms.set('lim', [0.5 / from.w, 0.5 / from.h, (fw - 0.5) / from.w, (fh - 0.5) / from.h]);
        to.buffer.draw_textured_rectangle(pipeline, 0, 0, w, h, 0, 0, fw / from.w, fh / from.h);
        // Проходы идут по кругу между двумя картинками, поэтому каждый отдаём видеокарте сразу.
        to.buffer.flush();
    }

    _grab(screen, x, y) {
        const {full, a, b, shrink, across, along} = this._gpu;
        const s = this._scale, m = this._monitor;
        const left = Math.max(0, Math.floor((x - m.x - PAD) * s)), top = Math.max(0, Math.floor((y - m.y - PAD) * s));
        const fit = (length, limit) => Math.max(DOWN, Math.floor(limit / DOWN) * DOWN);
        let w = Math.ceil(((x - m.x + this.width + PAD) * s - left) / DOWN) * DOWN;
        let h = Math.ceil(((y - m.y + this.height + PAD) * s - top) / DOWN) * DOWN;
        w = Math.min(w, fit(w, Math.min(full.w, screen.get_width() - left)));
        h = Math.min(h, fit(h, Math.min(full.h, screen.get_height() - top)));
        if (!screen.blit(full.buffer, left, top, 0, 0, w, h))
            throw new Error('экран не копируется');
        const small = [w / DOWN, h / DOWN];
        this._run(shrink, [1 / full.w, 1 / full.h], [w, h], small);
        this._run(across, [1 / a.w, 0], small, small);
        this._run(along, [0, 1 / b.h], small, small);
        this._area = {x: left / s + m.x, y: top / s + m.y, width: w / s, height: h / s, small};
        this._last = GLib.get_monotonic_time();
        this._grabs++;
    }

    vfunc_paint(paintContext) {
        if (this._broken || !this._monitor)
            return;
        try {
            this._draw(paintContext);
        } catch (e) {
            // Лучше обычная чёрная подложка, чем дыра на экране.
            this._broken = true;
            console.error(`GlassUI: стекло отключено: ${e.message}\n${e.stack}`);
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this.emit('failed');
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _draw(paintContext) {
        if (!this._gpu)
            this._prepare();
        const screen = paintContext.get_framebuffer();
        const [x, y] = this.get_transformed_position();
        const {width, height} = this;
        const m = this._monitor, s = this._scale;
        const own = Math.abs(screen.get_width() - m.width * s) < 2 && Math.abs(screen.get_height() - m.height * s) < 2;
        const old = this._area;
        // У края экрана картинка короче на пару точек: она кратна четырём.
        const slack = DOWN / s + 0.5;
        const missing = !old || x < old.x - 0.5 && old.x > m.x || y < old.y - 0.5 && old.y > m.y ||
            x + width > old.x + old.width + slack || y + height > old.y + old.height + slack;
        if (own) {
            // Брать фон можно, только когда под островом всё перерисовано: иначе в стекло попадёт сам остров.
            const clip = paintContext.get_redraw_clip();
            const top = Math.max(y, m.y);
            const whole = !clip || clip.contains_rectangle(new Mtk.Rectangle({x: Math.round(x), y: Math.round(top),
                width: Math.round(width), height: Math.max(1, Math.round(y + height - top))})) === Mtk.RegionOverlap.IN;
            const age = GLib.get_monotonic_time() - this._last;
            if (whole && (missing || age >= this.fresh)) {
                this._cancel();
                this._grab(screen, x, y);
            } else if (whole) {
                this._again(Math.ceil((this.fresh - age) / 1000) + 1);
            } else if (missing) {
                this._again(1);
            } else if (this._busy) {
                this._again(this.catchUp);
            }
        }
        const area = this._area;
        if (!area)
            return;
        const {glass, uniforms, a} = this._gpu;
        const {body, radius, drop} = this._shape;
        // Точек экрана на всю ширину и высоту уменьшенной картинки.
        const kx = a.w * DOWN / s, ky = a.h * DOWN / s;
        uniforms.set('map', [kx, ky, area.x - x, area.y - y]);
        uniforms.set('lim', [0.5 / a.w, 0.5 / a.h, (area.small[0] - 0.5) / a.w, (area.small[1] - 0.5) / a.h]);
        uniforms.set('body', body);
        uniforms.set('drop', drop);
        uniforms.set('fade', [this._fade]);
        uniforms.set('look', [radius, 1 / s, this._veil]);
        screen.draw_textured_rectangle(glass, 0, 0, width, height,
            (x - area.x) / kx, (y - area.y) / ky, (x - area.x + width) / kx, (y - area.y + height) / ky);
    }
});
