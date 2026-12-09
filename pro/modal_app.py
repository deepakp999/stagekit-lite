"""StageKit Pro — GPU stem separation on Modal (https://modal.com).

Deploy:   modal deploy pro/modal_app.py
Needs a Modal secret named "stagekit-pro" with:
    PRO_TOKEN=<a long random string>      # the browser sends this as "Authorization: Bearer ..."
Optional in the same secret:
    ALLOWED_ORIGINS=https://stagekit.lumivoxx.com,https://*.workers.dev

Endpoints (served by FastAPI on the GPU container):
    GET  /health                          -> {"ok": true, "models": {...}}
    POST /separate?model=4stems|6stems    body: the audio file (raw bytes)
                                          -> application/zip of FLAC stems + meta.json
The uploaded song only exists in memory while it's processed; nothing is written to disk or kept.
"""
import os
import pathlib

import modal

HERE = pathlib.Path(__file__).parent

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install("torch==2.5.1", "torchaudio==2.5.1", "demucs==4.0.1", "soundfile", "numpy<2", "fastapi[standard]")
    # Bake the model weights into the image so cold starts don't download them.
    .run_commands("python -c \"from demucs.pretrained import get_model; get_model('htdemucs_ft'); get_model('htdemucs_6s')\"")
    .add_local_file(HERE / "separate_core.py", "/root/separate_core.py")
    .add_local_file(HERE / "api.py", "/root/api.py")
)

app = modal.App("stagekit-pro", image=image)


@app.cls(
    gpu="L4",                      # good price/performance; "T4" is cheaper and slower, "A10G" faster
    timeout=600,
    scaledown_window=120,          # keep a warm GPU for 2 min after the last song, then scale to zero
    max_containers=3,              # hard cap on parallel GPUs (and on cost)
    secrets=[modal.Secret.from_name("stagekit-pro")],
)
@modal.concurrent(max_inputs=1)
class Pro:
    @modal.enter()
    def warm(self):
        import separate_core as core
        for key in core.MODELS:           # load both models onto the GPU once per container
            core.load(key, "cuda")

    @modal.asgi_app()
    def web(self):
        from api import make_api
        return make_api(
            os.environ["PRO_TOKEN"],
            os.environ.get("ALLOWED_ORIGINS", "https://stagekit.lumivoxx.com,https://*.workers.dev,http://localhost:8765"),
            "cuda",
        )
