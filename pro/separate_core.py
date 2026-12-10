"""StageKit Pro: server-side stem separation with Meta's Demucs (MIT).

Pure Python, no web framework, so it can be tested locally on CPU and reused by the
Modal GPU service (modal_app.py).
"""
from __future__ import annotations

import io
import json
import subprocess
import time
import zipfile

import numpy as np
import soundfile as sf
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

SR = 44100

# name -> (demucs model, human label). Both models are MIT-licensed.
MODELS = {
    "4stems": ("htdemucs_ft", "4 stems, studio quality"),
    "6stems": ("htdemucs_6s", "6 stems (adds guitar & piano)"),
}

_cache: dict[str, torch.nn.Module] = {}


def load(model_key: str, device: str) -> torch.nn.Module:
    name = MODELS[model_key][0]
    if name not in _cache:
        m = get_model(name)
        m.to(device).eval()
        _cache[name] = m
    return _cache[name]


def decode(data: bytes) -> np.ndarray:
    """Any audio format -> float32 stereo at 44.1 kHz, shape (2, n). Uses ffmpeg."""
    out = subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
         "-f", "f32le", "-ac", "2", "-ar", str(SR), "pipe:1"],
        input=data, capture_output=True, check=True, timeout=120,
    ).stdout
    return np.frombuffer(out, dtype=np.float32).reshape(-1, 2).T.copy()


def separate(data: bytes, model_key: str = "4stems", device: str | None = None, max_minutes: float = 12) -> bytes:
    """Return a ZIP (stored, no compression) of 16-bit FLAC stems plus meta.json."""
    if model_key not in MODELS:
        raise ValueError(f"unknown model {model_key!r}")
    device = device or ("cuda" if torch.cuda.is_available() else "cpu")
    t0 = time.time()
    log = lambda msg: print(f"[stagekit] {time.time() - t0:6.1f}s {msg}", flush=True)
    log(f"start {model_key} on {device} (cuda available: {torch.cuda.is_available()}), upload {len(data)/1e6:.1f} MB")
    wav = decode(data)
    seconds = wav.shape[1] / SR
    log(f"decoded {seconds:.0f} s of audio")
    if seconds > max_minutes * 60:
        raise ValueError(f"song is {seconds/60:.1f} min; the limit is {max_minutes:.0f} min")

    model = load(model_key, device)
    x = torch.from_numpy(wav)
    ref = x.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    x = (x - mean) / std
    with torch.no_grad():
        out = apply_model(model, x[None].to(device), shifts=1, split=True, overlap=0.25, progress=False)[0]
    out = (out * std + mean).cpu().numpy()   # (sources, 2, n)
    t_model = time.time() - t0
    log("model done")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        for name, stem in zip(model.sources, out):
            f = io.BytesIO()
            sf.write(f, np.clip(stem.T, -1, 1), SR, format="FLAC", subtype="PCM_16")
            z.writestr(f"{name}.flac", f.getvalue())
        z.writestr("meta.json", json.dumps({
            "model": MODELS[model_key][0], "stems": list(model.sources), "device": device,
            "duration": round(seconds, 2), "separate_seconds": round(t_model, 2),
            "total_seconds": round(time.time() - t0, 2),
        }))
    log(f"zip ready, {buf.tell()/1e6:.0f} MB")
    return buf.getvalue()


if __name__ == "__main__":  # quick local test: python separate_core.py song.mp3 [4stems|6stems]
    import sys
    data = open(sys.argv[1], "rb").read()
    z = separate(data, sys.argv[2] if len(sys.argv) > 2 else "4stems")
    open("stems.zip", "wb").write(z)
    print(zipfile.ZipFile(io.BytesIO(z)).read("meta.json").decode())
