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

// 16-bit stereo WAV as an ArrayBuffer. Int16Array writes are ~10x faster than DataView per sample.
function wav16(left, right, sr) {
  const n = left.length;
  const buf = new ArrayBuffer(44 + n * 4);
  const dv = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); dv.setUint32(4, 36 + n * 4, true); str(8, "WAVE");
  str(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
  str(36, "data"); dv.setUint32(40, n * 4, true);
  const pcm = new Int16Array(buf, 44, n * 2);
  for (let i = 0, j = 0; i < n; i++, j += 2) {
    const l = left[i] < -1 ? -1 : left[i] > 1 ? 1 : left[i];
    const r = right[i] < -1 ? -1 : right[i] > 1 ? 1 : right[i];
    pcm[j] = l < 0 ? l * 32768 : l * 32767;
    pcm[j + 1] = r < 0 ? r * 32768 : r * 32767;
  }
  return buf;
}

// Download the model once and keep it in the browser's Cache Storage (on disk).
// The download streams straight to disk, so it never sits in memory twice; we read it back once.
async function loadModelBytes() {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch {}
  let hit = cache && (await cache.match(MODEL_URL));
  if (hit) {
    post({ type: "status", phase: "model", cached: true, loaded: 1, total: 1 });
    return await hit.arrayBuffer();
  }

  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`Model download failed (HTTP ${res.status})`);
  const total = +res.headers.get("Content-Length") || 180_000_000;
  let loaded = 0, lastPost = 0;
  const counter = new TransformStream({
    transform(chunk, ctrl) {
      loaded += chunk.length;
      if (loaded - lastPost > 1_000_000) { lastPost = loaded; post({ type: "status", phase: "model", loaded, total }); }
      ctrl.enqueue(chunk);
    },
  });
  const counted = new Response(res.body.pipeThrough(counter), { headers: { "Content-Type": "application/octet-stream" } });

  if (cache) {
    try {
      await cache.put(MODEL_URL, counted);          // streams to disk
      hit = await cache.match(MODEL_URL);
      if (hit) return await hit.arrayBuffer();     // one copy in memory
    } catch (e) {
      console.warn("Could not cache the model, keeping it in memory this time:", e);
    }
  }
  // No cache available (private mode / full disk): fall back to downloading into memory.
  if (counted.bodyUsed) {
    const again = await fetch(MODEL_URL);
    if (!again.ok) throw new Error(`Model download failed (HTTP ${again.status})`);
    return await again.arrayBuffer();
  }
  return await counted.arrayBuffer();
}

async function createSession(ort, bytes) {
  const opts = { graphOptimizationLevel: "basic" };
  if ("gpu" in navigator) {
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (adapter) {
        let gpuName = "";
        try {
          const info = adapter.info || (await adapter.requestAdapterInfo?.());
          gpuName = (info?.description || info?.device || "").replace(/\(TM\)|\(R\)/g, "").trim();
        } catch {}
        // Pass the adapter we picked (the high-performance one) to ONNX Runtime where supported.
        try { ort.env.webgpu.adapter = adapter; } catch {}
        const session = await ort.InferenceSession.create(bytes, { ...opts, executionProviders: ["webgpu"] });
        return { session, backend: "webgpu", gpuName };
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
    // Laptops with two GPUs: ask for the stronger (discrete) one, not the built-in one.
    try { ort.env.webgpu.powerPreference = "high-performance"; } catch {}
    // Multi-threading needs cross-origin isolation, which would block ads; use what's available.
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

    step = "model";
    let bytes = await loadModelBytes();
    post({ type: "status", phase: "prepare" });
    step = "session";
    const { session, backend, gpuName } = await createSession(ort, bytes);
    bytes = null; // the engine has its own copy now

    step = "separate";
    const started = performance.now();
    const proc = new DemucsProcessor({
      ort,
      onProgress: ({ progress, currentSegment, totalSegments }) => {
        const elapsed = (performance.now() - started) / 1000;
        const eta = progress > 0 ? elapsed / progress - elapsed : null;
        post({ type: "status", phase: "separate", backend, gpuName, progress, currentSegment, totalSegments, eta });
      },
    });
    proc.session = session;

    const out = await proc.separate(left, right);
    const seconds = (performance.now() - started) / 1000;
    // Free the model before building files: it's the biggest thing in memory.
    try { await session.release(); } catch {}
    proc.session = null;
    post({ type: "status", phase: "saving" });
    // Build and hand over one stem at a time, so only one WAV exists here at once.
    for (const name of Object.keys(out)) {
      const wav = wav16(out[name].left, out[name].right, 44100);
      out[name] = null;
      post({ type: "stem", name, wav }, [wav]);
    }
    post({ type: "done", backend, seconds });
  } catch (err) {
    console.error(err);
    post({ type: "error", step, message: String(err?.message || err) });
  }
};
