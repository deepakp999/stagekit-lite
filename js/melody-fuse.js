// Melody from three independent views of the singer's voice, then combined:
//  1. Basic Pitch note + onset maps  -> where notes start and stop (segmentation)
//  2. Basic Pitch pitch contour      -> fine pitch, 1/3-semitone steps
//  3. YIN pitch tracker on the audio -> a separate pitch estimate + "is someone singing here?"
// Plus the song's key, used only to settle near-ties between two neighbouring notes.
export const FFT_HOP = 256, SR = 22050;
const FPS = SR / FFT_HOP;
const ON_TH = 0.5, FR_TH = 0.3, MIN_LEN = 11, TOL = 11;

// ---- view 3: YIN on the voice (decimated to 11025 Hz), one value per Basic Pitch frame ----
export function yinTrack(sig22, nFrames) {
  const x = new Float32Array(sig22.length >> 1);
  for (let i = 0; i < x.length; i++) x[i] = 0.5 * (sig22[2 * i] + sig22[2 * i + 1]);
  const sr = SR / 2, WIN = 512, tMin = Math.floor(sr / 1000), tMax = Math.ceil(sr / 70);
  const midi = new Float32Array(nFrames), conf = new Float32Array(nFrames);
  const d = new Float32Array(tMax + 2);
  let peak = 1e-9; const rms = new Float32Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    const o = Math.round(f * FFT_HOP / 2); if (o + WIN + tMax >= x.length) break;
    let e = 0; for (let i = 0; i < WIN; i++) e += x[o + i] * x[o + i];
    rms[f] = Math.sqrt(e / WIN); if (rms[f] > peak) peak = rms[f];
  }
  for (let f = 0; f < nFrames; f += 2) { // every other frame (~23 ms), filled in below
    const o = Math.round(f * FFT_HOP / 2);
    if (o + WIN + tMax >= x.length || rms[f] < peak * 0.05) continue;
    for (let t = 1; t <= tMax + 1; t++) { let s = 0; for (let i = 0; i < WIN; i++) { const v = x[o + i] - x[o + i + t]; s += v * v; } d[t] = s; }
    let run = 0; for (let t = 1; t <= tMax + 1; t++) { run += d[t]; d[t] = run ? d[t] * t / run : 1; }
    let best = -1;
    for (let t = tMin; t < tMax; t++) if (d[t] < 0.2) { while (t + 1 < tMax && d[t + 1] < d[t]) t++; best = t; break; }
    if (best < 0) continue;
    const a = d[best - 1], b = d[best], c = d[best + 1];
    const tau = best + ((a - c) / (2 * (a - 2 * b + c)) || 0);
    midi[f] = 69 + 12 * Math.log2(sr / tau / 440); conf[f] = 1 - b;
    if (f + 1 < nFrames) { midi[f + 1] = midi[f]; conf[f + 1] = conf[f]; }
  }
  return { midi, conf };
}

// ---- view 2: fine pitch from the contour map (264 bins, 3 per semitone from A0) ----
function contourMidi(contour, t) {
  let bi = 0, bv = 0;
  for (let c = 0; c < 264; c++) { const v = contour[t * 264 + c]; if (v > bv) { bv = v; bi = c; } }
  if (bv < 0.25) return [0, 0];
  let s = 0, w = 0;
  for (let c = Math.max(0, bi - 2); c <= Math.min(263, bi + 2); c++) { const v = contour[t * 264 + c]; s += v * c; w += v; }
  return [21 + s / w / 3, bv];
}

const median = (a) => { if (!a.length) return 0; const b = [...a].sort((p, q) => p - q); return b[b.length >> 1]; };

