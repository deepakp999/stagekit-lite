# 🎚️ StageKit Lite

**A free practice tool for musicians and singers that runs entirely in your browser.**
Split any song into vocals, drums, bass and other with an AI model that runs on your device, change the key to suit your voice, slow it down to learn a part, loop a tricky section, and download your own version. No sign-up, no uploads: your audio never leaves your device.

**▶ Try it:** https://stagekit.lumivoxx.com · free, no sign-up, works on phones

[![StageKit Lite: remove vocals, change key, slow down, chords and lyrics](og.jpg)](https://stagekit.lumivoxx.com)

If StageKit helps you practise, please ⭐ **star this repo**: it helps other musicians find it.

---

## Contents

- [Features](#features)
- [How to use it](#how-to-use-it)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Privacy](#privacy)
- [Browser support](#browser-support)
- [How it works](#how-it-works)
- [Project structure](#project-structure)
- [Run locally](#run-locally)
- [Deploy](#deploy)
- [Ads](#ads)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)

---

## Features

| Feature | What it does |
|---|---|
| **Split into stems** | One click separates a full song into **Vocals, Drums, Bass and Other** with Meta's HTDemucs v4 model, running in your browser on the GPU (WebGPU) or CPU. The ~180 MB model downloads once and is cached. You can go back to the full mix at any time. |
| **Clean vocals + music** | The best-quality 2-stem split, using **UVR-MDX-NET-Inst_HQ_3** from the [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui) team (~67 MB, WebGPU or CPU). On our test mix it scores about 20 dB per stem, against ~15 dB for the 4-stem model and ~11 dB for the light split. Desktop only. |
| **Vocals + music (quick)** | A lighter split into just **Vocals** and **Music** with Deezer's Spleeter (~52 MB, CPU, low memory). It's the main option on **phones**, where the 4-stem model doesn't fit, and is plenty for karaoke and sing-along. About 20× faster than real time. |
| **Lyrics (optional)** | Turn on **Lyrics** to write out the words with Whisper running on your device (Standard ~75–145 MB or Better for Indian languages ~250–410 MB depending on GPU/CPU, downloaded once). Uses the vocals stem when available. Lines highlight as the song plays, tap to jump, edit to fix mistakes. **Find official lyrics** opens a licensed lyrics site. Nothing is uploaded and the site never hosts lyrics. |
| **Chords (optional)** | Turn on **Show chords** to see the current and next chord, a tappable chord strip and the song's key. Chords follow your key change. Off by default, so singers don't see it. |
| **Add songs** | Drop one full song, or several stems at once (vocals, drums, bass, …) and they become one multitrack song. Accepts MP3, WAV, FLAC, M4A/AAC, OGG and Opus. |
| **Key change** | Shift every track ±6 semitones without changing the speed. |
| **Speed** | 50–150% (presets 50 / 75 / 90 / 100 / 110%) without changing the key. |
| **A–B loop** | Mark the start and end of a section and it repeats while you practise. It stays on the same part of the song when you change speed. |
| **Mixer** | Volume, mute and solo for each track. All tracks stay sample-locked. |
| **Download my version** | Exports exactly what you hear (key, speed, volumes, mutes) as a WAV file. |
| **Save & restore** | **💾 Save song + stems** downloads one `.stagekit.zip` with the song, its stems, chords, lyrics and settings. Drop it back in any time (or on another device) to get everything back without re-splitting. It's a normal ZIP, so the stems can also be unzipped and used in any DAW. **Clear all songs** frees space, with a warning to save first. |
| **Google Drive (optional)** | **Connect Google Drive**, then **☁️ Save to Drive** to keep a song with its stems in a *StageKit* folder in your own Drive. Open it on any other device from the ☁️ Google Drive list, or pick your own audio files anywhere in Drive with **📂 Choose songs from Drive**, e.g. split on a laptop, play on your phone at the gig, then remove it from the browser. Uses the narrow `drive.file` permission (StageKit only sees files it created). |
| **Song library** | Songs and their settings are saved in your browser, so they're there next time. Rename or delete any time. |
| **Works on phones** | Responsive layout for mobile and tablet. |

## How to use it

1. **Add a song.** Drag a file onto the page or click **Add song**. Have stems? Select or drop them all together.
2. **Make it fit you.** Use **Lower / Higher** to change the key (singers: go down if the high notes strain), or tap a speed preset to slow it down.
3. **Split into stems (optional).** On a full song, click **Separate stems**. The first time, the AI model (~180 MB) downloads; after that it's instant to start. With a GPU a song takes about 1–3 minutes; CPU-only can take 10+ minutes. You can keep listening while it works.
4. **Practise.** Press **A** at the start of a tricky part and **B** at the end to loop it. Mute a stem and play or sing along.
5. **Download.** Click **Download my version** to save your mix as a WAV.

Changing key or speed takes a few seconds per song while the audio is processed; a progress indicator shows at the top.

## Keyboard shortcuts

| Key | Action |
|---|---|
| <kbd>Space</kbd> | Play / pause |
| <kbd>←</kbd> / <kbd>→</kbd> | Back / forward 5 seconds |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Key up / down one semitone |
| <kbd>A</kbd> / <kbd>B</kbd> | Set loop start / end |
| <kbd>Esc</kbd> | Clear the loop |

## Privacy

- All audio processing happens **on your device** in the browser. Files are never uploaded.
- Songs are stored in your browser's IndexedDB. Delete them from the song list or by clearing this site's data.
- The site shows Google AdSense ads, which use cookies. See [privacy.html](privacy.html).
- Lyrics are transcribed from your own file on your device and shown only to you. StageKit Lite does not host, store or distribute lyrics. **Find official lyrics** links to a licensed provider.
- Only use music you have the right to use.

## Browser support

Latest **Chrome, Edge, Firefox and Safari** on desktop and mobile. Requires Web Audio, Web Workers (module workers) and IndexedDB. Very long songs or many stems use a lot of memory; phones may struggle with songs over ~10 minutes.

**Stem separation** is fastest in **Chrome or Edge on a laptop/desktop with WebGPU**. Without WebGPU it runs single-threaded on the CPU (roughly 3–4× the song's length or more). It needs about 1–2 GB of free memory for a typical song, so it may fail on phones.

## How it works

StageKit Lite is a static site with **no build step, no framework and no backend**.

- **Playback & mixing:** the Web Audio API. Each track is decoded to an `AudioBuffer`, played through its own gain node, and all tracks start on the same clock so they stay in sync.
- **Key & speed:** [SoundTouchJS](https://github.com/cutterbl/SoundTouchJS) renders each track in its own **Web Worker**, so the page stays responsive. Input is padded so the end of the song isn't clipped, and output is trimmed to the exact expected length.
- **Stem separation:** [HTDemucs v4](https://github.com/facebookresearch/demucs) exported to ONNX ([demucs-web](https://github.com/timcsy/demucs-web)) runs in a Web Worker with [ONNX Runtime Web](https://onnxruntime.ai/), on **WebGPU** when available and WebAssembly otherwise. The song is resampled to 44.1 kHz, processed in overlapping ~7.8 s segments and cross-faded back together. The model is fetched from Hugging Face and kept in Cache Storage; ONNX Runtime loads from jsDelivr. Neither is hosted by this site.
- **Clean separation:** UVR-MDX-NET-Inst_HQ_3 (ONNX) in a Web Worker. Each ~5.9 s chunk gets a 6144-point STFT (mixed-radix 3×2048 FFT in `js/fft6144.js`, hop 1024, 3072 bins × 256 frames), the model predicts the instrumental spectrogram, which is inverted and scaled by 1.022; vocals = mix − instrumental. Chunk edges (3072 samples) are trimmed and overlapped so there are no seams.
- **Light separation:** [Spleeter](https://github.com/deezer/spleeter) 2-stems (int8 ONNX from [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)) in a Web Worker on WebAssembly: 4096-point STFT, both models predict magnitudes for 512-frame blocks (~12 s), a soft ratio mask is applied to the full spectrum (extended above 11 kHz) and overlap-added back. Music = mix − vocals, so nothing is lost. Memory stays flat regardless of song length. On a speech+music test mix it improves each stem by ~11 dB.
- **Chords & key:** our own detector (no extra libraries), run in a Web Worker: the harmony tracks (bass + other when stems exist, else the full mix) are mixed to mono at 11 kHz, turned into 12-note chroma with an FFT, matched against 24 major/minor triad templates, and smoothed with a Viterbi pass so chords don't flicker. The key comes from which key's chords cover the most time, weighting the home chord. Results are saved with the song. A 4-minute song takes about 1–2 seconds.
- **Lyrics:** [Whisper](https://github.com/openai/whisper) (base or small, ONNX) via [Transformers.js](https://github.com/huggingface/transformers.js) in a Web Worker, on WebGPU when available. The vocals stem (or full mix) is resampled to 16 kHz and transcribed in 30 s windows with timestamps. Near-silent windows are skipped and typical Whisper filler on instrumental parts ("Thank you for watching", music symbols) is filtered out. Model files are served through the site's own `/hf/` route (allow-listed repos only). Lyrics are stored with the song in the browser and are never sent anywhere.
- **Loop:** the playhead is checked every animation frame and jumps back to the loop start at the loop end.
- **Export:** an `OfflineAudioContext` renders the current mix, which is encoded to 16-bit WAV in the browser.
- **Storage:** songs (original file blobs) and per-song settings live in IndexedDB.

## Project structure

```
index.html              App page (layout, help dialog)
privacy.html            Privacy policy (required for AdSense)
style.css               Styles (dark theme, responsive)
js/app.js               UI: library, player, mixer, loop, shortcuts
js/engine.js            Audio engine: multitrack playback, key/tempo, WAV export
js/stretch-worker.js    Web Worker: SoundTouch pitch/tempo rendering
js/store.js             IndexedDB song library
js/zip.js               Minimal stored-ZIP writer/reader on Blobs (save & restore songs)
js/drive.js             Google Drive sync (Google Identity Services + Drive API v3, drive.file scope)
js/separate.js          Stem separation: decode at 44.1 kHz, run worker, build WAV stems
js/separate-worker.js   Web Worker: model download/cache, ONNX Runtime (WebGPU/WASM), HTDemucs
js/config.js            Model and ONNX Runtime URLs
js/model-cache.js       Download a model once, streaming to Cache Storage (disk)
js/lite-separate-worker.js  Web Worker: Spleeter vocals/music split (block STFT + soft mask)
js/mdx-worker.js            Web Worker: UVR MDX-Net "clean" vocals/music split
js/fft6144.js               6144-point real FFT used by the MDX worker
js/chords.js            Chord + key detection (chroma, triad templates, Viterbi)
js/chords-worker.js     Web Worker wrapper for chord detection
js/lyrics-worker.js     Web Worker: Whisper transcription (Transformers.js), progress, filtering
worker.js               Cloudflare Worker: serves AI model files from this site (/models, /hf), everything else as static files
wrangler.jsonc          Cloudflare Workers config (static assets + preview builds)
js/ads.js               Google AdSense loader (publisher ID + optional slot IDs)
vendor/soundtouch.js    SoundTouchJS 0.3.0 (LGPL-2.1, unmodified)
vendor/demucs/          demucs-web 1.0.2 processor + FFT (MIT, unmodified)
```

## Run locally

Module workers don't load from `file://`, so serve the folder with any static server:

```sh
git clone https://github.com/deepakp999/stagekit-lite.git
cd stagekit-lite
python3 -m http.server 8000
# open http://localhost:8000
```

Ads never load on `localhost`.

## Deploy

Any static host works. The live site uses **Cloudflare Pages**:

1. Workers & Pages → Create → Pages → Connect to Git → `deepakp999/stagekit-lite`
2. Framework preset: *None* · Build command: *(empty)* · Output directory: `/`
3. Custom domain: `stagekit.lumivoxx.com`

Every push to `main` deploys automatically.

## Google Drive setup (one time)

Drive sync needs a Google OAuth **Web client ID** (public, not a secret). Until it's set, the feature is hidden.

1. https://console.cloud.google.com → create a project (e.g. *StageKit Lite*).
2. **APIs & Services → Library →** enable **Google Drive API**.
3. **Google Auth Platform → Branding:** app name *StageKit Lite*, support email, app home page `https://stagekit.lumivoxx.com`, privacy policy `https://stagekit.lumivoxx.com/privacy.html`, authorised domain `lumivoxx.com`.
4. **Audience:** External. While in *Testing*, add your Google account(s) as test users. **Publish** the app when you're ready for everyone (`drive.file` is a non-sensitive scope, so no security review is needed; Google may verify the branding).
5. **Data access → Add scopes:** `.../auth/drive.file`.
6. **Clients → Create client → Web application.** Authorised JavaScript origins: `https://stagekit.lumivoxx.com` (add a preview URL too if you test there). No redirect URIs needed.
7. Copy the client ID (`….apps.googleusercontent.com`) into `GOOGLE_CLIENT_ID` in `js/config.js` and push.
8. **Choosing your own Drive files (Google Picker):** enable the **Google Picker API**, then **Credentials → Create credentials → API key**. Restrict it to *Websites* `https://stagekit.lumivoxx.com/*` and to the *Google Picker API*. Put it in `GOOGLE_API_KEY` in `js/config.js` (`GOOGLE_APP_ID` is the project number, the digits at the start of the client ID).

With `drive.file`, StageKit sees only files it created (its *StageKit* folder) plus files the user picks in the Google Picker. Songs you uploaded to Drive yourself appear through **📂 Choose songs from Drive**.

## Ads

Ads are configured in [`js/ads.js`](js/ads.js):

- `ADSENSE_CLIENT`: the AdSense publisher ID (already set).
- `SLOTS`: optional ad-unit IDs for the sidebar and content slots. Without them, AdSense **Auto ads** decides placement.

The domain's `ads.txt` is served at `lumivoxx.com/ads.txt` and covers all `lumivoxx.com` subdomains.

## Free and open source

StageKit Lite stays free and open source: everything runs in your browser, nothing is uploaded. Cloud-GPU separation (6 stems with guitar and piano) is planned for the separate StageKit mobile app.

## Roadmap

- [x] Practice player: key, speed, mixer, local library, WAV export
- [x] A–B loop, speed presets, help dialog, mobile layout
- [x] **Stem separation in the browser** (HTDemucs via ONNX Runtime Web, WebGPU/WASM)
- [x] **Chord & key detection** (optional, major/minor)
- [x] **Lyrics transcription** (Whisper via Transformers.js) + link to licensed lyrics
- [ ] Waveform view and MP3 export
- [ ] Offline support (PWA)

## Contributing

Issues and pull requests are welcome. Keep it dependency-light and fully client-side: no feature should upload user audio to a server.

## License

App code: [MIT](LICENSE).
The half-precision UVR model served from `models/` is a converted copy of UVR-MDX-NET-Inst_HQ_3 (MIT); see [`models/NOTICE.txt`](models/NOTICE.txt). Terms of use: [`terms.html`](terms.html).

`vendor/soundtouch.js` is [SoundTouchJS](https://github.com/cutterbl/SoundTouchJS), licensed under LGPL-2.1. See [`vendor/soundtouch-LICENSE.txt`](vendor/soundtouch-LICENSE.txt).
`vendor/demucs/` is from [demucs-web](https://github.com/timcsy/demucs-web) (MIT). The HTDemucs model weights are by Meta ([facebookresearch/demucs](https://github.com/facebookresearch/demucs), MIT). The "clean" split uses UVR-MDX-NET-Inst_HQ_3 by the [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui) team and its developers (MIT); the model is fetched from UVR's official [model repository](https://github.com/TRvlvr/model_repo). Spleeter models are by Deezer ([deezer/spleeter](https://github.com/deezer/spleeter), MIT), ONNX export by [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx).
