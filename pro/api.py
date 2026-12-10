"""FastAPI app for StageKit Pro. Shared by the Modal GPU service and local CPU testing.

Jobs, not one long request: the browser uploads the song (POST /jobs) and immediately gets a
job id, then polls GET /jobs/{id} every few seconds. While the GPU works the poll returns JSON
{"status": "running"}; when it's done the poll returns the ZIP of stems once and the stored
result is deleted. Long-held connections can be cut by networks, proxies or a sleeping laptop;
short polls can't.
"""
import fnmatch
import threading
import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

MAX_UPLOAD = 60 * 1024 * 1024
MODELS = {"4stems": "4 stems, studio quality", "6stems": "6 stems (adds guitar & piano)"}


class LocalRunner:
    """Runs jobs in a background thread (local CPU testing). Modal provides its own runner."""

    def __init__(self, device="cpu"):
        self.device, self.jobs, self.lock = device, {}, threading.Lock()

    def start(self, data: bytes, model: str) -> str:
        import separate_core as core
        job = uuid.uuid4().hex
        self.jobs[job] = ("running", None)

        def work():
            try:
                self.jobs[job] = ("done", core.separate(data, model, self.device))
            except Exception as e:  # noqa: BLE001
                self.jobs[job] = ("error", str(e)[:300])
        threading.Thread(target=work, daemon=True).start()
        return job

    def poll(self, job: str):
        state = self.jobs.get(job)
        if state is None:
            return "missing", None
        if state[0] != "running":
            self.jobs.pop(job, None)  # hand the result out once, then forget it
        return state


def make_api(token: str, allowed_origins: str, runner) -> FastAPI:
    allowed = [o.strip() for o in allowed_origins.split(",") if o.strip()]
    api = FastAPI(title="StageKit Pro")
    api.add_middleware(
        CORSMiddleware,
        allow_origin_regex="|".join(fnmatch.translate(o).replace("\\Z", "$") for o in allowed) or "^$",
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization", "Content-Type"],
        max_age=3600,
    )

    def check(request: Request):
        if not token or request.headers.get("authorization") != f"Bearer {token}":
            raise HTTPException(401, "Invalid Pro key")

    @api.get("/health")
    def health():
        return {"ok": True, "models": MODELS, "jobs": True}

    @api.post("/jobs")
    async def start(request: Request, model: str = "4stems"):
        check(request)
        if model not in MODELS:
            raise HTTPException(400, f"Unknown model {model}")
        data = await request.body()
        if not data:
            raise HTTPException(400, "Empty upload")
        if len(data) > MAX_UPLOAD:
            raise HTTPException(413, "File too large (max 60 MB)")
        return {"id": runner.start(data, model)}

    @api.get("/jobs/{job}")
    def poll(job: str, request: Request):
        check(request)
        status, payload = runner.poll(job)
        if status == "running":
            return JSONResponse({"status": "running"}, headers={"Cache-Control": "no-store"})
        if status == "done":
            return Response(payload, media_type="application/zip", headers={"Cache-Control": "no-store"})
        if status == "missing":
            raise HTTPException(404, "Job not found (it may have expired or already been downloaded)")
        raise HTTPException(422, f"Could not process this file: {payload}")

    return api


if __name__ == "__main__":  # local CPU test: PRO_TOKEN=dev python api.py
    import os
    import uvicorn
    uvicorn.run(make_api(os.environ.get("PRO_TOKEN", "dev"),
                         os.environ.get("ALLOWED_ORIGINS", "http://localhost:8765"), LocalRunner("cpu")),
                host="127.0.0.1", port=8790)
