// Stem separation from the page's side: decode at 44.1 kHz, run the worker, return WAV blobs.
import { MODEL_URL, MODEL_CACHE, SPLEETER, MDX } from "./config.js";
import { isCached } from "./model-cache.js";

// "full" = HTDemucs 4 stems (desktop); "lite" = Spleeter vocals/music (phones, ~52 MB).
const MODES = {
  full: { worker: "./separate-worker.js", stems: ["vocals", "drums", "bass", "other"] },
  lite: { worker: "./lite-separate-worker.js", stems: ["vocals", "music"] },
  clean: { worker: "./mdx-worker.js", stems: ["vocals", "music"] },
};

export async function isCleanModelCached(small = false) {
  if (small) return (await isCached(MDX.small[0], MODEL_CACHE)) && (await isCached(MDX.small[1], MODEL_CACHE));
  return isCached(MDX.url, MODEL_CACHE);
}
export const STEM_ORDER = MODES.full.stems;

export async function isLiteModelCached() {
  return (await isCached(SPLEETER.vocals, MODEL_CACHE)) && (await isCached(SPLEETER.accompaniment, MODEL_CACHE));
}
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
    try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }))); } catch { return false; }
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
export function separate(blob, onStatus, mode = "full", opts = {}) {
  const M = MODES[mode];
  let worker = null;
  let cancelled = false;
  const promise = (async () => {
    onStatus({ phase: "decode" });
    const { left, right, duration } = await decodeAt44k(blob);
    if (cancelled) throw new Error("cancelled");
    onStatus({ phase: "decoded", duration });

    worker = mode === "lite"
      ? new Worker(new URL("./lite-separate-worker.js", import.meta.url), { type: "module" })
      : mode === "clean"
        ? new Worker(new URL("./mdx-worker.js", import.meta.url), { type: "module" })
        : new Worker(new URL("./separate-worker.js", import.meta.url), { type: "module" });
    const wavs = {};
    const result = await new Promise((resolve, reject) => {
      // If the browser kills the worker (usually out of memory) we never hear back: time out instead of hanging.
      let timer = null;
      const alive = (ms) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const err = new Error(`The separation stopped responding for ${Math.round(ms / 60000)} min during the “${lastPhase}” step.`);
          err.step = "timeout";
          reject(err);
        }, ms);
      };
      let lastPhase = "start";
      alive(600_000); // model download on slow connections
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.phase) lastPhase = m.phase;
        // Starting the GPU engine can take several minutes the first time (it compiles for your graphics chip).
        alive(m.phase === "model" || m.phase === "prepare" || m.phase === "init" ? 1_200_000 : 300_000);
        if (m.type === "status") onStatus(m);
        else if (m.type === "stem") wavs[m.name] = new Blob([m.wav], { type: "audio/wav" });
        else if (m.type === "done") { clearTimeout(timer); resolve(m); }
        else if (m.type === "error") { clearTimeout(timer); const err = new Error(m.message); err.step = m.step; reject(err); }
      };
      worker.onerror = (e) => reject(new Error(e.message || "Separation worker failed"));
      worker.postMessage({ type: "run", left, right, cpuOnly: !!opts.cpuOnly, small: !!opts.small, frames: opts.frames || 256 }, [left.buffer, right.buffer]);
    });
    worker.terminate();

    onStatus({ phase: "saving" });
    const stems = M.stems.map((name) => ({
      name: name[0].toUpperCase() + name.slice(1),
      blob: wavs[name],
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
