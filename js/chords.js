// Chord and key detection: chroma features + major/minor triad templates + Viterbi smoothing.
// Pure functions, no DOM. Input is mono audio at 11025 Hz (see SR).
import { fft, getHannWindow } from "../vendor/demucs/fft.js";

export const SR = 11025;
const FFT = 8192;            // ~0.74 s window: enough resolution to separate low notes
const HOP = 1024;            // ~93 ms between frames
const FMIN = 60, FMAX = 2000;
const BASS_MAX = 260;

const SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
// Keys whose signatures use flats (major roots; minor keys use their relative major).
const FLAT_MAJORS = new Set([5, 10, 3, 8, 1, 6]); // F Bb Eb Ab Db Gb

// Krumhansl–Kessler key profiles.
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** Note name for a pitch class, spelled with flats or sharps to suit the key. */
export function noteName(pc, useFlats) {
  pc = ((pc % 12) + 12) % 12;
  return (useFlats ? FLAT : SHARP)[pc];
}

const SUFFIX = { maj: "", min: "m", "7": "7", maj7: "maj7", min7: "m7", sus4: "sus4", sus2: "sus2", dim: "dim", add9: "add9", madd9: "m(add9)", "9": "9", m9: "m9" };
/** Interval set of a chord quality (from its root). */
export const QUALITY = { maj: [0, 4, 7], min: [0, 3, 7], "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10], sus4: [0, 5, 7], sus2: [0, 2, 7], dim: [0, 3, 6], add9: [0, 4, 7, 14], madd9: [0, 3, 7, 14], "9": [0, 4, 7, 10, 14], m9: [0, 3, 7, 10, 14] };
const MINORISH = new Set(["min", "min7", "madd9", "m9"]);
/** Quality of a chord, also for older saves that only had { minor }. */
export const qualityOf = (c) => c.q || (c.minor ? "min" : "maj");
/** Notes of a chord as pitch classes from 0, e.g. [0, 4, 7, 10] for a 7th; `simple` keeps the plain triad. */
export function chordIntervals(c, simple = false) {
  const q = qualityOf(c);
  if (simple) return q === "dim" ? QUALITY.dim : MINORISH.has(q) ? QUALITY.min : QUALITY.maj;
  return QUALITY[q] || QUALITY.maj;
}

/** "Am", "G7", "C/E", "N.C.", transposed by `shift` semitones. `simple` gives plain major/minor (no 7ths, sus or bass note). */
export function chordName(chord, shift = 0, useFlats = false, simple = false) {
  if (!chord || chord.root < 0) return "N.C.";
  const q = qualityOf(chord);
  const sfx = simple ? (MINORISH.has(q) || q === "dim" ? "m" : "") : SUFFIX[q] ?? "";
  const slash = !simple && chord.bass ? "/" + noteName(chord.root + chord.bass + shift, useFlats) : "";
  return noteName(chord.root + shift, useFlats) + sfx + slash;
}

/** Whether a key (after transposition) reads better with flats. */
export function keyUsesFlats(key, shift = 0) {
  if (!key) return false;
  const majorRoot = (((key.root + shift + (key.minor ? 3 : 0)) % 12) + 12) % 12;
  return FLAT_MAJORS.has(majorRoot);
}

export function keyName(key, shift = 0) {
  if (!key) return "";
  return `${noteName(key.root + shift, keyUsesFlats(key, shift))} ${key.minor ? "minor" : "major"}`;
}

function chroma(signal) {
  const n = Math.max(0, Math.floor((signal.length - FFT) / HOP) + 1);
  const win = getHannWindow(FFT);
  const frame = new Float32Array(FFT), re = new Float32Array(FFT), im = new Float32Array(FFT);

  // Precompute bin -> pitch class, with a weight that tapers at the band edges.
  const bins = [];
  for (let k = 1; k < FFT / 2; k++) {
    const f = (k * SR) / FFT;
    if (f < FMIN || f > FMAX) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    const pc = ((Math.round(midi) % 12) + 12) % 12;
    const detune = Math.abs(midi - Math.round(midi)); // 0 = in tune, 0.5 = between notes
    const w = Math.max(0, 1 - detune * 2);
    if (w > 0) bins.push({ k, pc, w, bass: f <= BASS_MAX });
  }

  const C = new Float32Array(n * 12), B = new Float32Array(n * 12), energy = new Float32Array(n);
  for (let t = 0; t < n; t++) {
    const off = t * HOP;
    for (let i = 0; i < FFT; i++) frame[i] = signal[off + i] * win[i];
    fft(re, im, frame, FFT);
    let e = 0;
    for (const b of bins) {
      const mag = Math.hypot(re[b.k], im[b.k]);
      const v = Math.log1p(100 * mag) * b.w;
      C[t * 12 + b.pc] += v;
      if (b.bass) B[t * 12 + b.pc] += v;
      e += mag * mag;
    }
    energy[t] = e;
    // Normalise each frame so loudness doesn't matter.
    for (const arr of [C, B]) {
      let m = 0;
      for (let p = 0; p < 12; p++) m = Math.max(m, arr[t * 12 + p]);
      if (m > 0) for (let p = 0; p < 12; p++) arr[t * 12 + p] /= m;
    }
  }
  return { C, B, energy, n };
}

function templates() {
  const out = [];
  for (let r = 0; r < 12; r++) {
    for (const minor of [false, true]) {
      const v = new Float32Array(12);
      v[r] = 1; v[(r + (minor ? 3 : 4)) % 12] = 1; v[(r + 7) % 12] = 1;
      let norm = Math.sqrt(3);
      for (let i = 0; i < 12; i++) v[i] /= norm;
      out.push({ root: r, minor, v });
    }
  }
  return out;
}

function detectKey(C, n) {
  const mean = new Float32Array(12);
  for (let t = 0; t < n; t++) for (let p = 0; p < 12; p++) mean[p] += C[t * 12 + p];
  const corr = (a, b) => {
    const ma = a.reduce((x, y) => x + y) / 12, mb = b.reduce((x, y) => x + y) / 12;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
    return num / Math.sqrt(da * db || 1);
  };
  let best = { root: 0, minor: false, score: -Infinity };
  for (let r = 0; r < 12; r++) {
    for (const minor of [false, true]) {
      const prof = minor ? KK_MINOR : KK_MAJOR;
      const rot = Array.from({ length: 12 }, (_, i) => prof[(i - r + 12) % 12]);
      const s = corr(Array.from(mean), rot);
      if (s > best.score) best = { root: r, minor, score: s };
    }
  }
  return { root: best.root, minor: best.minor, confidence: +best.score.toFixed(2) };
}

/**
 * Analyse mono audio at SR. Returns { key, chords: [{ start, end, root, minor }] } with times in seconds.
 * root = -1 means no chord (silence / noise).
 */
export function analyse(signal, onProgress) {
  const { C, B, energy, n } = chroma(signal);
  onProgress?.(0.6);
  if (!n) return { key: null, chords: [] };

  const T = templates();
  const S = T.length + 1;            // + "no chord"
  const NC = T.length;
  const maxE = energy.reduce((a, b) => Math.max(a, b), 0) || 1;

  // Emission scores (higher = better).
  const emit = new Float32Array(n * S);
  for (let t = 0; t < n; t++) {
    let norm = 0;
    for (let p = 0; p < 12; p++) norm += C[t * 12 + p] ** 2;
    norm = Math.sqrt(norm) || 1;
    for (let s = 0; s < T.length; s++) {
      let dot = 0;
      for (let p = 0; p < 12; p++) dot += C[t * 12 + p] * T[s].v[p];
      emit[t * S + s] = dot / norm + 0.15 * B[t * 12 + T[s].root];
    }
    const quiet = energy[t] / maxE < 1e-4;
    emit[t * S + NC] = quiet ? 2 : 0.45;
  }

  // Viterbi: staying on a chord is free, changing costs SWITCH.
  const K = 10, SWITCH = 2.2;
  let prev = new Float32Array(S), cur = new Float32Array(S);
  const back = new Int16Array(n * S);
  for (let s = 0; s < S; s++) prev[s] = K * emit[s];
  for (let t = 1; t < n; t++) {
    let bestPrev = 0;
    for (let s = 1; s < S; s++) if (prev[s] > prev[bestPrev]) bestPrev = s;
    for (let s = 0; s < S; s++) {
      const stay = prev[s], move = prev[bestPrev] - SWITCH;
      const from = stay >= move ? s : bestPrev;
      cur[s] = Math.max(stay, move) + K * emit[t * S + s];
      back[t * S + s] = from;
    }
    [prev, cur] = [cur, prev];
  }
  let s = 0;
  for (let i = 1; i < S; i++) if (prev[i] > prev[s]) s = i;
  const path = new Int16Array(n);
  for (let t = n - 1; t >= 0; t--) { path[t] = s; if (t) s = back[t * S + s]; }
  onProgress?.(0.9);

  // Frames -> segments. Frame t covers the centre of its window.
  const tOf = (i) => (i * HOP + FFT / 2) / SR;
  let segs = [];
  let startIdx = 0;
  for (let t = 1; t <= n; t++) {
    if (t === n || path[t] !== path[startIdx]) {
      const st = path[startIdx];
      segs.push({
        start: startIdx === 0 ? 0 : tOf(startIdx) - (HOP / SR) / 2,
        end: t === n ? signal.length / SR : tOf(t) - (HOP / SR) / 2,
        root: st === NC ? -1 : T[st].root,
        minor: st === NC ? false : T[st].minor,
      });
      startIdx = t;
    }
  }
  // Absorb very short blips into the previous chord.
  const MIN = 0.45;
  const merged = [];
  for (const g of segs) {
    const last = merged[merged.length - 1];
    if (last && (g.end - g.start < MIN || (last.root === g.root && last.minor === g.minor))) last.end = g.end;
    else merged.push({ ...g });
  }
  segs = merged.map((g) => ({ ...g, start: +g.start.toFixed(2), end: +g.end.toFixed(2) }));

  return { key: keyFromChords(segs) || detectKey(C, n), chords: segs };
}

// Key from the chords themselves: the key whose chords cover the most time wins, with the home
// chord (and the first/last chord landing on it) counting extra. Minor keys allow a major V (harmonic minor).
function keyFromChords(segs) {
  const real = segs.filter((g) => g.root >= 0);
  if (real.length < 2) return null;
  let best = null;
  for (let k = 0; k < 12; k++) {
    for (const minor of [false, true]) {
      // [interval from tonic, isMinor, weight]
      const diatonic = minor
        ? [[0, true, 2], [5, true, 1], [7, true, 0.8], [7, false, 1.2], [8, false, 1], [3, false, 1], [10, false, 1]]
        : [[0, false, 2], [2, true, 1], [4, true, 0.8], [5, false, 1.1], [7, false, 1.3], [9, true, 1]];
      let score = 0;
      for (const g of real) {
        const iv = (g.root - k + 12) % 12;
        const hit = diatonic.find(([i, m]) => i === iv && m === g.minor);
        score += (g.end - g.start) * (hit ? hit[2] : -0.5);
      }
      const isTonic = (g) => g.root === k && g.minor === minor;
      if (isTonic(real[0])) score += 1.5;
      if (isTonic(real[real.length - 1])) score += 1.5;
      if (!best || score > best.score) best = { root: k, minor, score };
    }
  }
  const total = real.reduce((a, g) => a + g.end - g.start, 0) || 1;
  return { root: best.root, minor: best.minor, confidence: +Math.min(1, best.score / (2 * total)).toFixed(2) };
}


// ---------- v2: chords from Basic Pitch note activations ----------
// Basic Pitch hears notes (not raw frequencies), so overtones and noise confuse it far less.
// Steps: chroma + bass chroma from the notes → triad (maj, min, dim, sus) per frame → Viterbi where
// changes are cheap on the beat and expensive between beats, with a pull towards the song's key →
// boundaries snapped to beats → 7ths and slash bass decided per chord from the whole chord's notes.
// Tested on a synthetic set (piano, pads, strummed guitar, bass, drums, ± a sung line):
// major/minor accuracy 52% → 94% without the voice, 18% → 84% with it.
export const NOTE_FPS = 22050 / 256;
const TRIADS = ["maj", "min", "dim", "sus4", "sus2"];
const PRIOR = { maj: 0, min: 0, dim: -0.1, sus4: -0.08, sus2: -0.08 };
const TPL_W = [1, 0.9, 0.8];
const DIATONIC = new Set(["0maj", "2min", "4min", "5maj", "7maj", "9min", "11dim", "10maj", "2maj", "4maj"]);
const fam = (q) => (MINORISH.has(q) ? "min" : q === "dim" ? "dim" : "maj");
const isDiatonic = (root, q, key) => key != null && DIATONIC.has(((root - key + 12) % 12) + fam(q));

function boxSmooth(A, T, w) {
  const out = new Float32Array(T * 12), h = w >> 1;
  for (let p = 0; p < 12; p++) {
    let acc = 0;
    const at = (t) => (t >= 0 && t < T ? A[t * 12 + p] : 0);
    for (let t = -h; t < w - h; t++) acc += at(t);
    for (let t = 0; t < T; t++) { out[t * 12 + p] = acc / w; acc += at(t + w - h) - at(t - h); }
  }
  return out;
}

/** Beat grid (frame indices) from note onsets: tempo by autocorrelation, phase by comb sum. */
export function noteBeats(N, O, T) {
  const env = new Float32Array(T);
  for (let t = 0; t < T; t++) {
    let e = 0;
    for (let k = 0; k < 88; k++) { const d = N[t * 88 + k] - (t ? N[(t - 1) * 88 + k] : 0); if (d > 0) e += d; e += O[t * 88 + k]; }
    env[t] = e;
  }
  const W = 43, loc = new Float32Array(T);
  let acc = 0; for (let t = 0; t < T + (W >> 1); t++) { if (t < T) acc += env[t]; if (t - W >= 0) acc -= env[t - W]; const c = t - (W >> 1); if (c >= 0 && c < T) loc[c] = Math.max(0, env[c] - acc / W); }
  const lo = Math.floor(NOTE_FPS * 60 / 180), hi = Math.floor(NOTE_FPS * 60 / 55);
  let P = lo, best = -1;
  for (let l = lo; l < hi && l < T; l++) {
    let s = 0; for (let t = 0; t + l < T; t++) s += loc[t] * loc[t + l];
    const bpm = 60 * NOTE_FPS / l; s *= Math.exp(-0.5 * (Math.log2(bpm / 105) / 0.9) ** 2);
    if (s > best) { best = s; P = l; }
  }
  // fractional period and phase (a whole-frame period drifts by up to half a frame every beat)
  const at = (x) => { const i = Math.floor(x), f = x - i; return i < 0 || i + 1 >= T ? 0 : loc[i] * (1 - f) + loc[i + 1] * f; };
  let bestP = P, p0 = 0, bp = -1;
  for (let q = P - 1; q <= P + 1; q += 0.02) for (let p = 0; p < q; p += 0.5) {
    let s = 0; for (let t = p; t < T - 1; t += q) s += at(t);
    if (s > bp) { bp = s; p0 = p; bestP = q; }
  }
  // then let each beat follow the music a little (live players drift), within ±4 frames
  const beats = []; let drift = 0;
  for (let k = 0; p0 + k * bestP < T; k++) {
    const g = p0 + k * bestP + drift;
    let bi = Math.round(g), bv = -1;
    for (let d = -4; d <= 4; d++) { const i = Math.round(g) + d; if (i >= 0 && i < T && loc[i] > bv) { bv = loc[i]; bi = i; } }
    drift += 0.3 * (bi - g);
    beats.push(Math.max(0, Math.min(T - 1, Math.round(g + 0.5 * (bi - g)))));
  }
  return { beats, period: bestP };
}

function decodeNotes(N, T, swCost, key, beats, voiceIn = false) {
  // chroma (all notes) and bass chroma (notes below C4, lower = stronger)
  const C0 = new Float32Array(T * 12), B0 = new Float32Array(T * 12);
  for (let t = 0; t < T; t++) for (let k = 0; k < 88; k++) {
    const v = N[t * 88 + k]; if (v < 0.02) continue;
    const midi = k + 21, pc = midi % 12;
    C0[t * 12 + pc] += v;
    const bw = Math.min(1, Math.max(0, (60 - midi) / 24)); if (bw) B0[t * 12 + pc] += v * bw;
  }
  const w = Math.round(0.2 * NOTE_FPS), C = boxSmooth(C0, T, w), B = boxSmooth(B0, T, w);
  const tpl = [];
  for (let r = 0; r < 12; r++) for (const q of TRIADS) {
    const v = new Float32Array(12); let nn = 0;
    QUALITY[q].forEach((x, j) => { v[(r + x) % 12] = TPL_W[j]; nn += TPL_W[j] ** 2; });
    nn = Math.sqrt(nn); for (let i = 0; i < 12; i++) v[i] /= nn;
    tpl.push({ root: r, q, v, bonus: PRIOR[q] + (isDiatonic(r, q, key) ? 0.1 : 0) });
  }
  const S = tpl.length + 1, NC = tpl.length, emit = new Float32Array(T * S);
  for (let t = 0; t < T; t++) {
    let n2 = 0, en = 0, bs = 0;
    for (let p = 0; p < 12; p++) { n2 += C[t * 12 + p] ** 2; en += C[t * 12 + p]; bs += B[t * 12 + p]; }
    n2 = Math.sqrt(n2) || 1e-6; bs = bs || 1e-6;
    for (let s = 0; s < tpl.length; s++) {
      const T_ = tpl[s]; let dot = 0;
      for (let p = 0; p < 12; p++) dot += C[t * 12 + p] * T_.v[p];
      let b = B[t * 12 + T_.root] / bs;
      for (const x of QUALITY[T_.q]) if (x) b += 0.5 * B[t * 12 + (T_.root + x) % 12] / bs;
      emit[t * S + s] = dot / n2 + 0.35 * b + T_.bonus;
    }
    emit[t * S + NC] = en < 0.15 ? 2 : 0.3;
  }
  const K = 12, SW = 3;
  let prev = new Float32Array(S), cur = new Float32Array(S);
  const back = new Int16Array(T * S);
  for (let s = 0; s < S; s++) prev[s] = K * emit[s];
  for (let t = 1; t < T; t++) {
    let bi = 0; for (let s = 1; s < S; s++) if (prev[s] > prev[bi]) bi = s;
    const mv = prev[bi] - (swCost ? swCost[t] : SW);
    for (let s = 0; s < S; s++) {
      const stay = prev[s] >= mv;
      cur[s] = (stay ? prev[s] : mv) + K * emit[t * S + s];
      back[t * S + s] = stay ? s : bi;
    }
    [prev, cur] = [cur, prev];
  }
  let s = 0; for (let i = 1; i < S; i++) if (prev[i] > prev[s]) s = i;
  const path = new Int16Array(T);
  for (let t = T - 1; t >= 0; t--) { path[t] = s; if (t) s = back[t * S + s]; }

  let segs = [];
  for (let st = 0, t = 1; t <= T; t++) {
    if (t < T && path[t] === path[st]) continue;
    const i = path[st];
    segs.push(i === NC ? { s: st, e: t, root: -1 } : { s: st, e: t, root: tpl[i].root, q: tpl[i].q });
    st = t;
  }
  if (beats && beats.length > 1) {
    for (const g of segs) if (g.s > 0) { let b = beats[0]; for (const x of beats) if (Math.abs(x - g.s) < Math.abs(b - g.s)) b = x; g.s = b; }
    for (let i = 0; i < segs.length - 1; i++) segs[i].e = segs[i + 1].s;
    segs = segs.filter((g) => g.e > g.s);
  }
  // per chord: 7ths from the upper notes (relative to the background), slash bass from the bass notes
  for (const g of segs) {
    if (g.root < 0) continue;
    const tre = new Float64Array(12), bass = new Float64Array(12);
    for (let t = g.s; t < g.e; t++) {
      for (let k = 27; k < 88; k++) tre[(k + 21) % 12] += N[t * 88 + k];
      for (let p = 0; p < 12; p++) bass[p] += B[t * 12 + p];
    }
    const r = g.root, tones = QUALITY[g.q].map((x) => (r + x) % 12);
    const tri = tones.reduce((a, p) => a + tre[p], 0) / tones.length;
    const rest = []; for (let p = 0; p < 12; p++) if (!tones.includes(p) && ![10, 11, 2].includes((p - r + 12) % 12)) rest.push(tre[p]);
    rest.sort((a, b) => a - b); const fl = rest.length ? rest[rest.length >> 1] : 0;
    const rel = (p) => (tre[p] - fl) / Math.max(tri - fl, 1e-6);
    if (g.q === "maj" || g.q === "min") {
      const b7 = rel((r + 10) % 12), M7 = rel((r + 11) % 12), TH = voiceIn ? 0.9 : 0.55;
      if (g.q === "maj" && M7 > TH && M7 > b7) g.q = "maj7";
      else if (b7 > TH) g.q = g.q === "maj" ? "7" : "min7";
      // 9ths need clearer evidence: the melody often passes through the 2nd
      if (!voiceIn && rel((r + 2) % 12) > 1.0) g.q = { maj: "add9", min: "madd9", "7": "9", min7: "m9" }[g.q] || g.q;
    }
    let bp = tones[0]; for (const p of tones) if (bass[p] > bass[bp]) bp = p;
    g.bass = bass[bp] > 1.3 * bass[r] ? (bp - r + 12) % 12 : 0;
  }
  // merge blips and repeats
  const MIN = Math.round(0.4 * NOTE_FPS), out = [];
  for (const g of segs) {
    const L = out[out.length - 1];
    if (L && (g.e - g.s < MIN || (L.root === g.root && L.q === g.q && L.bass === g.bass))) L.e = g.e; else out.push({ ...g });
  }
  return out;
}

/**
 * Chords from Basic Pitch activations. N, O: Float32Array [T × 88] (note and onset), at NOTE_FPS.
 * Returns { key, chords: [{ start, end, root, q, minor, bass }], beat: { period, first } }.
 */
export function analyseNotes(N, O, T, duration, { voiceIn = false } = {}) {
  const { beats, period } = noteBeats(N, O, T);
  const pass1 = decodeNotes(N, T, null, null, null);
  const k1 = keyFromChords(pass1.map((g) => ({ start: g.s, end: g.e, root: g.root, minor: fam(g.q) === "min" })));
  const majorKey = k1 ? (k1.minor ? (k1.root + 3) % 12 : k1.root) : null;
  // pass 2: changes only near beats, to find where bars start
  const cost = (fn) => { const c = new Float32Array(T).fill(12 * 3 * 6); beats.forEach((b, i) => { for (let d = -2; d <= 2; d++) if (b + d >= 0 && b + d < T) c[b + d] = Math.min(c[b + d], fn(i)); }); return c; };
  const pass2 = decodeNotes(N, T, cost(() => 3 * 4), majorKey, beats);
  const nearestBeat = (f) => { let bi = 0; for (let i = 1; i < beats.length; i++) if (Math.abs(beats[i] - f) < Math.abs(beats[bi] - f)) bi = i; return bi; };
  const votes = [0, 0, 0, 0];
  for (const g of pass2) if (g.s > 0) votes[nearestBeat(g.s) % 4] += 1;
  const down = votes.indexOf(Math.max(...votes));
  // pass 3: change cheaply on the bar line, less so mid-bar, rarely on other beats
  const segs = decodeNotes(N, T, cost((i) => { const k = (i - down + 4) % 4; return k === 0 ? 3 : k === 2 ? 3 * 2.2 : 3 * 5; }), majorKey, beats, voiceIn);
  const clean = theoryClean(segs, majorKey, period * 4);
  // Note activations (and so our beat grid) rise a little after each hit: measured ~70 ms on the test set.
  const LAT = 0.10;
  const sec = (f) => +Math.max(0, f / NOTE_FPS - LAT).toFixed(3);
  const chords = clean.map((g, i) => ({
    start: i === 0 ? 0 : sec(g.s),
    end: i === clean.length - 1 ? +duration.toFixed(2) : sec(g.e),
    root: g.root, ...(g.root >= 0 ? { q: g.q, minor: fam(g.q) === "min", bass: g.bass } : { minor: false }),
  }));
  const firstDown = beats[down] ?? beats[0] ?? 0;
  return { key: keyFromChords(chords), chords, beat: { period: +(period / NOTE_FPS).toFixed(4), first: sec(beats[0] || 0), firstDownbeat: sec(firstDown) } };
}

// Music-theory clean-up. Short chords (under a bar) must earn their place:
//  - same root as a neighbour (a quick sus, 7th, add9 or bass-note change) → folded into the main chord
//  - shorter than half a bar → folded into the neighbour it sounds closest to
//  - outside the key and not leading naturally into the next chord (a secondary dominant, e.g. A7 → D) → folded
function theoryClean(segs, key, bar) {
  const len = (g) => g.e - g.s;
  const shares = (a, b) => { if (a.root < 0 || b.root < 0) return 0; const A = QUALITY[a.q].map((x) => (a.root + x) % 12); return QUALITY[b.q].filter((x) => A.includes((b.root + x) % 12)).length; };
  const leadsInto = (g, next) => next && next.root >= 0 && g.root >= 0 && fam(g.q) === "maj" && (g.root - next.root + 12) % 12 === 7;
  let out = segs.map((g) => ({ ...g }));
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let i = 0; i < out.length; i++) {
      const g = out[i], P = out[i - 1], Nx = out[i + 1];
      if (!g || len(g) >= bar * 0.95) continue;
      let into = null;
      if (P && P.root === g.root && P.root >= 0) into = P;
      else if (Nx && Nx.root === g.root && Nx.root >= 0) into = Nx;
      else if (len(g) < bar * 0.45) into = !P ? Nx : !Nx ? P : shares(g, P) >= shares(g, Nx) ? P : Nx;
      else if (g.root >= 0 && key != null && !isDiatonic(g.root, g.q, key) && !leadsInto(g, Nx)) into = !P ? Nx : !Nx ? P : len(P) >= len(Nx) ? P : Nx;
      if (!into) continue;
      if (into === P) P.e = g.e; else Nx.s = g.s;
      out.splice(i, 1); i--; changed = true;
    }
    // neighbours that ended up identical
    const m = [];
    for (const g of out) { const L = m[m.length - 1]; if (L && L.root === g.root && L.q === g.q && L.bass === g.bass) L.e = g.e; else m.push(g); }
    out = m;
    if (!changed) break;
  }
  return out;
}
