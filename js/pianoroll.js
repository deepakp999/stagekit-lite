import { chordIntervals } from "./chords.js";
// Piano view: a grand staff (melody on the treble/G clef, chords on the bass/F clef) and a
// falling-notes piano roll, both following the song. Plus a small piano synth to play the notes.

const NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const NAMES_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const isBlack = (m) => [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);
// staff step (diatonic position) for a MIDI note; C4 = 0. Sharps sit on the note below, flats on the note above.
const STEP_SHARP = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6], STEP_FLAT = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];
function staffStep(m, flats) {
  const pc = ((m % 12) + 12) % 12, oct = Math.floor(m / 12) - 5;
  return oct * 7 + (flats ? STEP_FLAT : STEP_SHARP)[pc];
}

// Chords become block triads in the bass clef (root between C3 and B3).
// Long chords are struck again at every bar line (when the beat is known), like a pianist would.
export function splitAtBars(chords, beat) {
  if (!beat) return chords;
  const bar = beat.beat * 4, t0 = beat.firstDownbeat - Math.ceil(beat.firstDownbeat / bar) * bar, out = [];
  for (const c of chords) {
    let s = c.start;
    while (s < c.end - 0.05) {
      const next = t0 + (Math.floor((s - t0) / bar + 1e-6) + 1) * bar;
      const e = Math.min(c.end, next);
      const last = out[out.length - 1];
      if (e - s < beat.beat * 0.6 && last && last.root === c.root && last.minor === c.minor && last.q === c.q && last.bass === c.bass && Math.abs(last.end - s) < 0.01) last.end = e; // no slivers
      else if (e - s >= beat.beat * 0.6) out.push({ ...c, start: s, end: e });
      else if (last && Math.abs(last.end - s) < 0.01) last.end = e;
      s = e;
    }
  }
  return out;
}
export function chordNotesForStaff(chords, beat) {
  return splitAtBars(chords, beat).filter((c) => c.root >= 0).map((c) => {
    const r = chordRoot(c.root); // keeps the triad inside the bass staff, below the melody
    return { start: c.start, end: c.end, notes: chordIntervals(c).map((x) => r + x) };
  });
}

export class PianoView {
  constructor(staff, roll) {
    this.staff = staff; this.roll = roll;
    this.melody = []; this.chords = []; this.flats = false;
    this.lookahead = 3;   // seconds of falling notes shown
    this.window = 6;      // seconds of staff shown
  }
  setData(melody, chords, flats) {
    this.melody = melody || []; this.chords = chords || []; this.flats = flats;
    // Low (male) voices read better written an octave up on the treble clef, as in printed vocal parts.
    this.octUp = melodyLift(this.melody);
  }

