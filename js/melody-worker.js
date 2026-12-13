// Melody notes from the separated voice with Spotify's Basic Pitch model (Apache-2.0), run with ONNX Runtime.
// In: { signal: Float32Array mono at 22050 Hz, modelUrl }  Out: progress messages, then { notes: [{ start, end, midi }] }
import { ORT_URL, ORT_WASM_BASE } from "./config.js";

const SR = 22050, FFT_HOP = 256, WIN = 43844, OL_FRAMES = 30, OL = OL_FRAMES * FFT_HOP, HOP = WIN - OL;
const ON_TH = 0.5, FR_TH = 0.3, MIN_LEN = 11, TOL = 11; // Basic Pitch defaults (~128 ms shortest note)

self.onmessage = async (e) => {
  try {
    const ort = await import(ORT_URL);
    ort.env.wasm.wasmPaths = ORT_WASM_BASE;
    ort.env.wasm.numThreads = 1;
    const sess = await ort.InferenceSession.create(e.data.modelUrl, { executionProviders: ["wasm"] });
    const inName = sess.inputNames[0];
    const sig = e.data.signal;
    const a = new Float32Array(sig.length + OL / 2); a.set(sig, OL / 2);
    const nFrames = Math.ceil(sig.length / FFT_HOP);
    const note = new Float32Array(nFrames * 88), onset = new Float32Array(nFrames * 88);
    let fo = 0;
    const windows = Math.ceil(a.length / HOP);
    for (let w = 0, st = 0; st < a.length && fo < nFrames; w++, st += HOP) {
      const chunk = new Float32Array(WIN); chunk.set(a.subarray(st, Math.min(a.length, st + WIN)));
      const out = await sess.run({ [inName]: new ort.Tensor("float32", chunk, [1, WIN, 1]) });
      const N = out["StatefulPartitionedCall:1"].data, O = out["StatefulPartitionedCall:2"].data;
      const frames = N.length / 88;
      for (let t = OL_FRAMES / 2; t < frames - OL_FRAMES / 2 && fo < nFrames; t++, fo++) {
        note.set(N.subarray(t * 88, t * 88 + 88), fo * 88);
        onset.set(O.subarray(t * 88, t * 88 + 88), fo * 88);
      }
      self.postMessage({ progress: (w + 1) / windows });
    }
    self.postMessage({ notes: toNotes(note, onset, fo) });
  } catch (err) { self.postMessage({ error: String(err?.message || err) }); }
};

function toNotes(note, onset, T) {
  const at = (A, t, f) => A[t * 88 + f];
  const rem = note.slice(0, T * 88), found = [];
  const extend = (M, t, f, dir) => { // walk while above threshold, tolerating short dips
    let i = t + dir, k = 0;
    while (i > 0 && i < T - 1 && k < TOL) { k = M[i * 88 + f] < FR_TH ? k + 1 : 0; i += dir; }
    return i - dir * k;
  };
  const clear = (M, s, e, f) => { for (let t = s; t < e; t++) for (let q = Math.max(0, f - 1); q <= Math.min(87, f + 1); q++) M[t * 88 + q] = 0; };
  const mean = (s, e, f) => { let x = 0; for (let t = s; t < e; t++) x += at(note, t, f); return x / Math.max(1, e - s); };
  // 1) notes that start at an onset peak (newest first, as Basic Pitch does)
  const peaks = [];
  for (let t = 1; t < T - 1; t++) for (let f = 0; f < 88; f++) {
    const v = at(onset, t, f);
    if (v > ON_TH && v > at(onset, t - 1, f) && v >= at(onset, t + 1, f)) peaks.push([t, f]);
  }
  peaks.sort((p, q) => q[0] - p[0]);
  for (const [t, f] of peaks) {
    const e = extend(rem, t, f, 1);
    if (e - t <= MIN_LEN) continue;
    clear(rem, t, e, f);
    found.push({ s: t, e, f, amp: mean(t, e, f) });
  }
  // 2) strong sustained notes without a clear onset
  const mx = rem;
  for (;;) {
    let bi = -1, bv = FR_TH;
    for (let i = 0; i < T * 88; i++) if (mx[i] > bv) { bv = mx[i]; bi = i; }
    if (bi < 0) break;
    const t = Math.floor(bi / 88), f = bi % 88;
    mx[bi] = 0;
    const e = extend(mx, t, f, 1), s = extend(mx, t, f, -1);
    clear(mx, s, e, f);
    if (e - s > MIN_LEN) found.push({ s, e, f, amp: mean(s, e, f) });
  }
  // 3) one voice: the strongest note wins any overlap
  found.sort((p, q) => q.amp - p.amp);
  const taken = new Uint8Array(T), mono = [];
  for (const n of found) {
    let free = 0; for (let t = n.s; t < n.e; t++) free += !taken[t];
    if (free / (n.e - n.s) < 0.6) continue;
    let s = n.s, e = n.e;
    while (s < e && taken[s]) s++;
    while (e > s && taken[e - 1]) e--;
    for (let t = s; t < e; t++) taken[t] = 1;
    mono.push({ start: +(s * FFT_HOP / SR).toFixed(3), end: +(e * FFT_HOP / SR).toFixed(3), midi: n.f + 21 });
  }
  mono.sort((p, q) => p.start - q.start);
  // drop stray notes far from the singer's range (bleed from instruments)
  const ms = mono.map((n) => n.midi).sort((p, q) => p - q), med = ms[ms.length >> 1] || 60;
  return mono.filter((n) => Math.abs(n.midi - med) <= 14);
}
