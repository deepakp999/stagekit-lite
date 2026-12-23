// External resources for stem separation. Both are large, so they come from CDNs, not from this site.
export const ORT_VERSION = "1.31.1";
export const ORT_WASM_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
export const ORT_URL = `${ORT_WASM_BASE}ort.all.min.mjs`;

// HTDemucs v4 (Meta, MIT) exported to ONNX by timcsy/demucs-web. ~180 MB, downloaded once and cached.
// On the live site the model is served from our own origin by worker.js (avoids Hugging Face CORS
// issues seen in some regions). Local static servers have no worker, so they fetch from Hugging Face.
const HF_MODEL = "https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx";
const isLocal = /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(self.location.hostname);
export const MODEL_URL = isLocal ? HF_MODEL : new URL("/models/htdemucs_embedded.onnx", self.location.origin).href;
export const MODEL_SIZE_MB = 180;
export const MODEL_CACHE = "stagekit-lite-models-v1";

// Lyrics transcription: Whisper via Transformers.js (Apache-2.0), loaded as an ES module from jsDelivr.
export const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/+esm";
// Model files come through our own origin (/hf/...) on the live site, for the same CORS reason as above.
export const HF_HOST = isLocal ? "https://huggingface.co/" : new URL("/hf/", self.location.origin).href;
// Download sizes are per device type: GPU (WebGPU, 4-bit/fp16 weights) vs CPU (8-bit weights).
export const WHISPER_MODELS = {
  base: { id: "onnx-community/whisper-base", label: "Standard — faster", mb: { gpu: 145, gpu16: 145, cpu: 75 } },
  small: { id: "onnx-community/whisper-small", label: "Better for Indian languages", mb: { gpu: 300, gpu16: 410, cpu: 250 } },
};
export const WHISPER_CACHE = "transformers-cache";

// Light 2-stem separation for phones: Deezer Spleeter (MIT), int8 ONNX export by k2-fsa/sherpa-onnx.
const SPLEETER_REPO = "csukuangfj/sherpa-onnx-spleeter-2stems-int8";
export const SPLEETER = {
  vocals: `${HF_HOST}${SPLEETER_REPO}/resolve/main/vocals.int8.onnx`,
  accompaniment: `${HF_HOST}${SPLEETER_REPO}/resolve/main/accompaniment.int8.onnx`,
  mb: 52,
};

// Google Drive sync: paste the OAuth *Web client ID* from Google Cloud (not a secret). Empty = feature hidden.
export const GOOGLE_CLIENT_ID = "349786562494-ks3pqds58eoo01fpdkuuodb66r6mho87.apps.googleusercontent.com";
// Google Picker (choose your own Drive files): browser API key restricted to the Picker API + this site,
// and the Cloud project number (the digits at the start of the client ID).
export const GOOGLE_API_KEY = "AIzaSyB-36IJlvJb0Za0lUWGShHuvy-o2O4kcBo";
export const GOOGLE_APP_ID = "349786562494";

// Clean 2-stem separation: UVR-MDX-NET-Inst_HQ_3 by the Ultimate Vocal Remover team (MIT; please credit UVR).
// Served from our origin by worker.js (fetched from UVR's official model repository on GitHub).
const MDX_GITHUB = "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx";
export const MDX = {
  url: isLocal ? MDX_GITHUB : new URL("/models/uvr-mdx-net-inst-hq3.onnx", self.location.origin).href,
  mb: 67,
  // Half-precision copy for phones (same quality on our test, half the memory). Static files in /models,
  // split in two because Cloudflare serves at most 25 MB per file.
  small: ["/models/uvr-mdx-inst-hq3-fp16.onnx.part0?v=3", "/models/uvr-mdx-inst-hq3-fp16.onnx.part1?v=3"]
    .map((p) => new URL(p, self.location.origin).href),
  smallMb: 34,
};

// First-visit intro video: a short screen walkthrough with captions burned in and soft background music. It plays when someone
// taps "Watch the 1-minute video" or reopens the intro. Empty = the intro shows only its built-in animation.
export const INTRO_VIDEO = "intro/stagekit-intro.mp4";
export const INTRO_POSTER = "intro/stagekit-intro-poster.jpg";
