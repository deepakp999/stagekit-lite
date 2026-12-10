// Web Worker: "clean" 2-stem separation with UVR-MDX-NET-Inst_HQ_3 (Ultimate Vocal Remover team, MIT).
// The model predicts the instrumental spectrogram; vocals = mix - instrumental.
// Parameters from UVR's model_data.json: n_fft 6144, hop 1024, dim_f 3072, dim_t 256, compensate 1.022.
//
// In:  { type: "run", left, right }    Float32Arrays at 44.1 kHz (transferred)
// Out: { type: "status", ... } | { type: "stem", name, wav } x2 | { type: "done", backend, gpuName, seconds } | { type: "error", step, message }
import { ORT_URL, ORT_WASM_BASE, MDX, MODEL_CACHE } from "./config.js";
import { loadModelBytes } from "./model-cache.js";
import { rfft, irfft } from "./fft6144.js";

const N_FFT = 6144, HOP = 1024, DIM_F = 3072, COMP = 1.022, SR = 44100;
const TRIM = N_FFT / 2;               // edges of each chunk are discarded
const HALF = N_FFT / 2 + 1;
// Frames per model call. 256 is what UVR uses (~5.9 s); the model also accepts shorter pieces with the
// same quality on our test (32 frames: 20.5 / 20.7 dB), which needs ~8x less GPU memory: used on phones.
let DIM_T = 256, CHUNK = 0, GEN = 0, OLA = null;
function setFrames(t) {
  DIM_T = t;
  CHUNK = HOP * (DIM_T - 1);
  GEN = CHUNK - 2 * TRIM;             // new samples produced per chunk
  // Overlap-add normaliser for Hann^2 at hop N/6 (exact per sample).
  const L = (DIM_T - 1) * HOP + N_FFT, w = new Float64Array(L);
  for (let k = 0; k < DIM_T; k++) for (let i = 0; i < N_FFT; i++) w[k * HOP + i] += win[i] * win[i];
  OLA = w;
}
const post = (m, t) => self.postMessage(m, t || []);

const win = new Float32Array(N_FFT);
for (let i = 0; i < N_FFT; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT); // periodic Hann

function wav16(left, right) {
  const n = left.length, buf = new ArrayBuffer(44 + n * 4), dv = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); dv.setUint32(4, 36 + n * 4, true); str(8, "WAVE"); str(12, "fmt ");
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, SR, true); dv.setUint32(28, SR * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
  str(36, "data"); dv.setUint32(40, n * 4, true);
  const pcm = new Int16Array(buf, 44, n * 2);
  for (let i = 0, j = 0; i < n; i++, j += 2) {
    const l = Math.max(-1, Math.min(1, left[i])), r = Math.max(-1, Math.min(1, right[i]));
    pcm[j] = l < 0 ? l * 32768 : l * 32767;
    pcm[j + 1] = r < 0 ? r * 32768 : r * 32767;
  }
  return buf;
}

async function gpuAdapter() {
  try { return navigator.gpu ? await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }) : null; } catch { return null; }
}

