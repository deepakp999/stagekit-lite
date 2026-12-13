// Melody from the separated voice with several pitch models voting (see melody-fuse.js).
// Laptops: RMVPE (vocal pitch in music, MIT) + FCPE (MIT) + CREPE tiny (MIT). Phones: FCPE + CREPE tiny.
// In: { signal: Float32Array mono 16 kHz, models: [{ kind, url, threshold }], key, beat }
// Out: { status/progress }, then { notes, info }
import { ORT_URL, ORT_WASM_BASE, MODEL_CACHE } from "./config.js";
import { loadModelBytes } from "./model-cache.js";
import { decodeSalience, votePitch, loudnessDb, trackNotes, segment, snapToBeat, dropOutliers } from "./melody-fuse.js";

const CHUNK = 16000 * 20, PAD = 16000; // 20 s pieces with 1 s of context each side

self.onmessage = async (e) => {
  const { signal, models, key, beat, chords } = e.data;
  try {
    const ort = await import(ORT_URL);
    ort.env.wasm.wasmPaths = ORT_WASM_BASE;
    ort.env.wasm.numThreads = 1;
    const T = Math.floor(signal.length / 160) + 1;
    const tracks = [], used = [];
    const nModels = models.length;
    for (let mi = 0; mi < nModels; mi++) {
      const m = models[mi];
      const base = mi / nModels, span = 1 / nModels;
      const bytes = await loadModelBytes(m.url, MODEL_CACHE, (p) => self.postMessage({ progress: base + span * 0.4 * (p.cached ? 1 : (p.total ? p.loaded / p.total : 0)), status: p.cached ? "" : `Getting the ${m.label} model… ${p.total ? Math.round(p.loaded / 1e6) + " of " + Math.round(p.total / 1e6) + " MB" : ""}` }));
      let sess;
      try { sess = await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ["wasm"], graphOptimizationLevel: "all" }); }
      catch { continue; } // a model that won't start on this device simply doesn't vote
      const sal = new Float32Array(T * 360);
      for (let st = 0; st < signal.length; st += CHUNK) {
        const a = Math.max(0, st - PAD), b = Math.min(signal.length, st + CHUNK + PAD);
        const piece = signal.subarray(a, b);
        let out, frames;
        if (m.kind === "crepe") {
          // 1024-sample frames every 10 ms, centred
          const n = Math.floor(piece.length / 160) + 1, fr = new Float32Array(n * 1024);
          for (let f = 0; f < n; f++) for (let i = 0; i < 1024; i++) { const j = f * 160 + i - 512; fr[f * 1024 + i] = j >= 0 && j < piece.length ? piece[j] : 0; }
          const parts = [];
          for (let f = 0; f < n; f += 512) {
            const c = Math.min(512, n - f);
            const r = await sess.run({ frames: new ort.Tensor("float32", fr.subarray(f * 1024, (f + c) * 1024), [c, 1024]) });
            parts.push(r[sess.outputNames[0]].data);
          }
          out = new Float32Array(n * 360); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
          frames = n;
        } else {
          const r = await sess.run({ [sess.inputNames[0]]: new ort.Tensor("float32", new Float32Array(piece), [1, piece.length]) });
          out = r[sess.outputNames[0]].data; frames = out.length / 360;
        }
        const f0 = Math.round((st - a) / 160), keep = Math.min(Math.ceil(CHUNK / 160), T - st / 160);
        for (let f = 0; f < keep; f++) {
          const src = f0 + f, dst = st / 160 + f;
          if (src < frames && dst < T) sal.set(out.subarray(src * 360, src * 360 + 360), dst * 360);
        }
        self.postMessage({ progress: base + span * (0.4 + 0.6 * Math.min(1, (st + CHUNK) / signal.length)), status: `Listening with ${m.label} (${mi + 1} of ${nModels})…` });
      }
      try { sess.release?.(); } catch {}
      tracks.push(decodeSalience(sal, T, m.kind, m.threshold)); used.push(m.label);
    }
    if (!tracks.length) throw new Error("No pitch model could run on this device.");
    const p = votePitch(tracks, T);
    const db = loudnessDb(signal, T);
    const notes = snapToBeat(dropOutliers(segment(trackNotes(p, key || null, { chords }), p, db)), beat || null);
    self.postMessage({ notes, info: { models: used } });
  } catch (err) { self.postMessage({ error: String(err?.message || err) }); }
};
