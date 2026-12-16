// Melody notes from the singer's voice: several pitch models vote frame by frame, then a note
// tracker (Viterbi over semitones) turns the pitch line into notes. The tracker strongly prefers
// staying on one note, so vibrato and slides inside a long note don't break it up; a new note
// starts only at a real pitch change, a consonant gap, or a deep dip in loudness (a new syllable).
// Music theory (the song's key) gives in-key notes a small preference; the beat grid tidies timing.
export const FPS = 100; // pitch frames per second (10 ms)

// salience [T, 360] -> MIDI per frame (NaN where the model hears no voice)
const CREPE_CENTS = (k) => 1997.3794084376191 + 20 * k;
const FCPE_CENTS = (k) => { const a = 1200 * Math.log2(32.7 / 10), b = 1200 * Math.log2(1975.5 / 10); return a + (b - a) * k / 359; };
export function decodeSalience(sal, T, kind, threshold) {
  const cents = kind === "fcpe" ? FCPE_CENTS : CREPE_CENTS;
  const out = new Float32Array(T).fill(NaN);
  for (let t = 0; t < T; t++) {
    let bi = 0, bv = -1;
    for (let k = 0; k < 360; k++) { const v = sal[t * 360 + k]; if (v > bv) { bv = v; bi = k; } }
    if (bv <= threshold) continue;
    let s = 0, w = 0;
    for (let k = Math.max(0, bi - 4); k <= Math.min(359, bi + 4); k++) { const v = Math.max(0, sal[t * 360 + k]); s += v * cents(k); w += v; }
    const hz = 10 * Math.pow(2, s / w / 1200);
    out[t] = 69 + 12 * Math.log2(hz / 440);
  }
  return out;
}

// Majority vote: two models that agree (octave slips folded) win; with no agreement, trust the first (most robust) model.
export function votePitch(tracks, T) {
  const out = new Float32Array(T).fill(NaN);
  for (let t = 0; t < T; t++) {
    const v = []; for (const tr of tracks) { const x = tr[t]; if (x === x) v.push(x); }
    if (v.length < Math.min(2, tracks.length)) continue;
    let best = NaN;
    outer: for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) {
      const b = v[j] + 12 * Math.round((v[i] - v[j]) / 12);
      if (Math.abs(v[i] - b) < 0.6) { best = (v[i] + b) / 2; break outer; }
    }
    if (best !== best && tracks[0][t] === tracks[0][t]) best = tracks[0][t];
    out[t] = best;
  }
  return out;
}

export function loudnessDb(sig16, T) {
  const db = new Float32Array(T);
  for (let t = 0; t < T; t++) {
    let e = 0; const o = t * 160;
    for (let i = 0; i < 400; i++) { const x = sig16[o + i] || 0; e += x * x; }
    db[t] = 10 * Math.log10(e / 400 + 1e-12);
  }
  return db;
}