// ---- view 1: notes from Basic Pitch (its own algorithm, kept to one voice) ----
function basicPitchNotes(note, onset, T) {
  const at = (A, t, f) => A[t * 88 + f];
  const rem = note.slice(0, T * 88), found = [];
  const extend = (M, t, f, dir) => { let i = t + dir, k = 0; while (i > 0 && i < T - 1 && k < TOL) { k = M[i * 88 + f] < FR_TH ? k + 1 : 0; i += dir; } return i - dir * k; };
  const clear = (M, s, e, f) => { for (let t = s; t < e; t++) for (let q = Math.max(0, f - 1); q <= Math.min(87, f + 1); q++) M[t * 88 + q] = 0; };
  const mean = (s, e, f) => { let x = 0; for (let t = s; t < e; t++) x += at(note, t, f); return x / Math.max(1, e - s); };
  const peaks = [];
  for (let t = 1; t < T - 1; t++) for (let f = 0; f < 88; f++) { const v = at(onset, t, f); if (v > ON_TH && v > at(onset, t - 1, f) && v >= at(onset, t + 1, f)) peaks.push([t, f]); }
  peaks.sort((p, q) => q[0] - p[0]);
  for (const [t, f] of peaks) { const e = extend(rem, t, f, 1); if (e - t <= MIN_LEN) continue; clear(rem, t, e, f); found.push({ s: t, e, f, amp: mean(t, e, f), onset: true }); }
  for (;;) {
    let bi = -1, bv = FR_TH;
    for (let i = 0; i < T * 88; i++) if (rem[i] > bv) { bv = rem[i]; bi = i; }
    if (bi < 0) break;
    const t = Math.floor(bi / 88), f = bi % 88; rem[bi] = 0;
    const e = extend(rem, t, f, 1), s = extend(rem, t, f, -1); clear(rem, s, e, f);
    if (e - s > MIN_LEN) found.push({ s, e, f, amp: mean(s, e, f), onset: false });
  }
  found.sort((p, q) => q.amp - p.amp);
  const taken = new Uint8Array(T), mono = [];
  for (const n of found) {
    let free = 0; for (let t = n.s; t < n.e; t++) free += !taken[t];
    if (free / (n.e - n.s) < 0.6) continue;
    let s = n.s, e = n.e; while (s < e && taken[s]) s++; while (e > s && taken[e - 1]) e--;
    for (let t = s; t < e; t++) taken[t] = 1;
    mono.push({ ...n, s, e });
  }
  return mono.sort((p, q) => p.s - q.s);
}

// key: { root, minor } or null
export function fuseMelody({ note, onset, contour, T, yin, key }) {
  const notes = basicPitchNotes(note, onset, T);
  const scale = key ? new Set((key.minor ? [0, 2, 3, 5, 7, 8, 10, 11] : [0, 2, 4, 5, 7, 9, 11]).map((i) => (key.root + i) % 12)) : null;
  const out = [], stats = { total: notes.length, dropped: 0, repitched: 0, keySnapped: 0 };
  for (const n of notes) {
    const cm = [], ym = [];
    let voiced = 0;
    for (let t = n.s; t < n.e; t++) {
      const [m, c] = contourMidi(contour, t); if (c) cm.push(m);
      if (yin.midi[t] && yin.conf[t] > 0.75) { voiced++; ym.push(yin.midi[t]); }
    }
    const len = n.e - n.s, vr = voiced / len;
    const bpM = n.f + 21, cMed = median(cm), yMed = median(ym);
    // fold YIN octave slips onto the contour's octave
    const yFold = yMed && cMed ? yMed + 12 * Math.round((cMed - yMed) / 12) : yMed;
    // nobody singing here (YIN) and the model is unsure -> instrument bleed or breath
    if ((vr < 0.25 && n.amp < 0.5) || (vr < 0.1 && n.amp < 0.75)) { stats.dropped++; continue; }
    let midi = bpM;
    const rc = cMed ? Math.round(cMed) : 0, ry = yFold ? Math.round(yFold) : 0;
    if (rc && ry && rc === ry && rc !== bpM) { midi = rc; stats.repitched++; }          // two views agree against the third
    else if (rc && !ry && Math.abs(cMed - bpM) > 0.75) { midi = rc; stats.repitched++; }
    const fine = cMed || yFold || midi;
    // key: only settle a near-tie (sung pitch between two notes) towards the in-key note
    if (scale && !scale.has(((midi % 12) + 12) % 12)) {
      for (const alt of [midi - 1, midi + 1]) {
        if (scale.has(((alt % 12) + 12) % 12) && Math.abs(fine - alt) < 0.65) { midi = alt; stats.keySnapped++; break; }
      }
    }
    out.push({ start: +(n.s / FPS).toFixed(3), end: +(n.e / FPS).toFixed(3), midi, onset: n.onset });
  }
  // join a note split in two without a new syllable (same pitch, no onset, touching)
  const joined = [];
  for (const n of out) {
    const last = joined[joined.length - 1];
    if (last && last.midi === n.midi && !n.onset && n.start - last.end < 0.06) last.end = n.end;
    else joined.push({ ...n });
  }
  const med = median(joined.map((n) => n.midi)) || 60;
  const final = joined.filter((n) => Math.abs(n.midi - med) <= 14).map(({ start, end, midi }) => ({ start, end, midi }));
  return { notes: final, stats };
}
