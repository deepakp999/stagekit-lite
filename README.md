# 🎚️ StageKit Lite

**A free practice tool for musicians and singers that runs entirely in your browser.**
Change a song's key to suit your voice, slow it down to learn a part, loop a tricky section, mute or solo stems, and download your own version. No sign-up, no uploads: your audio never leaves your device.

**Live site:** https://stagekit.lumivoxx.com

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
| **Add songs** | Drop one full song, or several stems at once (vocals, drums, bass, …) and they become one multitrack song. Accepts MP3, WAV, FLAC, M4A/AAC, OGG and Opus. |
| **Key change** | Shift every track ±6 semitones without changing the speed. |
| **Speed** | 50–150% (presets 50 / 75 / 90 / 100 / 110%) without changing the key. |
| **A–B loop** | Mark the start and end of a section and it repeats while you practise. It stays on the same part of the song when you change speed. |
| **Mixer** | Volume, mute and solo for each track. All tracks stay sample-locked. |
| **Download my version** | Exports exactly what you hear (key, speed, volumes, mutes) as a WAV file. |
| **Song library** | Songs and their settings are saved in your browser, so they're there next time. Rename or delete any time. |
| **Works on phones** | Responsive layout for mobile and tablet. |

## How to use it

1. **Add a song.** Drag a file onto the page or click **Add song**. Have stems? Select or drop them all together.
2. **Make it fit you.** Use **Lower / Higher** to change the key (singers: go down if the high notes strain), or tap a speed preset to slow it down.
3. **Practise.** Press **A** at the start of a tricky part and **B** at the end to loop it. Mute a stem and play or sing along.
4. **Download.** Click **Download my version** to save your mix as a WAV.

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
- Only use music you have the right to use.

## Browser support

Latest **Chrome, Edge, Firefox and Safari** on desktop and mobile. Requires Web Audio, Web Workers (module workers) and IndexedDB. Very long songs or many stems use a lot of memory; phones may struggle with songs over ~10 minutes.

## How it works

StageKit Lite is a static site with **no build step, no framework and no backend**.

- **Playback & mixing:** the Web Audio API. Each track is decoded to an `AudioBuffer`, played through its own gain node, and all tracks start on the same clock so they stay in sync.
- **Key & speed:** [SoundTouchJS](https://github.com/cutterbl/SoundTouchJS) renders each track in its own **Web Worker**, so the page stays responsive. Input is padded so the end of the song isn't clipped, and output is trimmed to the exact expected length.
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
js/ads.js               Google AdSense loader (publisher ID + optional slot IDs)
vendor/soundtouch.js    SoundTouchJS 0.3.0 (LGPL-2.1, unmodified)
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

## Ads

Ads are configured in [`js/ads.js`](js/ads.js):

- `ADSENSE_CLIENT`: the AdSense publisher ID (already set).
- `SLOTS`: optional ad-unit IDs for the sidebar and content slots. Without them, AdSense **Auto ads** decides placement.

The domain's `ads.txt` is served at `lumivoxx.com/ads.txt` and covers all `lumivoxx.com` subdomains.

## Roadmap

- [x] Practice player: key, speed, mixer, local library, WAV export
- [x] A–B loop, speed presets, help dialog, mobile layout
- [ ] **Stem separation in the browser** (Demucs via ONNX Runtime Web): split a full song into vocals, drums, bass and other
- [ ] **Chord detection** (Essentia.js)
- [ ] **Lyrics transcription** (Whisper via Transformers.js)
- [ ] Waveform view and MP3 export
- [ ] Offline support (PWA)

## Contributing

Issues and pull requests are welcome. Keep it dependency-light and fully client-side: no feature should upload user audio to a server.

## License

App code: [MIT](LICENSE).
`vendor/soundtouch.js` is [SoundTouchJS](https://github.com/cutterbl/SoundTouchJS), licensed under LGPL-2.1. See [`vendor/soundtouch-LICENSE.txt`](vendor/soundtouch-LICENSE.txt).