// Viterbi note tracker: state 0 = silence, 1..K = MIDI lo..hi.
import { chordIntervals } from "./chords.js";
// chords (optional): notes of the chord playing at that moment get a small pull, so an unclear
// note leans towards the harmony (a passing note that is clearly sung still wins).
export function trackNotes(p, key, { lo = 36, hi = 84, sigma = 0.4, chords = null } = {}) {
  const T = p.length, K = hi - lo + 1, S = K + 1;
  const inKey = new Float32Array(K);
  if (key) {
    const sc = new Set((key.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]).map((i) => (key.root + i) % 12));
    for (let k = 0; k < K; k++) inKey[k] = sc.has((lo + k) % 12) ? 0.25 : 0;
  }
  const chordAt = new Int16Array(p.length).fill(-1), tones = [];
  if (chords) chords.forEach((c, i) => {
    if (c.root < 0) return;
    tones[i] = new Set(chordIntervals(c).map((x) => (c.root + x) % 12));
    for (let t = Math.max(0, Math.round(c.start * 100)); t < Math.min(p.length, Math.round(c.end * 100)); t++) chordAt[t] = i;
  });
  const stay = Math.log(0.995), n2s = Math.log(0.003), s2n = Math.log(0.02 / K), n2n = Math.log(0.002 / K), s2s = Math.log(0.98);
  const unvSil = Math.log(0.9), unvNote = Math.log(0.15), vSil = Math.log(0.03);
  const V = new Float64Array(S).fill(-1e9); V[0] = 0;
  const back = new Int16Array(T * S);
  const nv = new Float64Array(S);
  for (let t = 0; t < T; t++) {
    let bestn = 1; for (let s = 2; s < S; s++) if (V[s] > V[bestn]) bestn = s;
    const a = V[0] + s2s, b = V[bestn] + n2s;
    nv[0] = a >= b ? a : b; back[t * S] = a >= b ? 0 : bestn;
    const fromSil = V[0] + s2n, fromOther = V[bestn] + n2n;
    for (let s = 1; s < S; s++) {
      let v = V[s] + stay, bk = s;
      if (fromSil > v) { v = fromSil; bk = 0; }
      if (fromOther > v) { v = fromOther; bk = bestn; }
      nv[s] = v; back[t * S + s] = bk;
    }
    const x = p[t];
    if (x !== x) { nv[0] += unvSil; for (let s = 1; s < S; s++) nv[s] += unvNote; }
    else {
      nv[0] += vSil;
      for (let s = 1; s < S; s++) { const d = (x - (lo + s - 1)) / sigma; nv[s] += -1.6 * Math.log1p(d * d) + inKey[s - 1] + (chordAt[t] >= 0 && tones[chordAt[t]].has((lo + s - 1) % 12) ? 0.15 : 0); }
    }
    let m = -Infinity; for (let s = 0; s < S; s++) if (nv[s] > m) m = nv[s];
    for (let s = 0; s < S; s++) V[s] = nv[s] - m;
  }
  let s = 0; for (let k = 1; k < S; k++) if (V[k] > V[s]) s = k;
  const path = new Int16Array(T);
  for (let t = T - 1; t >= 0; t--) { path[t] = s ? lo + s - 1 : 0; s = back[t * S + s]; }
  return path;
}

// Runs of one state -> notes, split at syllable breaks (consonant gaps, deep loudness dips).
export function segment(path, p, db, { minLen = 9, gap = 5, dip = 9 } = {}) {
  const T = path.length, segs = [];
  for (let t = 0; t < T;) {
    if (!path[t]) { t++; continue; }
    const m = path[t], s = t;
    while (t < T && path[t] === m) t++;
    segs.push([s, t, m]);
  }
  const out = [];
  for (const [s, e, m] of segs) {
    const cuts = [s];
    for (let k = s; k < e;) {
      if (p[k] !== p[k]) {
        let j = k; while (j < e && p[j] !== p[j]) j++;
        if (j - k >= gap && k > cuts.at(-1) + minLen && e - j >= minLen) cuts.push(j);
        k = j;
      } else {
        if (k > cuts.at(-1) + minLen && e - k > minLen) {
          const lo = Math.max(s, k - 15), hi = Math.min(e, k + 15);
          let mn = Infinity; for (let q = lo; q < hi; q++) mn = Math.min(mn, db[q]);
          if (db[k] === mn) {
            let ml = -Infinity, mr = -Infinity;
            for (let q = lo; q < k; q++) ml = Math.max(ml, db[q]);
            for (let q = k; q < hi; q++) mr = Math.max(mr, db[q]);
            if (ml - db[k] > dip && mr - db[k] > dip) cuts.push(k);
          }
        }
        k++;
      }
    }
    cuts.push(e);
    for (let i = 0; i + 1 < cuts.length; i++) if (cuts[i + 1] - cuts[i] >= minLen) out.push({ start: cuts[i] / FPS, end: cuts[i + 1] / FPS, midi: m });
  }
  return out;
}

// Bar/beat tidy-up: starts and ends within 45 ms of a 16th-note line snap to it.
export function snapToBeat(notes, beat) {
  if (!beat) return notes.map((n) => ({ start: +n.start.toFixed(3), end: +n.end.toFixed(3), midi: n.midi }));
  const g = beat.beat / 4, bar = beat.beat * 4;
  const t0 = beat.firstDownbeat - Math.ceil(beat.firstDownbeat / bar) * bar;
  const snap = (t) => { const q = t0 + Math.round((t - t0) / g) * g; return Math.abs(q - t) < 0.045 ? q : t; };
  const out = notes.map((n) => ({ ...n, start: snap(n.start), end: snap(n.end) })).filter((n) => n.end - n.start > 0.06);
  for (let i = 0; i + 1 < out.length; i++) if (out[i].end > out[i + 1].start) out[i].end = out[i + 1].start;
  return out.map((n) => ({ start: +n.start.toFixed(3), end: +n.end.toFixed(3), midi: n.midi }));
}

