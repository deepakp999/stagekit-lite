// External resources for stem separation. Both are large, so they come from CDNs, not from this site.
export const ORT_VERSION = "1.31.1";
export const ORT_WASM_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
export const ORT_URL = `${ORT_WASM_BASE}ort.all.min.mjs`;

// HTDemucs v4 (Meta, MIT) exported to ONNX by timcsy/demucs-web. ~180 MB, downloaded once and cached.
export const MODEL_URL = "https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx";
export const MODEL_SIZE_MB = 180;
export const MODEL_CACHE = "stagekit-lite-models-v1";
