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

/** "Am", "F#", "N" (no chord), transposed by `shift` semitones. */
export function chordName(chord, shift = 0, useFlats = false) {
  if (!chord || chord.root < 0) return "N.C.";
  return noteName(chord.root + shift, useFlats) + (chord.minor ? "m" : "");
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
