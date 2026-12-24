//! Слушает то, что играет на текущем устройстве вывода, и 60 раз в секунду печатает
//! шесть уровней от 0 до 100: от баса к верхам. Звук никуда не пишется и не отправляется.
//! `--stdin` читает f32 моно 24 кГц со входа, это нужно для проверки.
use std::f32::consts::PI;
use std::ffi::{c_char, c_int, c_ulong, c_void, CString};
use std::io::{self, Read, Write};
use std::ptr::null;

const RATE: u32 = 24_000;
const CHUNK: usize = 400;
const N: usize = 1024;
const BANDS: usize = 6;
const EDGES: [f32; BANDS + 1] = [45., 130., 300., 700., 1600., 4000., 10_000.];

#[repr(C)]
struct SampleSpec { format: c_int, rate: u32, channels: u8 }
#[repr(C)]
struct BufferAttr { maxlength: u32, tlength: u32, prebuf: u32, minreq: u32, fragsize: u32 }

#[link(name = "pulse-simple")]
extern "C" {
    fn pa_simple_new(server: *const c_char, name: *const c_char, dir: c_int, dev: *const c_char, stream: *const c_char,
        spec: *const SampleSpec, map: *const c_void, attr: *const BufferAttr, error: *mut c_int) -> *mut c_void;
    fn pa_simple_read(s: *mut c_void, data: *mut c_void, bytes: usize, error: *mut c_int) -> c_int;
}
extern "C" { fn prctl(option: c_int, arg: c_ulong, ...) -> c_int; }

enum Source { Pulse(*mut c_void), Stdin }

impl Source {
    fn pulse() -> Option<Self> {
        let name = CString::new("Dynamic Island").unwrap();
        let device = CString::new("@DEFAULT_MONITOR@").unwrap();
        let stream = CString::new("Ритм музыки").unwrap();
        let spec = SampleSpec { format: 5, rate: RATE, channels: 1 }; // PA_SAMPLE_FLOAT32LE
        let max = u32::MAX;
        let attr = BufferAttr { maxlength: max, tlength: max, prebuf: max, minreq: max, fragsize: (CHUNK * 4) as u32 };
        let mut error = 0;
        // SAFETY: все указатели живут до конца вызова, 2 = PA_STREAM_RECORD.
        let s = unsafe { pa_simple_new(null(), name.as_ptr(), 2, device.as_ptr(), stream.as_ptr(), &spec, null(), &attr, &mut error) };
        (!s.is_null()).then_some(Source::Pulse(s))
    }

    fn read(&mut self, out: &mut [f32; CHUNK]) -> bool {
        let mut bytes = [0u8; CHUNK * 4];
        let ok = match self {
            // SAFETY: буфер ровно той длины, что передана.
            Source::Pulse(s) => unsafe { pa_simple_read(*s, bytes.as_mut_ptr().cast(), bytes.len(), &mut 0) >= 0 },
            Source::Stdin => io::stdin().read_exact(&mut bytes).is_ok(),
        };
        for (v, b) in out.iter_mut().zip(bytes.chunks_exact(4)) {
            *v = f32::from_le_bytes([b[0], b[1], b[2], b[3]]);
        }
        ok
    }
}

fn fft(re: &mut [f32; N], im: &mut [f32; N], twiddle: &[(f32, f32)]) {
    let mut j = 0;
    for i in 1..N {
        let mut bit = N >> 1;
        while j & bit != 0 { j ^= bit; bit >>= 1; }
        j ^= bit;
        if i < j { re.swap(i, j); im.swap(i, j); }
    }
    let mut len = 2;
    while len <= N {
        for start in (0..N).step_by(len) {
            for k in 0..len / 2 {
                let (c, s) = twiddle[k * (N / len)];
                let (a, b) = (start + k, start + k + len / 2);
                let (x, y) = (re[b] * c - im[b] * s, re[b] * s + im[b] * c);
                re[b] = re[a] - x; im[b] = im[a] - y;
                re[a] += x; im[a] += y;
            }
        }
        len <<= 1;
    }
}

fn main() {
    // Если оболочка закрылась, уходим вместе с ней: 1 = PR_SET_PDEATHSIG, 15 = SIGTERM.
    unsafe { prctl(1, 15 as c_ulong) };
    let mut source = if std::env::args().any(|a| a == "--stdin") { Source::Stdin } else {
        match Source::pulse() { Some(s) => s, None => { eprintln!("нет звукового сервера"); std::process::exit(1) } }
    };
    let window: Vec<f32> = (0..N).map(|i| 0.5 - 0.5 * (2. * PI * i as f32 / N as f32).cos()).collect();
    let twiddle: Vec<(f32, f32)> = (0..N / 2).map(|i| { let a = -2. * PI * i as f32 / N as f32; (a.cos(), a.sin()) }).collect();
    let mut ring = [0f32; N];
    let mut chunk = [0f32; CHUNK];
    let (mut peak, mut level) = ([0f32; BANDS], [0f32; BANDS]);
    let mut last = [u8::MAX; BANDS];
    let mut out = io::stdout().lock();

    while source.read(&mut chunk) {
        ring.copy_within(CHUNK.., 0);
        ring[N - CHUNK..].copy_from_slice(&chunk);
        let loud = (chunk.iter().map(|v| v * v).sum::<f32>() / CHUNK as f32).sqrt() > 2e-4;
        let mut power = [0f32; BANDS];
        if loud {
            let (mut re, mut im) = ([0f32; N], [0f32; N]);
            for i in 0..N { re[i] = ring[i] * window[i]; }
            fft(&mut re, &mut im, &twiddle);
            let hz = RATE as f32 / N as f32;
            for b in 0..BANDS {
                let (from, to) = ((EDGES[b] / hz).round() as usize, (EDGES[b + 1] / hz).round() as usize);
                let sum: f32 = (from..to).map(|i| re[i] * re[i] + im[i] * im[i]).sum();
                // Верхи тише баса по природе, поэтому поднимаем их.
                power[b] = sum.sqrt() * (EDGES[b] / EDGES[0]).powf(0.35);
            }
        }
        // Громкость подстраивается сама: и тихая, и громкая музыка двигает полоски на всю высоту.
        let top = peak.iter().cloned().fold(0., f32::max);
        for b in 0..BANDS {
            peak[b] = power[b].max(peak[b] * 0.9975);
            let reference = peak[b].max(top * 0.12).max(0.02);
            let want = (power[b] / reference).min(1.).powf(0.8);
            level[b] += (want - level[b]) * if want > level[b] { 0.55 } else { 0.16 };
        }
        let now = level.map(|v| (v * 100.).round() as u8);
        if now != last {
            last = now;
            let line = now.map(|v| v.to_string()).join(" ");
            if writeln!(out, "{line}").and_then(|_| out.flush()).is_err() { return; }
        }
    }
}
