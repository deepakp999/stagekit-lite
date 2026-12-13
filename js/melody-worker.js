// Melody extraction from the separated voice: YIN pitch tracking + note segmentation.
// In: { signal: Float32Array (mono, 8 kHz) }  Out: { notes: [{ start, end, midi }] } (seconds, MIDI numbers)
const SR = 8000, WIN = 400, HOP = 80; // 50 ms window, 10 ms hop
const MIN_F = 75, MAX_F = 1000, TAU_MIN = Math.floor(SR / MAX_F), TAU_MAX = Math.ceil(SR / MIN_F);

self.onmessage = (e) => {
  try {
    const x = e.data.signal;
    const n = Math.max(0, Math.floor((x.length - WIN - TAU_MAX) / HOP));
    const pitch = new Float32Array(n), rms = new Float32Array(n);
    const d = new Float32Array(TAU_MAX + 1);
    let peak = 0;
    for (let f = 0; f < n; f++) {
      const o = f * HOP;
      let e2 = 0;
      for (let i = 0; i < WIN; i++) e2 += x[o + i] * x[o + i];
      rms[f] = Math.sqrt(e2 / WIN); if (rms[f] > peak) peak = rms[f];
    }
    const gate = peak * 0.06;
    for (let f = 0; f < n; f++) {
      if (f % 500 === 0) self.postMessage({ progress: f / n });
      if (rms[f] < gate) continue;
      const o = f * HOP;
      // YIN difference + cumulative mean normalised difference
      for (let t = 1; t <= TAU_MAX; t++) {
        let s = 0;
        for (let i = 0; i < WIN; i++) { const v = x[o + i] - x[o + i + t]; s += v * v; }
        d[t] = s;
      }
      let run = 0, best = -1;
      d[0] = 1;
      for (let t = 1; t <= TAU_MAX; t++) { run += d[t]; d[t] = run ? (d[t] * t) / run : 1; }
      for (let t = TAU_MIN; t < TAU_MAX; t++) {
        if (d[t] < 0.15) { while (t + 1 < TAU_MAX && d[t + 1] < d[t]) t++; best = t; break; }
      }
      if (best < 0) continue;
      const a = d[best - 1], b = d[best], c = d[best + 1];
      const shift = (a - c) / (2 * (a - 2 * b + c)) || 0; // parabolic interpolation
      pitch[f] = SR / (best + shift);
    }
    // frame MIDI, median-smoothed
    const midi = Array.from(pitch, (p) => (p > 0 ? 69 + 12 * Math.log2(p / 440) : 0));
    const sm = midi.map((_, i) => {
      const w = [];
      for (let k = i - 3; k <= i + 3; k++) if (midi[k] > 0) w.push(midi[k]);
      if (midi[i] === 0 || w.length < 3) return 0;
      w.sort((p, q) => p - q); return w[w.length >> 1];
    });
    // segment into notes: steady semitone runs
    const notes = [];
    let cur = null;
    const dt = HOP / SR, t0 = WIN / 2 / SR;
    for (let i = 0; i < sm.length; i++) {
      const m = sm[i] ? Math.round(sm[i]) : 0;
      if (cur && m && Math.abs(sm[i] - cur.midi) < 0.7) { cur.end = t0 + (i + 1) * dt; continue; }
      if (cur) notes.push(cur);
      cur = m ? { start: t0 + i * dt, end: t0 + (i + 1) * dt, midi: m } : null;
    }
    if (cur) notes.push(cur);
    // drop blips, merge same-pitch notes split by tiny gaps
    const out = [];
    for (const nt of notes.filter((q) => q.end - q.start >= 0.09)) {
      const last = out[out.length - 1];
      if (last && last.midi === nt.midi && nt.start - last.end < 0.08) last.end = nt.end;
      else out.push({ start: +nt.start.toFixed(3), end: +nt.end.toFixed(3), midi: nt.midi });
    }
    out.forEach((q) => (q.end = +q.end.toFixed(3)));
    self.postMessage({ notes: out });
  } catch (err) { self.postMessage({ error: String(err?.message || err) }); }
};
