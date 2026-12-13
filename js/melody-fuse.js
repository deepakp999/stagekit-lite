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