// Drop stray notes that jump far away from the surrounding phrase (a shout, the crowd, a leftover instrument).
export function dropOutliers(notes) {
  return notes.filter((n, i) => {
    const near = notes.slice(Math.max(0, i - 5), i + 6).filter((q) => q !== n).map((q) => q.midi).sort((a, b) => a - b);
    if (near.length < 3) return true;
    const med = near[near.length >> 1];
    return !(Math.abs(n.midi - med) > 9 && n.end - n.start < 0.5);
  });
}

// Phrasing: turn the sung line into notes a pianist would play.
// Indian singing is full of slides and ornaments (meend, gamak): tiny notes a few tens of ms long
// on the way into or out of the main note. Played on a piano they sound broken, so:
//  1. ornaments (under ~a sixth of a beat) fold into the neighbouring main note
//  2. a held note split by vibrato or a soft consonant joins back up (same pitch, tiny gap)
//  3. legato: each note rings until the next one starts, across short breaths (under half a beat)
//  4. starts and ends sit on a 16th-note grid, no note shorter than a 16th
export function phrase(notes, beat) {
  if (!notes?.length) return notes || [];
  const B = beat?.beat || 0.5, orn = Math.max(0.09, B / 6), step = B / 4;
  let n = notes.map((x) => ({ ...x }));
  for (let pass = 0; pass < 3; pass++) {
    const out = [];
    for (let i = 0; i < n.length; i++) {
      const c = n[i], L = out[out.length - 1], R = n[i + 1];
      const dur = c.end - c.start;
      const touchL = L && c.start - L.end < 0.08, touchR = R && R.start - c.end < 0.08;
      if (dur < orn && (touchL || touchR)) {
        // into the longer touching neighbour (a slide belongs to the note it leads into or comes from)
        const lLen = touchL ? L.end - L.start : -1, rLen = touchR ? R.end - R.start : -1;
        if (lLen >= rLen) L.end = Math.max(L.end, c.end); else R.start = c.start;
        continue;
      }
      const gapL = L ? c.start - L.end : 1;
      if (L && L.midi === c.midi && gapL < 0.1 && Math.min(dur, L.end - L.start) < orn * 1.5) { L.end = Math.max(L.end, c.end); continue; }
      out.push(c);
    }
    n = out;
  }
  const g = (t) => {
    if (!beat?.beat) return t;
    const t0 = beat.firstDownbeat || 0;
    return t0 + Math.round((t - t0) / step) * step;
  };
  for (let i = 0; i < n.length; i++) {
    const c = n[i], R = n[i + 1];
    if (R && R.start - c.end < B * 0.5) c.end = R.start; // legato over short breaths
    c.start = Math.max(0, g(c.start));
    c.end = Math.max(c.start + step, g(c.end));
    if (i > 0 && c.start < n[i - 1].end) n[i - 1].end = c.start;
  }
  return n.filter((c) => c.end - c.start >= step * 0.99);
}

