// Multitrack player: keeps every stem sample-locked, with per-track volume/mute/solo,
// and key/tempo changes rendered off the main thread (SoundTouch in Web Workers).

export class Engine {
  constructor() {
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.tracks = [];        // { name, original: AudioBuffer, buffer: AudioBuffer, gain, vol, mute, solo, source }
    this.semitones = 0;
    this.tempo = 1;
    this.playing = false;
    this.offset = 0;         // seconds into the (processed) song when paused
    this.startedAt = 0;      // ctx.currentTime when playback (re)started
    this.onEnded = null;
    this._renderId = 0;
  }

  get duration() {
    return this.tracks.reduce((m, t) => Math.max(m, t.buffer.duration), 0);
  }

  // Where the listener actually is: the speakers (and Bluetooth even more) play a little after
  // the audio clock, so anything drawn in time with the music should use this, not position.
  get heard() {
    const p = this.position;
    if (!this.playing) return p;
    const lat = Math.min(0.8, (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) + (this.extraLatency || 0));
    return Math.max(0, p - lat);
  }

  get position() {
    if (!this.playing) return this.offset;
    return Math.min(this.duration, this.offset + (this.ctx.currentTime - this.startedAt));
  }

  async load(tracks) {
    // tracks: [{ name, blob }]
    this.stop();
    const loadId = (this._loadId = (this._loadId || 0) + 1);
    // Decode into a local list and swap it in at the end, so overlapping loads can't mix tracks.
    const list = [];
    for (const t of tracks) {
      const original = await this.ctx.decodeAudioData(await t.blob.arrayBuffer());
      if (loadId !== this._loadId) return false; // a newer song was opened meanwhile
      const gain = this.ctx.createGain();
      gain.connect(this.master);
      list.push({ name: t.name, original, buffer: original, gain, vol: 1, mute: false, solo: false, source: null });
    }
    if (loadId !== this._loadId) return false;
    for (const old of this.tracks) { try { old.gain.disconnect(); } catch {} }
    this.tracks = list;
    this.semitones = 0;
    this.tempo = 1;
    this.offset = 0;
    this._applyGains();
  }

  play() {
    if (this.playing || !this.tracks.length) return;
    // iPhone "interrupts" audio when you switch apps; it must be resumed before anything can play again.
    if (this.ctx.state !== "running") {
      if (this._resuming) return;
      this._resuming = true;
      this.ctx.resume().catch(() => {}).finally(() => { this._resuming = false; if (this.ctx.state === "running") { this.play(); this.onResumed?.(); } });
      return;
    }
    if (this.offset >= this.duration - 0.05) this.offset = 0;
    const when = this.ctx.currentTime + 0.05;
    for (const t of this.tracks) {
      const src = this.ctx.createBufferSource();
      src.buffer = t.buffer;
      src.connect(t.gain);
      src.start(when, Math.min(this.offset, t.buffer.duration));
      t.source = src;
    }
    // One "ended" listener is enough: all sources start together.
    const first = this.tracks[0].source;
    first.onended = () => {
      if (this.playing && first === this.tracks[0]?.source) {
        this.playing = false;
        this.offset = this.duration;
        this.onEnded?.();
      }
    };
    this.startedAt = when;
    this.playing = true;
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.position;
    this._stopSources();
    this.playing = false;
  }

  stop() {
    this._stopSources();
    this.playing = false;
    this.offset = 0;
  }

  seek(seconds) {
    const wasPlaying = this.playing;
    this.pause();
    this.offset = Math.max(0, Math.min(seconds, this.duration));
    if (wasPlaying) this.play();
  }

  setVolume(i, v) { this.tracks[i].vol = v; this._applyGains(); }
  toggleMute(i) { this.tracks[i].mute = !this.tracks[i].mute; this._applyGains(); }
  toggleSolo(i) { this.tracks[i].solo = !this.tracks[i].solo; this._applyGains(); }

  _applyGains() {
    const anySolo = this.tracks.some((t) => t.solo);
    for (const t of this.tracks) {
      const audible = anySolo ? t.solo : !t.mute;
      t.gain.gain.setTargetAtTime(audible ? t.vol : 0, this.ctx.currentTime, 0.015);
    }
  }

  _stopSources() {
    for (const t of this.tracks) {
      if (t.source) {
        t.source.onended = null;
        try { t.source.stop(); } catch {}
        t.source.disconnect();
        t.source = null;
      }
    }
  }

  // Re-render every track at a new key/tempo. Keeps the playhead at the same musical point.
  async setKeyTempo(semitones, tempo, onProgress) {
    const renderId = ++this._renderId;
    const musicalPos = this.position * this.tempo; // seconds in original-time
    const wasPlaying = this.playing;

    let buffers;
    if (semitones === 0 && tempo === 1) {
      buffers = this.tracks.map((t) => t.original);
    } else {
      const progress = this.tracks.map(() => 0);
      buffers = await Promise.all(this.tracks.map((t, i) =>
        this._stretch(t.original, semitones, tempo, (p) => {
          progress[i] = p;
          onProgress?.(progress.reduce((a, b) => a + b, 0) / progress.length);
        })));
    }
    if (renderId !== this._renderId) return false; // a newer change superseded this one

    this.pause();
    this.tracks.forEach((t, i) => (t.buffer = buffers[i]));
    this.semitones = semitones;
    this.tempo = tempo;
    this.offset = Math.min(musicalPos / tempo, this.duration);
    if (wasPlaying) this.play();
    return true;
  }

  _stretch(buf, semitones, tempo, onProgress) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL("./stretch-worker.js", import.meta.url), { type: "module" });
      const left = buf.getChannelData(0).slice();
      const right = (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice();
      worker.onmessage = (e) => {
        if (e.data.progress !== undefined) return onProgress(e.data.progress);
        if (e.data.done) {
          const out = this.ctx.createBuffer(2, Math.max(1, e.data.left.length), buf.sampleRate);
          out.copyToChannel(e.data.left, 0);
          out.copyToChannel(e.data.right, 1);
          onProgress(1);
          worker.terminate();
          resolve(out);
        }
      };
      worker.onerror = (err) => { worker.terminate(); reject(err); };
      worker.postMessage({ id: 0, left, right, semitones, tempo }, [left.buffer, right.buffer]);
    });
  }

  // Render the current mix (key, tempo, volumes, mute/solo) to a WAV Blob.
  async exportMix() {
    const sr = this.tracks[0]?.buffer.sampleRate || 44100;
    const len = Math.ceil(this.duration * sr);
    const off = new OfflineAudioContext(2, len, sr);
    const anySolo = this.tracks.some((t) => t.solo);
    for (const t of this.tracks) {
      const audible = anySolo ? t.solo : !t.mute;
      if (!audible || t.vol === 0) continue;
      const src = off.createBufferSource();
      const g = off.createGain();
      g.gain.value = t.vol;
      src.buffer = t.buffer;
      src.connect(g).connect(off.destination);
      src.start(0);
    }
    return encodeWav(await off.startRendering());
  }
}

export function encodeWav(buffer) {
  const ch = buffer.numberOfChannels, sr = buffer.sampleRate, n = buffer.length;
  const data = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const str = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); data.setUint32(4, 36 + n * ch * 2, true); str(8, "WAVE");
  str(12, "fmt "); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
  data.setUint32(24, sr, true); data.setUint32(28, sr * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true);
  str(36, "data"); data.setUint32(40, n * ch * 2, true);
  const chans = [...Array(ch)].map((_, c) => buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const s = Math.max(-1, Math.min(1, chans[c][i]));
      data.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([data], { type: "audio/wav" });
}
