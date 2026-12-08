# StageKit Lite

Free practice tool for musicians that runs entirely in the browser: change a song's key and tempo, mute or solo stems, and export your mix. No server, no uploads, no accounts — songs are stored only in the visitor's browser (IndexedDB).

## Features

- Add a full song or a set of stems (vocals, drums, bass…) — drag & drop or file picker
- Key change ±6 semitones and tempo 50–150 %, rendered in Web Workers with [SoundTouchJS](https://github.com/cutterbl/SoundTouchJS)
- Mixer: per-track volume, mute, solo; all tracks stay sample-locked
- Export the current mix as WAV
- Library saved in the browser; settings remembered per song

Roadmap: in-browser stem separation (Demucs/ONNX), chord detection (Essentia.js), lyrics (Whisper via Transformers.js), ads.

## Run locally

It's a static site with no build step. Serve the folder with any static server (module workers don't load from `file://`):

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

## Deploy

Any static host works (GitHub Pages, Cloudflare Pages, or Caddy/nginx on a VM). Serve over HTTPS.

## License

App code: MIT. `vendor/soundtouch.js` is SoundTouchJS, LGPL-2.1 — see `vendor/soundtouch-LICENSE.txt`.
