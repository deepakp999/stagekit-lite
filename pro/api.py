"""FastAPI app for StageKit Pro. Shared by the Modal GPU service and local CPU testing."""
import fnmatch

from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

import separate_core as core

MAX_UPLOAD = 60 * 1024 * 1024


def make_api(token: str, allowed_origins: str, device: str) -> FastAPI:
    allowed = [o.strip() for o in allowed_origins.split(",") if o.strip()]
    api = FastAPI(title="StageKit Pro")
    api.add_middleware(
        CORSMiddleware,
        allow_origin_regex="|".join(fnmatch.translate(o).replace("\\Z", "$") for o in allowed) or "^$",
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization", "Content-Type"],
        max_age=3600,
    )

    @api.get("/health")
    def health():
        return {"ok": True, "models": {k: v[1] for k, v in core.MODELS.items()}}

    @api.post("/separate")
    async def separate(request: Request, model: str = "4stems"):
        if not token or request.headers.get("authorization") != f"Bearer {token}":
            raise HTTPException(401, "Invalid Pro key")
        if model not in core.MODELS:
            raise HTTPException(400, f"Unknown model {model}")
        data = await request.body()
        if not data:
            raise HTTPException(400, "Empty upload")
        if len(data) > MAX_UPLOAD:
            raise HTTPException(413, "File too large (max 60 MB)")
        try:
            z = await run_in_threadpool(core.separate, data, model, device)
        except ValueError as e:
            raise HTTPException(400, str(e))
        except Exception as e:  # e.g. ffmpeg can't decode the file
            raise HTTPException(422, f"Could not process this file: {str(e)[:200]}")
        return Response(z, media_type="application/zip")

    return api


if __name__ == "__main__":  # local CPU test: PRO_TOKEN=dev python api.py
    import os
    import uvicorn
    uvicorn.run(make_api(os.environ.get("PRO_TOKEN", "dev"),
                         os.environ.get("ALLOWED_ORIGINS", "http://localhost:8765"), "cpu"),
                host="127.0.0.1", port=8790)
