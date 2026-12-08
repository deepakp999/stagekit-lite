// Stem separation from the page's side: decode at 44.1 kHz, run the worker, return WAV blobs.
import { MODEL_URL, MODEL_CACHE } from "./config.js";

export const STEM_ORDER = ["vocals", "drums", "bass", "other"];
const SR = 44100;

export async function isModelCached() {
  try {
    const cache = await caches.open(MODEL_CACHE);
    return !!(await cache.match(MODEL_URL));
  } catch {
    return false;
  }
}

let gpuCheck = null;
export function hasWebGPU() {
  gpuCheck ??= (async () => {
    try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch { return false; }
  })();
  return gpuCheck;
}

async function decodeAt44k(blob) {
  const buf = await blob.arrayBuffer();
  // An OfflineAudioContext at 44.1 kHz decodes (and resamples) straight to the model's rate.
  const ctx = new OfflineAudioContext(2, 1, SR);
  const audio = await ctx.decodeAudioData(buf);
  const left = audio.getChannelData(0).slice();
  const right = (audio.numberOfChannels > 1 ? audio.getChannelData(1) : audio.getChannelData(0)).slice();
  return { left, right, duration: audio.duration };
}

/**
 * Separate a song. Returns { stems: [{ name, blob }], backend, seconds }.
 * onStatus receives the worker's status messages. Call job.cancel() to stop.
 */
export function separate(blob, onStatus) {
  let worker = null;
  let cancelled = false;
  const promise = (async () => {
    onStatus({ phase: "decode" });
    const { left, right, duration } = await decodeAt44k(blob);
    if (cancelled) throw new Error("cancelled");
    onStatus({ phase: "decoded", duration });

    worker = new Worker(new URL("./separate-worker.js", import.meta.url), { type: "module" });
    const result = await new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === "status") onStatus(m);
        else if (m.type === "done") resolve(m);
        else if (m.type === "error") { const err = new Error(m.message); err.step = m.step; reject(err); }
      };
      worker.onerror = (e) => reject(new Error(e.message || "Separation worker failed"));
      worker.postMessage({ type: "run", left, right }, [left.buffer, right.buffer]);
    });
    worker.terminate();

    onStatus({ phase: "saving" });
    const stems = STEM_ORDER.map((name) => ({
      name: name[0].toUpperCase() + name.slice(1),
      blob: wavFromChannels(result.stems[name].left, result.stems[name].right, SR),
    }));
    return { stems, backend: result.backend, seconds: result.seconds };
  })();

  return {
    promise,
    cancel() {
      cancelled = true;
      worker?.terminate();
    },
  };
}

function wavFromChannels(left, right, sr) {
  const n = left.length;
  const data = new DataView(new ArrayBuffer(44 + n * 4));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); data.setUint32(4, 36 + n * 4, true); str(8, "WAVE");
  str(12, "fmt "); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 2, true);
  data.setUint32(24, sr, true); data.setUint32(28, sr * 4, true); data.setUint16(32, 4, true); data.setUint16(34, 16, true);
  str(36, "data"); data.setUint32(40, n * 4, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    let l = Math.max(-1, Math.min(1, left[i])), r = Math.max(-1, Math.min(1, right[i]));
    data.setInt16(o, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    data.setInt16(o + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    o += 4;
  }
  return new Blob([data], { type: "audio/wav" });
}
