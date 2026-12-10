# StageKit Pro (beta) — GPU stem separation

Studio-quality stems on a GPU server, as an optional paid tier next to the free in-browser features.

- **Models:** Meta's Demucs, MIT-licensed — `htdemucs_ft` (4 stems, most accurate Demucs) and `htdemucs_6s` (adds guitar and piano).
- **Hosting:** [Modal](https://modal.com) — pay per second of GPU, scales to zero when idle, capped at 3 GPUs.
- **Privacy:** the song is held in memory only while it's processed, then discarded. Nothing is written to disk or kept.
- **Quality (test mix of known speech + music):** vocals 15.6 dB / music 15.1 dB SDR, vs 11.3 / 11.5 dB for the free phone split.

## Files

| File | What it is |
|---|---|
| `separate_core.py` | Decoding (ffmpeg), Demucs separation, FLAC + ZIP output. Runs on CPU or GPU. |
| `api.py` | FastAPI app: `GET /health`, `POST /jobs?model=4stems\|6stems` (upload, returns a job id), `GET /jobs/{id}` (poll; returns the ZIP once when done). Key check, CORS allow-list, size limits. |
| `modal_app.py` | Modal deployment: small CPU web container + GPU worker (models baked in), results Volume (stems handed out once then deleted; hourly cleanup), scaling limits. |
| `../js/pro.js` | Browser side: upload with progress, read the ZIP, hand stems to the app. Hidden until set up with `?pro`. |

## Deploy (Windows PowerShell or any terminal)

1. Create a Modal account at https://modal.com (sign in with GitHub).
2. Install and log in:
   ```sh
   pip install modal
   modal setup
   ```
3. Create the secret with a long random key (keep it private):
   ```sh
   modal secret create stagekit-pro PRO_TOKEN=<long-random-string>
   ```
   Optional: add `ALLOWED_ORIGINS=https://stagekit.lumivoxx.com,https://*.workers.dev` to the same command.
4. Deploy from the repo root:
   ```sh
   modal deploy pro/modal_app.py
   ```
   It prints a URL like `https://<you>--stagekit-pro-pro-web.modal.run`. Check it: open `<URL>/health`.
5. On your phone or laptop, open `https://stagekit.lumivoxx.com/?pro`, paste the URL and the key. The **PRO beta** buttons appear in the split panel on that device only.

To turn Pro off on a device, open `?pro` again and leave the URL empty.

## Test locally (CPU, no Modal)

```sh
pip install demucs soundfile "fastapi[standard]"
cd pro && PRO_TOKEN=dev python api.py          # serves http://127.0.0.1:8790
```
Then open the site locally with `?pro`, URL `http://127.0.0.1:8790`, key `dev`.

## Not built yet

Accounts, credits and payments (Razorpay on the web), per-user rate limits, usage logging, terms of service for uploads.