  _size(c) {
    const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w, h };
  }
  _colors() {
    const cs = getComputedStyle(document.documentElement);
    return { accent: cs.getPropertyValue("--accent").trim() || "#3fd0c0", chord: "#8b6cff", text: cs.getPropertyValue("--text").trim() || "#e8ecf1", muted: cs.getPropertyValue("--muted").trim() || "#8b93a1" };
  }

  draw(t, shift) {
    if (!this.staff.clientWidth) return;
    this._drawStaff(t, shift);
    this._drawRoll(t, shift);
  }

  _drawStaff(t, shift) {
    const { g, w, h } = this._size(this.staff), col = this._colors();
    g.clearRect(0, 0, w, h);
    const gap = Math.min(10, h / 19), mid = h / 2;
    const trebleBottom = mid - gap * 2.2, bassTop = mid + gap * 2.2; // E4 line, A3 line
    // y for staff step: treble bottom line E4 = step 2; bass top line A3 = step -2
    const yOf = (step, bass) => (bass ? bassTop - (step + 2) * gap / 2 : trebleBottom - (step - 2) * gap / 2);
    const left = 54, px = (w - left - 10) / this.window, nowX = left + (w - left) * 0.3;
    const xOf = (s) => nowX + (s - t) * px;
    g.strokeStyle = col.muted; g.globalAlpha = 0.55; g.lineWidth = 1;
    for (let k = 0; k < 5; k++) {
      g.beginPath(); g.moveTo(8, trebleBottom - k * gap); g.lineTo(w - 8, trebleBottom - k * gap); g.stroke();
      g.beginPath(); g.moveTo(8, bassTop + k * gap); g.lineTo(w - 8, bassTop + k * gap); g.stroke();
    }
    g.globalAlpha = 1; g.fillStyle = col.text;
    g.font = `${gap * 6.2}px "Noto Music","Segoe UI Symbol","Apple Symbols",serif`; g.textBaseline = "alphabetic";
    g.fillText("𝄞", 12, trebleBottom + gap * 1.25);
    g.font = `${gap * 3.4}px "Noto Music","Segoe UI Symbol","Apple Symbols",serif`;
    g.fillText("𝄢", 14, bassTop + gap * 2.9);
    // playhead
    g.strokeStyle = col.accent; g.globalAlpha = 0.8; g.lineWidth = 2;
    g.beginPath(); g.moveTo(nowX, trebleBottom - gap * 6); g.lineTo(nowX, bassTop + gap * 6); g.stroke(); g.globalAlpha = 1;
    const head = (m, s, e, bass, color) => {
      const xe = xOf(e); let x = xOf(s);
      if (xe < left || x > w) return;
      const held = x < left + gap; if (held) x = left + gap;
      const step = staffStep(m, this.flats) - (bass ? -0 : 0);
      const y = yOf(step, bass);
      const on = s <= t && e > t;
      // ledger lines
      g.strokeStyle = col.muted; g.lineWidth = 1;
      if (!bass) {
        for (let k = 0; k >= step; k -= 2) { if (k > 0) continue; g.beginPath(); g.moveTo(x - 8, yOf(k, false)); g.lineTo(x + 8, yOf(k, false)); g.stroke(); }
        for (let k = 12; k <= step; k += 2) { g.beginPath(); g.moveTo(x - 8, yOf(k, false)); g.lineTo(x + 8, yOf(k, false)); g.stroke(); }
      } else {
        for (let k = -12; k >= step; k -= 2) { g.beginPath(); g.moveTo(x - 8, yOf(k, true)); g.lineTo(x + 8, yOf(k, true)); g.stroke(); }
        for (let k = 0; k <= step; k += 2) { g.beginPath(); g.moveTo(x - 8, yOf(k, true)); g.lineTo(x + 8, yOf(k, true)); g.stroke(); }
      }
      // duration tail
      g.globalAlpha = 0.25; g.fillStyle = color; g.fillRect(x, y - 2, Math.max(0, xe - x), 4); g.globalAlpha = held ? 0.55 : 1;
      g.fillStyle = on ? color : col.text;
      g.beginPath(); g.ellipse(x, y, gap * 0.62, gap * 0.45, -0.35, 0, Math.PI * 2); g.fill();
      if (isBlack(m)) { g.font = `${gap * 1.5}px system-ui`; g.fillText(this.flats ? "♭" : "♯", x - gap * 1.9, y + gap * 0.5); }
      g.globalAlpha = 1;
    };
    const t0 = t - this.window * 0.3, t1 = t + this.window * 0.7;
    for (const c of this.chords) if (c.end > t0 && c.start < t1) for (const m of c.notes) head(m + shift, c.start, c.end, true, col.chord);
    for (const n of this.melody) if (n.end > t0 && n.start < t1) head(n.midi + shift + this.octUp, n.start, n.end, false, col.accent);

  }

  _drawRoll(t, shift) {
    const { g, w, h } = this._size(this.roll), col = this._colors();
    g.clearRect(0, 0, w, h);
    const up = this.octUp || 0;
    const all = [...this.melody.map((n) => n.midi + up), ...this.chords.flatMap((c) => c.notes)].map((m) => m + shift);
    let lo = Math.min(...all, 48), hi = Math.max(...all, 72);
    lo = Math.floor(lo / 12) * 12; hi = Math.ceil((hi + 1) / 12) * 12 - 1;
    const whites = []; for (let m = lo; m <= hi; m++) if (!isBlack(m)) whites.push(m);
    const ww = w / whites.length, kh = Math.min(80, h * 0.3), top = h - kh, pps = top / this.lookahead;
    const keyX = (m) => {
      if (!isBlack(m)) return { x: whites.indexOf(m) * ww, w: ww };
      return { x: (whites.indexOf(m - 1) + 1) * ww - ww * 0.32, w: ww * 0.64 };
    };
    // octave guides
    g.strokeStyle = col.muted; g.globalAlpha = 0.15;
    for (let m = lo; m <= hi; m += 12) { const { x } = keyX(m); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, top); g.stroke(); }
    g.globalAlpha = 1;
    const active = new Map();
    const bar = (m, s, e, color, glowA) => {
      const y1 = top - (s - t) * pps, y0 = top - (e - t) * pps;
      if (y1 < 0 || y0 > top) { if (s <= t && e > t) active.set(m, color); return; }
      const k = keyX(m), pad = isBlack(m) ? 1 : 2;
      if (s <= t && e > t) active.set(m, color);
      g.fillStyle = color; g.globalAlpha = glowA;
      g.shadowColor = color; g.shadowBlur = 12;
      roundRect(g, k.x + pad, Math.max(0, y0), k.w - pad * 2, Math.min(top, y1) - Math.max(0, y0), 4); g.fill();
      g.shadowBlur = 0; g.globalAlpha = 1;
    };
    for (const c of this.chords) if (c.end > t && c.start < t + this.lookahead) for (const m of c.notes) bar(m + shift, c.start, c.end, col.chord, 0.75);
    for (const n of this.melody) if (n.end > t && n.start < t + this.lookahead) bar(n.midi + shift + up, n.start, n.end, col.accent, 0.95);
    // keyboard
    for (const m of whites) {
      const k = keyX(m), on = active.get(m);
      g.fillStyle = on || "#f2f4f7"; g.fillRect(k.x + 0.5, top, k.w - 1, kh);
      if (on) { g.globalAlpha = 0.35; g.fillStyle = "#fff"; g.fillRect(k.x + 0.5, top, k.w - 1, kh * 0.35); g.globalAlpha = 1; }
      if (m % 12 === 0) { g.fillStyle = "#7a828f"; g.font = "9px system-ui"; g.textAlign = "center"; g.fillText(`C${m / 12 - 1}`, k.x + k.w / 2, h - 5); g.textAlign = "start"; }
    }
    for (let m = lo; m <= hi; m++) if (isBlack(m)) {
      const k = keyX(m), on = active.get(m);
      g.fillStyle = on || "#151820"; g.fillRect(k.x, top, k.w, kh * 0.62);
    }
    // glow at the hit line
    for (const [m, color] of active) {
      const k = keyX(m), cx = k.x + k.w / 2;
      const gr = g.createRadialGradient(cx, top, 0, cx, top, ww * 1.6);
      gr.addColorStop(0, color); gr.addColorStop(1, "transparent");
      g.globalAlpha = 0.55; g.fillStyle = gr; g.fillRect(cx - ww * 1.6, top - ww * 1.6, ww * 3.2, ww * 1.8); g.globalAlpha = 1;
    }
  }
}
function roundRect(g, x, y, w, h, r) {
  if (h <= 0) return g.beginPath();
  r = Math.min(r, w / 2, h / 2); g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

// Piano playback with real grand-piano samples (Salamander Grand Piano, CC BY 3.0), loaded on first use.
// Until the samples arrive (or if they fail), a simple built-in tone is used.
const SAMPLES = [];
for (const o of [2, 3, 4, 5]) for (const [n, pc] of [["C", 0], ["Ds", 3], ["Fs", 6], ["A", 9]]) SAMPLES.push({ name: `${n}${o}`, midi: (o + 1) * 12 + pc });
SAMPLES.push({ name: "C6", midi: 84 });

export class PianoSynth {
  constructor(ctx, dest) {
    this.ctx = ctx;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -18; this.comp.ratio.value = 3; this.comp.attack.value = 0.003; this.comp.release.value = 0.2;
    this.out = ctx.createGain(); this.out.gain.value = 1.8;
    this.out.connect(this.comp).connect(dest);
    this.live = new Set(); this.done = new Set();
    this.buffers = new Map(); this.loading = null;
  }
  load(baseUrl) {
    return (this.loading ||= Promise.all(SAMPLES.map(async (s) => {
      try {
        const r = await fetch(`${baseUrl}${s.name}.mp3`);
        this.buffers.set(s.midi, await this.ctx.decodeAudioData(await r.arrayBuffer()));
      } catch {}
    })));
  }
  note(midi, when, dur, vel) {
    const c = this.ctx, end = when + Math.max(0.2, dur);
    const g = c.createGain();
    g.connect(this.out);
    let nodes;
    const near = [...this.buffers.keys()].reduce((b, m) => (b == null || Math.abs(m - midi) < Math.abs(b - midi) ? m : b), null);
    if (near != null && Math.abs(near - midi) <= 3) {
      const src = c.createBufferSource();
      src.buffer = this.buffers.get(near);
      src.playbackRate.value = Math.pow(2, (midi - near) / 12);
      src.connect(g);
      // sustain: let the recorded note ring naturally until the note ends, then a soft release
      g.gain.setValueAtTime(vel, when);
      g.gain.setValueAtTime(vel, Math.max(when + 0.05, end));
      g.gain.setTargetAtTime(0.0001, Math.max(when + 0.05, end), 0.18);
      src.start(when, 0.012); src.stop(end + 1.2); // skip the sample's ~13 ms of silence
      nodes = [src];
    } else {
      const f = 440 * Math.pow(2, (midi - 69) / 12);
      const o1 = c.createOscillator(), o2 = c.createOscillator(), g2 = c.createGain(), lp = c.createBiquadFilter();
      o1.type = "triangle"; o1.frequency.value = f; o2.type = "sine"; o2.frequency.value = f * 2; g2.gain.value = 0.25;
      lp.type = "lowpass"; lp.frequency.value = Math.min(9000, f * 6);
      o1.connect(lp); o2.connect(g2).connect(lp); lp.connect(g);
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(vel, when + 0.008);
      g.gain.exponentialRampToValueAtTime(vel * 0.35, when + 0.35);
      g.gain.setValueAtTime(vel * 0.35, Math.max(when + 0.35, end - 0.05));
      g.gain.exponentialRampToValueAtTime(0.0001, end + 0.25);
      o1.start(when); o2.start(when); o1.stop(end + 0.3); o2.stop(end + 0.3);
      nodes = [o1, o2];
    }
    const rec = { nodes, g };
    this.live.add(rec); nodes[0].onended = () => this.live.delete(rec);
  }
  stopAll() {
    const now = this.ctx.currentTime;
    for (const r of this.live) { try { r.g.gain.cancelScheduledValues(now); r.g.gain.setTargetAtTime(0.0001, now, 0.02); r.nodes.forEach((n) => n.stop(now + 0.1)); } catch {} }
    this.live.clear(); this.done.clear();
  }
}

// Octave plan so the two hands never collide: chords (left hand) sit G2–F#3 as root triads,
// the melody (right hand) is raised by octaves until its middle sits around G4 or higher.
export function melodyLift(notes) {
  const ms = notes.map((n) => n.midi).sort((a, b) => a - b);
  if (!ms.length) return 0;
  let up = 0;
  while (ms[ms.length >> 1] + up < 65) up += 12;
  return up;
}
export const chordRoot = (root) => (root >= 7 ? 36 : 48) + root;
