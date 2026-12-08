// Web Worker: split a stereo 44.1 kHz song into drums / bass / other / vocals with HTDemucs (ONNX).
// Runs on WebGPU when the browser has it, otherwise on the CPU (WebAssembly).
//
// In:  { type: "run", left, right }            Float32Arrays at 44.1 kHz (transferred)
// Out: { type: "status", phase, ... }          progress updates
//      { type: "done", backend, stems }        stems = { drums: {left,right}, ... } (transferred)
//      { type: "error", message }
import { ORT_URL, ORT_WASM_BASE, MODEL_URL, MODEL_CACHE } from "./config.js";
import { DemucsProcessor } from "../vendor/demucs/processor.js";

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

// Download the model once and keep it in the browser's Cache Storage.
async function loadModelBytes() {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch {}
  const hit = cache && (await cache.match(MODEL_URL));
  if (hit) {
    post({ type: "status", phase: "model", cached: true, loaded: 1, total: 1 });
    return await hit.arrayBuffer();
  }

  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`Model download failed (HTTP ${res.status})`);
  const total = +res.headers.get("Content-Length") || 180_000_000;
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0, lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (loaded - lastPost > 1_000_000) {
      lastPost = loaded;
      post({ type: "status", phase: "model", loaded, total });
    }
  }
  const bytes = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) { bytes.set(c, off); off += c.length; }

  if (cache) {
    try {
      await cache.put(MODEL_URL, new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } }));
    } catch { /* storage full or private mode: fine, we'll just download again next time */ }
  }
  return bytes.buffer;
}

async function createSession(ort, bytes) {
  const opts = { graphOptimizationLevel: "basic" };
  if ("gpu" in navigator) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        const session = await ort.InferenceSession.create(bytes, { ...opts, executionProviders: ["webgpu"] });
        return { session, backend: "webgpu" };
      }
    } catch (e) {
      console.warn("WebGPU unavailable, using CPU:", e);
    }
  }
  const session = await ort.InferenceSession.create(bytes, { ...opts, executionProviders: ["wasm"] });
  return { session, backend: "wasm" };
}

self.onmessage = async (e) => {
  if (e.data?.type !== "run") return;
  const { left, right } = e.data;
  let step = "start";
  try {
    post({ type: "status", phase: "init" });
    step = "engine";
    const ort = await import(ORT_URL);
    ort.env.wasm.wasmPaths = ORT_WASM_BASE;
    // Multi-threading needs cross-origin isolation, which would block ads; use what's available.
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

    step = "model";
    const bytes = await loadModelBytes();
    post({ type: "status", phase: "prepare" });
    step = "session";
    const { session, backend } = await createSession(ort, bytes);

    step = "separate";
    const started = performance.now();
    const proc = new DemucsProcessor({
      ort,
      onProgress: ({ progress, currentSegment, totalSegments }) => {
        const elapsed = (performance.now() - started) / 1000;
        const eta = progress > 0 ? elapsed / progress - elapsed : null;
        post({ type: "status", phase: "separate", backend, progress, currentSegment, totalSegments, eta });
      },
    });
    proc.session = session;

    const out = await proc.separate(left, right);
    const transfer = [];
    for (const s of Object.values(out)) transfer.push(s.left.buffer, s.right.buffer);
    post({ type: "done", backend, seconds: (performance.now() - started) / 1000, stems: out }, transfer);
    try { await session.release(); } catch {}
  } catch (err) {
    console.error(err);
    post({ type: "error", step, message: String(err?.message || err) });
  }
};