self.onmessage = async (e) => {
  if (e.data?.type !== "run") return;
  const { left, right, cpuOnly, small, frames } = e.data;
  setFrames(frames || 256);
  const len = left.length;
  let step = "engine";
  try {
    post({ type: "status", phase: "init" });
    const ort = await import(ORT_URL);
    ort.env.wasm.wasmPaths = ORT_WASM_BASE;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

    step = "model";
    let bytes;
    if (small) {
      // Phones: half-precision model in two parts; download (or read from cache) each, then join.
      const parts = [];
      let done = 0;
      for (const url of MDX.small) {
        const b = await loadModelBytes(url, MODEL_CACHE, (p) => post({ type: "status", phase: "model", cached: !!p.cached, loaded: done + (p.loaded || 0), total: MDX.smallMb * 1e6 }));
        parts.push(new Uint8Array(b.buffer || b)); done += parts.at(-1).length;
      }
      bytes = new Uint8Array(done);
      let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
      parts.length = 0;
    } else {
      bytes = await loadModelBytes(MDX.url, MODEL_CACHE, (p) => post({ type: "status", phase: "model", cached: !!p.cached, loaded: p.loaded, total: p.total || MDX.mb * 1e6 }));
    }
    post({ type: "status", phase: "prepare" });
    step = "session";
    let session, backend = "wasm", gpuName = "", gpuWhy = "";
    const adapter = cpuOnly ? null : await gpuAdapter();
    if (cpuOnly) gpuWhy = "CPU chosen after the last run stopped";
    else if (!self.navigator.gpu) gpuWhy = "this browser has no WebGPU";
    else if (!adapter) gpuWhy = "WebGPU is on but no GPU adapter was given";
    if (adapter) {
      try {
        const info = adapter.info || (await adapter.requestAdapterInfo?.());
        gpuName = (info?.description || info?.device || "").replace(/\(TM\)|\(R\)/g, "").trim();
        try { ort.env.webgpu.adapter = adapter; } catch {}
        session = await ort.InferenceSession.create(bytes, { executionProviders: ["webgpu"], graphOptimizationLevel: "all" });
        backend = "webgpu";
      } catch (err) { console.warn("WebGPU failed, using CPU:", err); gpuWhy = `GPU start failed: ${String(err?.message || err).slice(0, 120)}`; }
    }
    // CPU: skip ORT's memory arena and pattern planning, which hold extra copies; phones need the headroom.
    session ??= await ort.InferenceSession.create(bytes, {
      executionProviders: ["wasm"], graphOptimizationLevel: cpuOnly ? "basic" : "all",
      enableCpuMemArena: !cpuOnly, enableMemPattern: !cpuOnly,
    });
    bytes = null;
    const inputName = session.inputNames[0], outputName = session.outputNames[0];

    step = "separate";
    const chans = [left, right];
    const total = Math.ceil(len / GEN);
    const inst = [new Float32Array(len), new Float32Array(len)];
    const spec = new Float32Array(4 * DIM_F * DIM_T);
    const frame = new Float32Array(N_FFT), re = new Float32Array(HALF), im = new Float32Array(HALF), y = new Float32Array(N_FFT);
    const acc = new Float64Array((DIM_T - 1) * HOP + N_FFT);
    const started = performance.now();

    for (let ci = 0; ci < total; ci++) {
      // Chunk covers padded-signal samples [ci*GEN, ci*GEN + CHUNK); padded signal = TRIM zeros + song + zeros.
      const base = ci * GEN - TRIM; // song index of the chunk's first sample
      const sample = (x, t) => (t >= 0 && t < len ? x[t] : 0);
      // 1) STFT (centre=True with reflect padding inside the chunk, like torch.stft)
      for (let c = 0; c < 2; c++) {
        const x = chans[c];
        const chunkAt = (i) => sample(x, base + i);
        const reflect = (i) => (i < 0 ? -i : i >= CHUNK ? 2 * (CHUNK - 1) - i : i);
        for (let t = 0; t < DIM_T; t++) {
          const s0 = t * HOP - N_FFT / 2;
          for (let i = 0; i < N_FFT; i++) frame[i] = chunkAt(reflect(s0 + i)) * win[i];
          rfft(frame, re, im);
          const oRe = (2 * c) * DIM_F * DIM_T, oIm = (2 * c + 1) * DIM_F * DIM_T;
          for (let f = 0; f < DIM_F; f++) { spec[oRe + f * DIM_T + t] = re[f]; spec[oIm + f * DIM_T + t] = im[f]; }
        }
      }
      // 2) Model: predicted instrumental spectrogram
      const out = (await session.run({ [inputName]: new ort.Tensor("float32", spec, [1, 4, DIM_F, DIM_T]) }))[outputName].data;
      // 3) iSTFT, keep the middle GEN samples
      for (let c = 0; c < 2; c++) {
        acc.fill(0);
        const oRe = (2 * c) * DIM_F * DIM_T, oIm = (2 * c + 1) * DIM_F * DIM_T;
        for (let t = 0; t < DIM_T; t++) {
          for (let f = 0; f < HALF; f++) {
            if (f < DIM_F) { re[f] = out[oRe + f * DIM_T + t]; im[f] = out[oIm + f * DIM_T + t]; } else { re[f] = 0; im[f] = 0; }
          }
          irfft(re, im, y);
          const o = t * HOP;
          for (let i = 0; i < N_FFT; i++) acc[o + i] += y[i] * win[i];
        }
        const dst = inst[c];
        for (let i = TRIM; i < CHUNK - TRIM; i++) {
          const t = base + i;
          if (t >= 0 && t < len) dst[t] = (acc[i + N_FFT / 2] / Math.max(OLA[i + N_FFT / 2], 1e-8)) * COMP;
        }
      }
      const elapsed = (performance.now() - started) / 1000, p = (ci + 1) / total;
      post({ type: "status", phase: "separate", backend, gpuName, progress: p, currentSegment: ci + 1, totalSegments: total, eta: elapsed / p - elapsed, gpuWhy });
    }
    const seconds = (performance.now() - started) / 1000;
    try { await session.release(); } catch {}

    post({ type: "status", phase: "saving" });
    // Vocals = mix - instrumental, computed in place over the mix (no extra copy: phones have little memory).
    for (let c = 0; c < 2; c++) { const m = chans[c], s = inst[c]; for (let i = 0; i < len; i++) m[i] -= s[i]; }
    let w = wav16(left, right);
    post({ type: "stem", name: "vocals", wav: w }, [w]);
    w = wav16(inst[0], inst[1]);
    post({ type: "stem", name: "music", wav: w }, [w]);
    post({ type: "done", backend, gpuName, seconds });
  } catch (err) {
    console.error(err);
    post({ type: "error", step, message: String(err?.message || err) });
  }
};