// Music-theory pass on the phrased line (key, chords, metre). Gentle: it only moves notes that are
// short or a semitone off; anything held and clearly sung outside the key (Hindi film songs use
// komal/tivra notes on purpose) is left alone.
const MAJOR = [0, 2, 4, 5, 7, 9, 11], MINOR = [0, 2, 3, 5, 7, 8, 10, 11]; // minor incl. raised 7th
const VALUES = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8]; // note lengths in beats
export function theory(notes, { key, chords, beat } = {}) {
  if (!notes?.length) return notes || [];
  const B = beat?.beat || 0.5, t0 = beat?.firstDownbeat || 0;
  const n = notes.map((x) => ({ ...x }));
  const scale = key && key.root >= 0 ? new Set((key.minor ? MINOR : MAJOR).map((x) => (x + key.root) % 12)) : null;
  const chordAt = (t) => chords?.find((c) => c.start <= t && t < c.end && c.root >= 0);
  const tones = (c) => new Set(chordIntervals(c).map((x) => (c.root + x) % 12));
  const near = (m, set) => [m - 1, m + 1].filter((x) => set.has(((x % 12) + 12) % 12));
  // 4. lone octave jumps
  for (let i = 1; i < n.length - 1; i++) {
    const a = n[i - 1].midi, b = n[i].midi, c = n[i + 1].midi;
    if (Math.abs(b - a) >= 10 && Math.abs(b - c) >= 10 && Math.sign(b - a) === Math.sign(b - c)) n[i].midi += b > a ? -12 : 12;
  }
  for (let i = 0; i < n.length; i++) {
    const x = n[i], pc = ((x.midi % 12) + 12) % 12, dur = x.end - x.start;
    const inKey = !scale || scale.has(pc);
    const c = chordAt(x.start + 0.01), ct = c ? tones(c) : null;
    const beatPos = (x.start - t0) / B, onStrong = Math.abs(beatPos - Math.round(beatPos)) < 0.13 && ((Math.round(beatPos) % 4) + 4) % 4 % 2 === 0;
    // 2. strong beat, a semitone off a chord tone, not in key → chord tone
    if (ct && onStrong && !inKey && !ct.has(pc)) { const opt = near(x.midi, ct); if (opt.length) { x.midi = pickClosest(opt, n[i - 1], n[i + 1]); continue; } }
    // 1. short, out of key, a semitone from scale notes → scale (prefer a chord tone)
    if (scale && !inKey && dur < B * 1.01) {
      let opt = near(x.midi, scale);
      if (ct && opt.some((m) => ct.has(((m % 12) + 12) % 12))) opt = opt.filter((m) => ct.has(((m % 12) + 12) % 12));
      if (opt.length) x.midi = pickClosest(opt, n[i - 1], n[i + 1]);
    }
  }
  // 3. musical lengths: each note's end snaps so its length is a common value (start is already on the grid)
  if (beat?.beat) for (let i = 0; i < n.length; i++) {
    const x = n[i], next = n[i + 1], len = (x.end - x.start) / B;
    let best = VALUES[0]; for (const v of VALUES) if (Math.abs(v - len) < Math.abs(best - len)) best = v;
    let end = x.start + best * B;
    if (next && end > next.start) end = next.start;
    x.end = Math.max(x.start + 0.25 * B, end);
  }
  return n;
}
function pickClosest(opts, prev, next) {
  const ref = prev && next ? (prev.midi + next.midi) / 2 : prev ? prev.midi : next ? next.midi : opts[0];
  return opts.reduce((a, b) => (Math.abs(b - ref) < Math.abs(a - ref) ? b : a));
}

// ---------- v5: evidence fusion ----------
// No single model decides. Each pitch model gives, for every 10 ms frame, how strongly it hears each
// note (MIDI 36–84), with its second choices kept. A Viterbi pass picks the note line that best agrees
// with all of them at once, plus music theory: the key, and how likely each interval is (small steps
// common, big leaps rare). A model that wasn't run on a frame (CREPE only checks FCPE's unsure frames
// on phones) simply gives no evidence there.
// Tuned on a hard synthetic set (meend, kan, gamak, vibrato, consonant gaps, chorus harmonies, bleed):
// note F solo 0.82 → 0.88, chorus 0.86 → 0.93 against majority voting; easy set unchanged at 0.96.
export const EV_LO = 36, EV_HI = 84, EV_K = EV_HI - EV_LO + 1;

/** Salience (T × 360 bins) → evidence per MIDI note (T × 49): strongest bin within ±50 cents. */
export function midiEvidence(sal, T, kind) {
  const cents = kind === "fcpe" ? FCPE_CENTS : CREPE_CENTS;
  const binMidi = new Float32Array(360);
  for (let k = 0; k < 360; k++) binMidi[k] = 69 + 12 * Math.log2((10 * Math.pow(2, cents(k) / 1200)) / 440);
  const ev = new Float32Array(T * EV_K);
  for (let t = 0; t < T; t++) for (let k = 0; k < 360; k++) {
    const j = Math.round(binMidi[k]) - EV_LO; if (j < 0 || j >= EV_K) continue;
    const v = sal[t * 360 + k], o = t * EV_K + j; if (v > ev[o]) ev[o] = v;
  }
  return ev;
}

/**
 * sources: [{ ev: Float32Array T×K, have: Uint8Array T | null, w }]. Returns Int16Array: MIDI per frame, 0 = silence.
 * pb: how far (semitones) a note's evidence spreads, so vibrato and gamak don't flip notes; win: frames averaged.
 */
