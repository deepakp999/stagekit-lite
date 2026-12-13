// Melody notes from the separated voice. Three views are combined (see melody-fuse.js):
// Spotify's Basic Pitch model (Apache-2.0) note/onset maps and pitch contour, plus a YIN pitch tracker.
// In: { signal: Float32Array mono at 22050 Hz, modelUrl, key }  Out: progress, then { notes, stats }
import { ORT_URL, ORT_WASM_BASE } from "./config.js";
import { fuseMelody, yinTrack, FFT_HOP } from "./melody-fuse.js";

const WIN = 43844, OL_FRAMES = 30, OL = OL_FRAMES * FFT_HOP, HOP = WIN - OL;

self.onmessage = async (e) => {
  try {
    const ort = await import(ORT_URL);
    ort.env.wasm.wasmPaths = ORT_WASM_BASE;
    ort.env.wasm.numThreads = 1;
    const sess = await ort.InferenceSession.create(e.data.modelUrl, { executionProviders: ["wasm"] });
    const inName = sess.inputNames[0];
    const sig = e.data.signal;
    const a = new Float32Array(sig.length + OL / 2); a.set(sig, OL / 2);
    const T = Math.ceil(sig.length / FFT_HOP);
    const note = new Float32Array(T * 88), onset = new Float32Array(T * 88), contour = new Float32Array(T * 264);
    let fo = 0;
    const windows = Math.ceil(a.length / HOP);
    for (let w = 0, st = 0; st < a.length && fo < T; w++, st += HOP) {
      const chunk = new Float32Array(WIN); chunk.set(a.subarray(st, Math.min(a.length, st + WIN)));
      const out = await sess.run({ [inName]: new ort.Tensor("float32", chunk, [1, WIN, 1]) });
      const C = out["StatefulPartitionedCall:0"].data, N = out["StatefulPartitionedCall:1"].data, O = out["StatefulPartitionedCall:2"].data;
      const frames = N.length / 88;
      for (let t = OL_FRAMES / 2; t < frames - OL_FRAMES / 2 && fo < T; t++, fo++) {
        note.set(N.subarray(t * 88, t * 88 + 88), fo * 88);
        onset.set(O.subarray(t * 88, t * 88 + 88), fo * 88);
        contour.set(C.subarray(t * 264, t * 264 + 264), fo * 264);
      }
      self.postMessage({ progress: 0.85 * (w + 1) / windows });
    }
    const yin = yinTrack(sig, fo);
    self.postMessage({ progress: 0.95 });
    const { notes, stats } = fuseMelody({ note, onset, contour, T: fo, yin, key: e.data.key || null });
    self.postMessage({ notes, stats });
  } catch (err) { self.postMessage({ error: String(err?.message || err) }); }
};
