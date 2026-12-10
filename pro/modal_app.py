"""StageKit Pro — GPU stem separation on Modal (https://modal.com).

Deploy:   python -m modal deploy pro/modal_app.py
Needs a Modal secret named "stagekit-pro" with:
    PRO_TOKEN=<a long random string>      # the browser sends this as "Authorization: Bearer ..."
Optional in the same secret:
    ALLOWED_ORIGINS=https://stagekit.lumivoxx.com,https://*.workers.dev

Design: a small CPU web container takes the upload and starts a GPU job (spawn), returning a job
id at once. The browser polls; finished stems are written to a private Volume, handed out once,
then deleted. A cleanup job deletes anything left behind after an hour. The song itself only
exists in memory while it's processed.
"""
import os
import pathlib
import time

import modal

HERE = pathlib.Path(__file__).parent
RESULTS = "/results"

gpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install("torch==2.5.1", "torchaudio==2.5.1", "demucs==4.0.1", "soundfile", "numpy<2")
    # Bake the model weights into the image so cold starts don't download them.
    .run_commands("python -c \"from demucs.pretrained import get_model; get_model('htdemucs_ft'); get_model('htdemucs_6s')\"")
    .add_local_file(HERE / "separate_core.py", "/root/separate_core.py")
)
web_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install("fastapi[standard]")
    .add_local_file(HERE / "api.py", "/root/api.py")
)

app = modal.App("stagekit-pro")
results = modal.Volume.from_name("stagekit-pro-results", create_if_missing=True)


@app.cls(
    image=gpu_image,
    gpu="L4",                      # good price/performance; "T4" is cheaper and slower, "A10G" faster
    timeout=900,
    scaledown_window=120,          # keep a warm GPU for 2 min after the last song, then scale to zero
    max_containers=3,              # hard cap on parallel GPUs (and on cost)
    volumes={RESULTS: results},
)
class Pro:
    @modal.enter()
    def warm(self):
        import separate_core as core
        for key in core.MODELS:           # load both models onto the GPU once per container
            core.load(key, "cuda")

    @modal.method()
    def run(self, job: str, data: bytes, model: str) -> str:
        import separate_core as core
        try:
            z = core.separate(data, model, "cuda")
        except Exception as e:  # noqa: BLE001  (bad file, too long...)
            return f"error:{str(e)[:300]}"
        path = pathlib.Path(RESULTS) / f"{job}.zip"
        path.write_bytes(z)
        results.commit()
        print(f"[stagekit] job {job} saved", flush=True)
        return "done"


class ModalRunner:
    def start(self, data: bytes, model: str) -> str:
        import uuid
        job = uuid.uuid4().hex
        call = Pro().run.spawn(job, data, model)
        return f"{job}.{call.object_id}"

    def poll(self, token: str):
        try:
            job, call_id = token.split(".", 1)
            call = modal.FunctionCall.from_id(call_id)
            out = call.get(timeout=0)
        except TimeoutError:
            return "running", None
        except ValueError:
            return "missing", None
        except Exception as e:  # noqa: BLE001  (crashed container, expired call...)
            msg = str(e) or type(e).__name__
            return ("missing", None) if "expired" in msg.lower() or "not found" in msg.lower() else ("error", msg[:300])
        if isinstance(out, str) and out.startswith("error:"):
            return "error", out[6:]
        results.reload()
        path = pathlib.Path(RESULTS) / f"{job}.zip"
        if not path.exists():
            return "missing", None
        z = path.read_bytes()
        path.unlink()                 # hand the stems out once, then delete them
        results.commit()
        return "done", z


@app.function(
    image=web_image,
    timeout=300,
    volumes={RESULTS: results},
    secrets=[modal.Secret.from_name("stagekit-pro")],
)
@modal.concurrent(max_inputs=20)
@modal.asgi_app(label="stagekit-pro-pro-web")  # keep the URL from the first deploy
def web():
    from api import make_api
    return make_api(
        os.environ["PRO_TOKEN"],
        os.environ.get("ALLOWED_ORIGINS", "https://stagekit.lumivoxx.com,https://*.workers.dev,http://localhost:8765"),
        ModalRunner(),
    )


@app.function(image=web_image, schedule=modal.Period(hours=1), volumes={RESULTS: results})
def cleanup():
    """Delete any stems nobody collected within an hour."""
    results.reload()
    cutoff = time.time() - 3600
    for p in pathlib.Path(RESULTS).glob("*.zip"):
        if p.stat().st_mtime < cutoff:
            p.unlink()
    results.commit()