export function fusedTrack(sources, T, key, { theory = 0.5, keyb = 0.25, eps = 0.05, pb = 1.5, win = 11 } = {}) {
  const K = EV_K, S = K + 1;
  const kern = [-2, -1, 0, 1, 2].map((d) => Math.exp(-0.5 * (d / pb) ** 2));
  const E = new Float32Array(T * S);
  for (const src of sources) {
    const { ev, w } = src, have = src.have || new Uint8Array(T).fill(1);
    // pitch spread (max over ±2 semitones, weighted), then time average over present frames only
    const sp = new Float32Array(T * K);
    for (let t = 0; t < T; t++) if (have[t]) for (let j = 0; j < K; j++) {
      let m = 0; for (let d = -2; d <= 2; d++) { const jj = j + d; if (jj >= 0 && jj < K) m = Math.max(m, kern[d + 2] * ev[t * K + jj]); }
      sp[t * K + j] = m;
    }
    const h = win >> 1, acc = new Float64Array(K); let cnt = 0;
    const add = (t, sgn) => { if (t < 0 || t >= T || !have[t]) return; cnt += sgn; for (let j = 0; j < K; j++) acc[j] += sgn * sp[t * K + j]; };
    for (let t = -h; t < h; t++) add(t, 1);
    for (let t = 0; t < T; t++) {
      add(t + h, 1);
      if (have[t] && cnt > 0) {
        let v = 0; for (let j = 0; j < K; j++) v = Math.max(v, acc[j] / cnt);
        E[t * S] += w * Math.log(eps + Math.max(0, 1 - v));
        for (let j = 0; j < K; j++) E[t * S + 1 + j] += w * Math.log(eps + Math.max(0, acc[j] / cnt));
      }
      add(t - h, -1);
    }
  }
  if (key && key.root >= 0) {
    const sc = new Set((key.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]).map((i) => (key.root + i) % 12));
    for (let t = 0; t < T; t++) for (let j = 0; j < K; j++) if (sc.has((EV_LO + j) % 12)) E[t * S + 1 + j] += keyb;
  }
  // interval likelihoods (music theory), per row normalised
  const LI = new Float32Array(K * K);
  for (let i = 0; i < K; i++) {
    let sum = 0; const row = new Float64Array(K);
    for (let j = 0; j < K; j++) { const d = Math.abs(i - j); row[j] = d === 0 ? 1e-9 : d <= 2 ? 0.3 : d <= 4 ? 0.12 : d === 5 ? 0.08 : d === 7 ? 0.06 : d <= 7 ? 0.03 : d <= 12 ? 0.015 : 0.002; sum += row[j]; }
    for (let j = 0; j < K; j++) LI[i * K + j] = theory * Math.log(row[j] / sum) + Math.log(0.002);
  }
  const stay = Math.log(0.995), n2s = Math.log(0.003), s2n = Math.log(0.02 / K), s2s = Math.log(0.98);
  let V = new Float64Array(S).fill(-1e9); V[0] = 0;
  const nv = new Float64Array(S), back = new Int16Array(T * S);
  for (let t = 0; t < T; t++) {
    let bi = 1; for (let s = 2; s < S; s++) if (V[s] > V[bi]) bi = s;
    const a = V[0] + s2s, b = V[bi] + n2s;
    nv[0] = a >= b ? a : b; back[t * S] = a >= b ? 0 : bi;
    for (let j = 0; j < K; j++) {
      let best = V[1 + j] + stay, bk = 1 + j;
      const fs = V[0] + s2n; if (fs > best) { best = fs; bk = 0; }
      for (let i = 0; i < K; i++) { if (i === j) continue; const v = V[1 + i] + LI[i * K + j]; if (v > best) { best = v; bk = 1 + i; } }
      nv[1 + j] = best; back[t * S + 1 + j] = bk;
    }
    let m = -Infinity; for (let s = 0; s < S; s++) { nv[s] += E[t * S + s]; if (nv[s] > m) m = nv[s]; }
    for (let s = 0; s < S; s++) V[s] = nv[s] - m;
  }
  let s = 0; for (let k = 1; k < S; k++) if (V[k] > V[s]) s = k;
  const path = new Int16Array(T);
  for (let t = T - 1; t >= 0; t--) { path[t] = s ? EV_LO + s - 1 : 0; s = back[t * S + s]; }
  return path;
}
