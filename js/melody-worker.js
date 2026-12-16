// Melody from the separated voice: FCPE (MIT) and CREPE tiny (MIT) give evidence for every note on every
// frame, and fusedTrack (melody-fuse.js) decides the line from all of it plus music theory.
// Laptops run CREPE on every frame; phones only where FCPE is unsure (every other frame) for speed.
// In: { signal: Float32Array mono 16 kHz, models: [{ kind, url, threshold }], key, beat }
// Out: { status/progress }, then { notes, info }
import { ORT_URL, ORT_WASM_BASE, MODEL_CACHE } from "./config.js";
import { loadModelBytes } from "./model-cache.js";
import { decodeSalience, loudnessDb, segment, snapToBeat, dropOutliers, midiEvidence, fusedTrack } from "./melody-fuse.js";

const CHUNK = 16000 * 20, PAD = 16000; // 20 s pieces with 1 s of context each side
const SURE = 0.85; // FCPE confidence above which CREPE isn't asked on phones (hard-set F within 0.01; CREPE does ~22% of the work)

self.onmessage = async (e) => {
  const { signal, models, key, beat, chords } = e.data;
  try {
    const ort = await import(ORT_URL);
    ort.env.wasm.wasmPaths = ORT_WASM_BASE;
    ort.env.wasm.numThreads = 1;
    const T = Math.floor(signal.length / 160) + 1;
    const tracks = [], used = [], sources = [];
    let fcpeConf = null, fcpeTrack = null, need = null;
    // only where someone is singing: stretches louder than -50 dB (and within 45 dB of the loudest),
    // joined across gaps under 1 s, with 0.5 s either side
    const regions = [];
    {
      const db = loudnessDb(signal, T); let top = -120; for (const v of db) top = Math.max(top, v);
      const on = (t) => db[t] > Math.max(-50, top - 45);
      let s0 = -1, lastOn = -1e9;
      for (let t = 0; t < T; t++) if (on(t)) { if (s0 < 0 || t - lastOn > 100) { if (s0 >= 0) regions.push([s0, lastOn]); s0 = t; } lastOn = t; }
      if (s0 >= 0) regions.push([s0, lastOn]);
      for (let i = 0; i < regions.length; i++) regions[i] = [Math.max(0, regions[i][0] - 50) * 160, Math.min(signal.length, (regions[i][1] + 50) * 160)];
      if (!regions.length) regions.push([0, signal.length]);
    }
    const nModels = models.length;
    for (let mi = 0; mi < nModels; mi++) {
      const m = models[mi];
      const base = mi / nModels, span = 1 / nModels;
      const bytes = await loadModelBytes(m.url, MODEL_CACHE, (p) => self.postMessage({ progress: base + span * 0.4 * (p.cached ? 1 : (p.total ? p.loaded / p.total : 0)), status: p.cached ? "" : `Getting the ${m.label} model… ${p.total ? Math.round(p.loaded / 1e6) + " of " + Math.round(p.total / 1e6) + " MB" : ""}` }));
      let sess;
      try { sess = await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ["wasm"], graphOptimizationLevel: "all" }); }
      catch { continue; } // a model that won't start on this device simply doesn't vote
      const sal = new Float32Array(T * 360);
      if (m.kind === "crepe" && fcpeConf && !m.full) {
        // CREPE is by far the slowest model in the browser (it runs once per 10 ms frame), so it
        // only checks the frames where FCPE is unsure, and only every other one of those.
        const pick = [];
        for (let t = 0; t < T; t += 2) if (need[t] || need[t + 1]) pick.push(t);
        const fr = new Float32Array(512 * 1024);
        for (let i = 0; i < pick.length; i += 512) {
          const c = Math.min(512, pick.length - i);
          for (let k = 0; k < c; k++) { const o = pick[i + k] * 160 - 512; for (let j = 0; j < 1024; j++) { const x = o + j; fr[k * 1024 + j] = x >= 0 && x < signal.length ? signal[x] : 0; } }
          const r = await sess.run({ frames: new ort.Tensor("float32", fr.subarray(0, c * 1024), [c, 1024]) });
          const d = r[sess.outputNames[0]].data;
          for (let k = 0; k < c; k++) { const t = pick[i + k]; sal.set(d.subarray(k * 360, k * 360 + 360), t * 360); if (t + 1 < T) sal.set(d.subarray(k * 360, k * 360 + 360), (t + 1) * 360); }
          self.postMessage({ progress: base + span * (0.4 + 0.6 * Math.min(1, (i + c) / Math.max(1, pick.length))), status: `Listening with ${m.label} (${mi + 1} of ${nModels})…` });
        }
        try { sess.release?.(); } catch {}
        const have = new Uint8Array(T);
        for (const t of pick) { have[t] = 1; if (t + 1 < T) have[t + 1] = 1; }
        sources.push({ ev: midiEvidence(sal, T, m.kind), have, w: 1 });
        tracks.push(null); used.push(m.label + " (checks)");
        continue;
      }
      for (const [rs, re] of regions) for (let st = rs; st < re; st += CHUNK) {
        const a = Math.max(0, st - PAD), b = Math.min(signal.length, Math.min(re, st + CHUNK) + PAD);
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
        const f0 = Math.round((st - a) / 160), keep = Math.min(Math.ceil((Math.min(re, st + CHUNK) - st) / 160), T - Math.floor(st / 160));
        for (let f = 0; f < keep; f++) {
          const src = f0 + f, dst = Math.floor(st / 160) + f;
          if (src < frames && dst < T) sal.set(out.subarray(src * 360, src * 360 + 360), dst * 360);
        }
        self.postMessage({ progress: base + span * (0.4 + 0.6 * Math.min(1, (st + CHUNK) / signal.length)), status: `Listening with ${m.label} (${mi + 1} of ${nModels})…` });
      }
      try { sess.release?.(); } catch {}
      const tr = decodeSalience(sal, T, m.kind, m.threshold);
      sources.push({ ev: midiEvidence(sal, T, m.kind), have: null, w: 1 });
      tracks.push(tr); used.push(m.label);
      if (m.kind === "fcpe") {
        // how sure FCPE is, frame by frame, and where the slower checker is needed
        fcpeTrack = tr; fcpeConf = new Float32Array(T); need = new Uint8Array(T);
        for (let t = 0; t < T; t++) { let bv = 0; for (let k = 0; k < 360; k++) bv = Math.max(bv, sal[t * 360 + k]); fcpeConf[t] = bv; }
        for (let t = 0; t < T; t++) {
          const unsure = fcpeConf[t] >= 0.15 && fcpeConf[t] < SURE;
          const jump = t > 0 && tr[t] === tr[t] && tr[t - 1] === tr[t - 1] && Math.abs(tr[t] - tr[t - 1]) > 0.8;
          if (unsure || jump) for (let d = -5; d <= 5; d++) if (t + d >= 0 && t + d < T) need[t + d] = 1;
        }
      }
    }
    if (!tracks.length) throw new Error("No pitch model could run on this device.");
    const path = fusedTrack(sources, T, key || null);
    const p = Float32Array.from(path, (x) => (x ? x : NaN));
    const db = loudnessDb(signal, T);
    const notes = snapToBeat(dropOutliers(segment(path, p, db)), beat || null);
    self.postMessage({ notes, info: { models: used } });
  } catch (err) { self.postMessage({ error: String(err?.message || err) }); }
};
