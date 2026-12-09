// Web Worker: transcribe sung vocals with Whisper (Transformers.js). Audio is mono 16 kHz.
// In:  { type: "run", audio: Float32Array, model: "base"|"small", language: "auto"|"en"|"hi"|... }
// Out: { type: "status", phase, ... } | { type: "done", lines, backend } | { type: "error", step, message }
import { TRANSFORMERS_URL, HF_HOST, WHISPER_MODELS } from "./config.js";

const SR = 16000;
const CHUNK = 30;            // Whisper's native window, in seconds
const post = (m) => self.postMessage(m);

let tf = null;
let asr = null, asrKey = "", backend = "wasm";

async function gpuInfo() {
  try {
    const a = navigator.gpu && (await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }));
    return a ? { gpu: true, f16: a.features.has("shader-f16") } : { gpu: false };
  } catch { return { gpu: false }; }
}

// Compact weights so each file stays small enough for the browser to cache reliably.
// GPU: fp16 encoder when the GPU supports it, else 4-bit; 4-bit decoder. CPU: 8-bit throughout.
const GPU_DTYPE = (f16) => ({ encoder_model: f16 ? "fp16" : "q4", decoder_model_merged: "q4" });
const CPU_DTYPE = "q8";

async function load(modelKey) {
  if (asr && asrKey === modelKey) return;
  tf ??= await import(TRANSFORMERS_URL);
  tf.env.remoteHost = HF_HOST;
  tf.env.allowLocalModels = false;

  const files = {};
  const progress_callback = (p) => {
    if (p.status === "progress" && p.total) {
      files[p.file] = { loaded: p.loaded, total: p.total };
      const all = Object.values(files);
      post({ type: "status", phase: "model", loaded: all.reduce((a, f) => a + f.loaded, 0), total: all.reduce((a, f) => a + f.total, 0) });
    }
  };

  const id = WHISPER_MODELS[modelKey].id;
  const { gpu, f16 } = await gpuInfo();
  try {
    asr = await tf.pipeline("automatic-speech-recognition", id, gpu
      ? { device: "webgpu", dtype: GPU_DTYPE(f16), progress_callback }
      : { device: "wasm", dtype: CPU_DTYPE, progress_callback });
    backend = gpu ? "webgpu" : "wasm";
  } catch (e) {
    if (!gpu) throw e;
    console.warn("WebGPU failed, retrying on CPU:", e);
    asr = await tf.pipeline("automatic-speech-recognition", id, { device: "wasm", dtype: CPU_DTYPE, progress_callback });
    backend = "wasm";
  }
  asrKey = modelKey;
}

const rms = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / (a.length || 1)); };

// Whisper invents text on music without singing; drop the usual suspects.
const JUNK = /^[\s♪♫🎵🎶.,!?…\-–—*()[\]]*$|^\s*\(?\[?(music|instrumental|applause|silence|laughs?|singing|humming)\]?\)?\s*$|thank(s| you) for watching|subscribe|subtitles? by|amara\.org/i;

// Whisper sometimes loops on instrumental parts ("word word word …") or splits a character in half (U+FFFD).
export function looksLikeLoop(text) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 6) return false;
  const unique = new Set(words).size;
  if (unique / words.length < 0.2) return true;          // almost all the same word(s)
  let run = 1;
  for (let i = 1; i < words.length; i++) {                // one word repeated 6+ times in a row
    run = words[i] === words[i - 1] ? run + 1 : 1;
    if (run >= 6) return true;
  }
  return false;
}

export function cleanText(raw) {
  return (raw || "").replace(/\uFFFD+/g, "").replace(/\s+/g, " ").trim();
}

function cleanLines(chunks, offset) {
  const out = [];
  for (const c of chunks || []) {
    const text = cleanText(c.text);
    if (!text || JUNK.test(text) || looksLikeLoop(text)) continue;
    const [s, e] = c.timestamp || [0, null];
    const start = offset + (s ?? 0);
    const end = offset + (e ?? s + 3);
    const prev = out[out.length - 1];
    if (prev && prev.text.toLowerCase() === text.toLowerCase() && start - prev.end < 1) { prev.end = end; continue; }
    out.push({ start: +start.toFixed(2), end: +Math.max(end, start + 0.5).toFixed(2), text });
  }
  return out;
}

self.onmessage = async (e) => {
  if (e.data?.type !== "run") return;
  const { audio, model, language } = e.data;
  let step = "engine";
  try {
    post({ type: "status", phase: "init" });
    step = "model";
    await load(model);

    step = "transcribe";
    const total = Math.ceil(audio.length / (CHUNK * SR));
    const songRms = rms(audio);
    const lines = [];
    const started = performance.now();
    for (let i = 0; i < total; i++) {
      const piece = audio.subarray(i * CHUNK * SR, Math.min(audio.length, (i + 1) * CHUNK * SR));
      // Skip near-silent chunks (common with a vocals stem) — saves time and avoids invented text.
      if (piece.length > SR && rms(piece) > songRms * 0.15) {
        // Always pass the language and task explicitly: without them Whisper may *translate* to English.
        const out = await asr(piece, { return_timestamps: true, task: "transcribe", language });
        lines.push(...cleanLines(out.chunks, i * CHUNK));
      }
      const done = (i + 1) / total;
      const elapsed = (performance.now() - started) / 1000;
      post({ type: "status", phase: "transcribe", backend, progress: done, part: i + 1, parts: total, eta: elapsed / done - elapsed, lines: lines.length });
    }
    // Did the browser actually keep the model files? (Cache writes fail silently when storage is short.)
    let cached = null;
    try {
      const keys = await (await caches.open("transformers-cache")).keys();
      cached = keys.some((k) => k.url.includes(WHISPER_MODELS[model].id) && k.url.endsWith(".onnx"));
    } catch {}
    post({ type: "done", lines, backend, cached });
  } catch (err) {
    console.error(err);
    post({ type: "error", step, message: String(err?.message || err) });
  }
};
