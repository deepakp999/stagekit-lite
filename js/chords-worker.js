// Web Worker: chords from Spotify's Basic Pitch note model (Apache-2.0) run with ONNX Runtime.
// In: { signal: Float32Array mono at 22050 Hz, modelUrl }. Falls back to the older chroma method if the model can't run.
import { analyse, analyseNotes } from "./chords.js";
import { ORT_URL, ORT_WASM_BASE } from "./config.js";

const SR = 22050, HOPF = 256, WIN = 43844, OLF = 30, OL = OLF * HOPF, HOP = WIN - OL;

async function activations(sig, modelUrl, onProgress) {
  const ort = await import(ORT_URL);
  ort.env.wasm.wasmPaths = ORT_WASM_BASE;
  ort.env.wasm.numThreads = 1;
  const sess = await ort.InferenceSession.create(modelUrl, { executionProviders: ["wasm"] });
  const inName = sess.inputNames[0];
  const a = new Float32Array(sig.length + OL / 2); a.set(sig, OL / 2);
  const T = Math.ceil(sig.length / HOPF);
  const N = new Float32Array(T * 88), O = new Float32Array(T * 88);
  const windows = Math.ceil(a.length / HOP);
  let fo = 0;
  for (let w = 0, st = 0; st < a.length && fo < T; w++, st += HOP) {
    const chunk = new Float32Array(WIN); chunk.set(a.subarray(st, Math.min(a.length, st + WIN)));
    const out = await sess.run({ [inName]: new ort.Tensor("float32", chunk, [1, WIN, 1]) });
    const n = out["StatefulPartitionedCall:1"].data, o = out["StatefulPartitionedCall:2"].data;
    const frames = n.length / 88;
    for (let t = OLF / 2; t < frames - OLF / 2 && fo < T; t++, fo++) {
      N.set(n.subarray(t * 88, t * 88 + 88), fo * 88);
      O.set(o.subarray(t * 88, t * 88 + 88), fo * 88);
    }
    onProgress((w + 1) / windows * 0.9);
  }
  return { N, O, T: fo };
}

self.onmessage = async (e) => {
  const { signal, modelUrl, voiceIn } = e.data;
  const progress = (p) => self.postMessage({ progress: p });
  try {
    const { N, O, T } = await activations(signal, modelUrl, progress);
    self.postMessage({ done: true, result: { ...analyseNotes(N, O, T, signal.length / SR, { voiceIn }), method: "notes" } });
  } catch (err) {
    console.warn("note model failed, using chroma", err);
    try {
      const half = new Float32Array(signal.length >> 1);
      for (let i = 0; i < half.length; i++) half[i] = 0.5 * (signal[2 * i] + signal[2 * i + 1]);
      self.postMessage({ done: true, result: { ...analyse(half, progress), method: "chroma" } });
    } catch (err2) { self.postMessage({ error: String(err2?.message || err2) }); }
  }
};
