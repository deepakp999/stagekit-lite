// Web Worker: light 2-stem separation (Vocals / Music) with Deezer's Spleeter (MIT), int8 ONNX.
// ~52 MB of models and modest memory, so it works on phones. Processes the song in 512-frame blocks
// (~12 s) and overlap-adds the result, so memory stays flat however long the song is.
//
// In:  { type: "run", left, right }    Float32Arrays at 44.1 kHz (transferred)
// Out: { type: "status", phase, ... } | { type: "stem", name, wav } x2 | { type: "done", backend, seconds } | { type: "error", step, message }
import { ORT_URL, ORT_WASM_BASE, SPLEETER, MODEL_CACHE } from "./config.js";
import { fft, ifft } from "../vendor/demucs/fft.js";
import { loadModelBytes } from "./model-cache.js";

const N = 4096, H = 1024, BINS = 1024, HALF = N / 2 + 1, BLOCK = 512, SR = 44100;
const post = (m, t) => self.postMessage(m, t || []);

const win = new Float32Array(N);
for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); // periodic Hann
const OLA = 1.5; // sum of Hann^2 at 75% overlap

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

self.onmessage = async (e) => {
  if (e.data?.type !== "run") return;
  const { left, right } = e.data;
  const chans = [left, right];
  const len = left.length;
  let step = "engine";
  try {
    post({ type: "status", phase: "init" });
    const ort = await import(ORT_URL);
    ort.env.wasm.wasmPaths = ORT_WASM_BASE;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

    step = "model";
    const got = { vocals: 0, accompaniment: 0 };
    const sessions = {};
    for (const name of ["vocals", "accompaniment"]) {
      let bytes = await loadModelBytes(SPLEETER[name], MODEL_CACHE, (p) => {
        if (p.cached) return post({ type: "status", phase: "model", cached: true, loaded: 1, total: 1 });
        got[name] = p.loaded;
        post({ type: "status", phase: "model", loaded: got.vocals + got.accompaniment, total: SPLEETER.mb * 1e6 });
      });
      step = "session";
      sessions[name] = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
      bytes = null;
      step = "model";
    }

    step = "separate";
    post({ type: "status", phase: "prepare" });
    const frames = 1 + Math.floor((len + N) / H);           // centre-padded frames, covering the tail
    const blocks = Math.ceil(frames / BLOCK);
    const voc = [new Float32Array(len), new Float32Array(len)];

    const frameIn = new Float32Array(N), re = new Float32Array(N), im = new Float32Array(N);
    const oRe = new Float32Array(N), oIm = new Float32Array(N);
    const specRe = [new Float32Array(BLOCK * HALF), new Float32Array(BLOCK * HALF)];
    const specIm = [new Float32Array(BLOCK * HALF), new Float32Array(BLOCK * HALF)];
    const mag = new Float32Array(2 * BLOCK * BINS);
    const started = performance.now();

    for (let b = 0; b < blocks; b++) {
      const f0 = b * BLOCK, fN = Math.min(frames, f0 + BLOCK);
      mag.fill(0);
      // 1) STFT of this block's frames (frame f starts at sample f*H - N/2: "centre" padding).
      for (let c = 0; c < 2; c++) {
        const x = chans[c];
        for (let f = f0; f < fN; f++) {
          const s0 = f * H - N / 2;
          for (let i = 0; i < N; i++) {
            const t = s0 + i;
            frameIn[i] = t >= 0 && t < len ? x[t] * win[i] : 0;
          }
          fft(re, im, frameIn, N);
          const row = (f - f0) * HALF;
          specRe[c].set(re.subarray(0, HALF), row);
          specIm[c].set(im.subarray(0, HALF), row);
          const mrow = (c * BLOCK + (f - f0)) * BINS;
          for (let k = 0; k < BINS; k++) mag[mrow + k] = Math.hypot(re[k], im[k]);
        }
      }
      // 2) Both models predict magnitudes for this block.
      const x = new ort.Tensor("float32", mag, [2, 1, BLOCK, BINS]);
      const v = (await sessions.vocals.run({ x })).y.data;
      const a = (await sessions.accompaniment.run({ x })).y.data;
      // 3) Soft vocal mask on the full spectrum, inverse FFT, overlap-add.
      for (let c = 0; c < 2; c++) {
        for (let f = f0; f < fN; f++) {
          const row = (f - f0) * HALF, mrow = (c * BLOCK + (f - f0)) * BINS;
          let mLast = 0;
          for (let k = 0; k < HALF; k++) {
            let m;
            if (k < BINS) {
              const vv = v[mrow + k] ** 2, aa = a[mrow + k] ** 2;
              m = (vv + 5e-11) / (vv + aa + 1e-10);
              mLast = m;
            } else m = mLast; // above ~11 kHz: carry the last mask value so highs aren't lost
            re[k] = specRe[c][row + k] * m;
            im[k] = specIm[c][row + k] * m;
            if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }
          }
          ifft(oRe, oIm, re, im, N);
          const s0 = f * H - N / 2, out = voc[c];
          for (let i = 0; i < N; i++) {
            const t = s0 + i;
            if (t >= 0 && t < len) out[t] += (oRe[i] * win[i]) / OLA;
          }
        }
      }
      const elapsed = (performance.now() - started) / 1000, p = (b + 1) / blocks;
      post({ type: "status", phase: "separate", backend: "wasm", progress: p, currentSegment: b + 1, totalSegments: blocks, eta: elapsed / p - elapsed });
    }
    const seconds = (performance.now() - started) / 1000;
    for (const s of Object.values(sessions)) { try { await s.release(); } catch {} }

    post({ type: "status", phase: "saving" });
    let w = wav16(voc[0], voc[1]);
    post({ type: "stem", name: "vocals", wav: w }, [w]);
    // Music = mix minus vocals (exactly complementary, so nothing is lost).
    for (let c = 0; c < 2; c++) { const m = chans[c], o = voc[c]; for (let i = 0; i < len; i++) o[i] = m[i] - o[i]; }
    w = wav16(voc[0], voc[1]);
    post({ type: "stem", name: "music", wav: w }, [w]);
    post({ type: "done", backend: "wasm", seconds });
  } catch (err) {
    console.error(err);
    post({ type: "error", step, message: String(err?.message || err) });
  }
};
