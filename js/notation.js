// Engraved sheet music for the Piano tab: tempo/beat estimate, quantising the found melody and
// chords to a 16th-note grid in 4/4, rendering with VexFlow (treble = melody, bass = chords),
// and exporting to PDF with jsPDF + svg2pdf. Libraries load only when sheet music is opened.

const loaded = {};
function loadScript(src) {
  return (loaded[src] ||= new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.onload = res; s.onerror = () => rej(new Error("Couldn't load the sheet-music tools. Check your connection."));
    document.head.appendChild(s);
  }));
}
export const loadVexFlow = () => loadScript(new URL("./vendor/vexflow.js", import.meta.url).href);
export async function loadPdf() {
  await loadScript(new URL("./vendor/jspdf.umd.min.js", import.meta.url).href);
  await loadScript(new URL("./vendor/svg2pdf.umd.min.js", import.meta.url).href);
}

import { melodyLift } from "./pianoroll.js";

// ---- tempo & beat ----
// signal: mono Float32Array of the backing music at `sr`. chords: [{start}] used to find the downbeat.
export function estimateBeat(signal, sr, chords = []) {
  const hop = Math.round(sr / 100), win = hop * 2; // 100 frames per second
  const n = Math.floor((signal.length - win) / hop);
  if (n < 400) return null;
  const env = new Float32Array(n);
  let prev = 0;
  for (let f = 0; f < n; f++) {
    let e = 0;
    const o = f * hop;
    for (let i = 1; i < win; i++) { const d = signal[o + i] - signal[o + i - 1]; e += d * d; } // pre-emphasised energy
    const le = Math.log(1e-9 + e);
    env[f] = Math.max(0, le - prev); prev = le;
  }
  // remove slow trend
  const sm = new Float32Array(n); let acc = 0;
  for (let f = 0; f < n; f++) { acc += env[f]; if (f >= 30) acc -= env[f - 30]; sm[f] = env[f] - acc / Math.min(f + 1, 30); if (sm[f] < 0) sm[f] = 0; }
  // autocorrelation over 60–180 BPM, gently preferring ~100 BPM
  let best = 0, bestLag = 60;
  for (let lag = 33; lag <= 100; lag++) {
    let s = 0;
    for (let f = 0; f + lag < n; f++) s += sm[f] * sm[f + lag];
    const bpm = 6000 / lag, w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 100) / 0.9, 2));
    if (s * w > best) { best = s * w; bestLag = lag; }
  }
  // refine period with parabolic peak
  const ac = (lag) => { let s = 0; for (let f = 0; f + lag < n; f++) s += sm[f] * sm[f + lag]; return s; };
  const a = ac(bestLag - 1), b = ac(bestLag), c = ac(bestLag + 1);
  const period = (bestLag + ((a - c) / (2 * (a - 2 * b + c)) || 0)) / 100; // seconds per beat
  // phase: offset that lands most onset energy on beats
  let bestPh = 0, bestS = -1;
  for (let ph = 0; ph < period; ph += 0.01) {
    let s = 0;
    for (let t = ph; t * 100 < n - 1; t += period) s += sm[Math.round(t * 100)];
    if (s > bestS) { bestS = s; bestPh = ph; }
  }
  // downbeat: the beat phase (0..3) where chord changes land most often
  const votes = [0, 0, 0, 0];
  for (const ch of chords) {
    const k = Math.round((ch.start - bestPh) / period);
    if (Math.abs(ch.start - (bestPh + k * period)) < period * 0.3) votes[((k % 4) + 4) % 4]++;
  }
  const down = votes.indexOf(Math.max(...votes));
  return { bpm: 60 / period, beat: period, firstDownbeat: bestPh + down * period };
}

// ---- quantise to bars ----
const KEY_SIGS = { // major-key root pitch class -> [VexFlow key name, sharps(+)/flats(-)]
  0: ["C", 0], 7: ["G", 1], 2: ["D", 2], 9: ["A", 3], 4: ["E", 4], 11: ["B", 5], 6: ["F#", 6],
  5: ["F", -1], 10: ["Bb", -2], 3: ["Eb", -3], 8: ["Ab", -4], 1: ["Db", -5],
};
const SHARP_ORDER = "fcgdaeb", FLAT_ORDER = "beadgcf";
const N_SHARP = ["c", "c#", "d", "d#", "e", "f", "f#", "g", "g#", "a", "a#", "b"];
const N_FLAT = ["c", "db", "d", "eb", "e", "f", "gb", "g", "ab", "a", "bb", "b"];

export function keyInfo(key, shift) {
  if (!key) return { name: "C", acc: {}, flats: false };
  const major = (((key.root + shift + (key.minor ? 3 : 0)) % 12) + 12) % 12;
  const [name, count] = KEY_SIGS[major];
  const acc = {};
  if (count > 0) for (const l of SHARP_ORDER.slice(0, count)) acc[l] = "#";
  if (count < 0) for (const l of FLAT_ORDER.slice(0, -count)) acc[l] = "b";
  return { name, acc, flats: count < 0 };
}
function spell(midi, ki) {
  const pc = ((midi % 12) + 12) % 12, oct = Math.floor(midi / 12) - 1;
  const nm = (ki.flats ? N_FLAT : N_SHARP)[pc], letter = nm[0], a = nm.slice(1);
  // B#/Cb/E#/Fb octave edge cases don't arise with these spellings
  const sig = ki.acc[letter] || "";
  return { key: `${letter}${a}/${oct}`, accidental: a === sig ? null : a || "n" };
}

const VALUES = [[16, "w", 0], [12, "h", 1], [8, "h", 0], [6, "q", 1], [4, "q", 0], [3, "8", 1], [2, "8", 0], [1, "16", 0]];
const ALIGN = { 16: 16, 12: 4, 8: 8, 6: 2, 4: 4, 3: 1, 2: 2, 1: 1 };
function pieces(pos, len) { // split a length (in 16ths) starting at pos-in-bar into notatable values
  const out = [];
  while (len > 0) {
    const v = VALUES.find(([s]) => s <= len && pos % ALIGN[s] === 0 && pos + s <= 16) || VALUES[7];
    out.push({ len: v[0], dur: v[1], dots: v[2] });
    pos += v[0]; len -= v[0];
  }
  return out;
}

// melody: [{start,end,midi}], chords: [{start,end,notes:[midi]}] (times in original seconds)
export function buildScore(melody, chords, beat, shift, key) {
  const g = beat.beat / 4, bar = g * 16;
  const t0 = beat.firstDownbeat - Math.ceil(beat.firstDownbeat / bar) * bar; // ≤ 0
  const slot = (t) => Math.round((t - t0) / g);
  const lane = (items, minLen) => {
    const ev = [];
    for (const it of items) {
      let s = slot(it.start), e = Math.max(s + minLen, slot(it.end));
      if (ev.length && s < ev[ev.length - 1].e) { ev[ev.length - 1].e = Math.max(ev[ev.length - 1].s + 1, s); }
      if (ev.length && s < ev[ev.length - 1].e) continue;
      ev.push({ s, e, midis: it.midis });
    }
    return ev.filter((x) => x.e > x.s);
  };
  const up = melodyLift(melody);
  // Melody on an 8th-note grid with sung legato: short gaps are absorbed into the note before, so the
  // page reads like a singer's part rather than a robot transcript.
  const g8 = g * 2;
  const snap = (t) => Math.round((t - t0) / g8) * g8 + t0;
  const m8 = [];
  for (const n of melody) {
    const s = snap(n.start), e = Math.max(s + g8, snap(n.end));
    const last = m8[m8.length - 1];
    if (last && s <= last.start) { if (n.end - n.start > last.len) { last.midi = n.midi; last.len = n.end - n.start; } continue; }
    if (last && last.midi === n.midi && s - last.end <= g8) { last.end = Math.max(last.end, e); continue; }
    m8.push({ start: s, end: e, midi: n.midi, len: n.end - n.start });
  }
  for (let i = 0; i < m8.length - 1; i++) {
    const gap = m8[i + 1].start - m8[i].end;
    if (gap > 0 && gap <= g8 * 1.01) m8[i].end = m8[i + 1].start;
    if (m8[i].end > m8[i + 1].start) m8[i].end = m8[i + 1].start;
  }
  const mel = lane(m8.map((n) => ({ start: n.start, end: n.end, midis: [n.midi + shift + up] })), 2);
  const chd = lane(chords.map((c) => {
    const s = Math.round((c.start - t0) / beat.beat) * beat.beat + t0, e = Math.round((c.end - t0) / beat.beat) * beat.beat + t0;
    return { start: s, end: e, midis: c.notes.map((m) => m + shift) };
  }), 4);
  const lastSlot = Math.max(mel.at(-1)?.e || 0, chd.at(-1)?.e || 0);
  const nBars = Math.max(1, Math.ceil(lastSlot / 16));
  const ki = keyInfo(key, shift);
  const toBars = (ev, restKey, noTies = false) => {
    const bars = Array.from({ length: nBars }, () => []);
    let cur = 0;
    const push = (s, e, midis) => {
      while (s < e) {
        const b = Math.floor(s / 16), pos = s % 16, len = Math.min(e - s, 16 - pos);
        const ps = pieces(pos, len);
        ps.forEach((p, i) => bars[b].push({ ...p, midis, tie: midis && (i < ps.length - 1 || s + len < e) }));
        s += len;
      }
    };
    for (const x of ev) { if (x.s > cur) push(cur, x.s, null); push(x.s, x.e, x.midis); cur = x.e; }
    if (cur < nBars * 16) push(cur, nBars * 16, null);
    return bars.map((b) => b.map((x) => ({ ...x, tie: noTies ? false : x.tie, rest: !x.midis, keys: x.midis ? x.midis.map((m) => spell(m, ki)) : [{ key: restKey }] })));
  };
  return {
    bars: nBars, barSeconds: bar, t0, bpm: Math.round(beat.bpm), key: ki, octaveUp: !!up,
    treble: toBars(mel, "b/4"), bass: toBars(chd, "d/3", true), // left-hand chords are re-struck, not tied
  };
}

// ---- render ----
// Returns [{ el, bars: [{ index, x, w }] }] — one SVG per line ("system") of music.
export function renderScore(container, score, { width, barsPerLine }) {
  const VF = window.Vex.Flow;
  container.innerHTML = "";
  const systems = [];
  const lineH = 250;
  for (let first = 0; first < score.bars; first += barsPerLine) {
    const div = document.createElement("div");
    div.className = "system";
    container.appendChild(div);
    const r = new VF.Renderer(div, VF.Renderer.Backends.SVG);
    r.resize(width, lineH);
    const ctx = r.getContext();
    const count = Math.min(barsPerLine, score.bars - first);
    const head = 70, bw = (width - 20 - head) / barsPerLine;
    let x = 10;
    const info = [];
    for (let k = 0; k < count; k++) {
      const i = first + k, w = bw + (k === 0 ? head : 0);
      const st = new VF.Stave(x, 20, w), sb = new VF.Stave(x, 130, w);
      if (k === 0) {
        st.addClef("treble").addKeySignature(score.key.name);
        sb.addClef("bass").addKeySignature(score.key.name);
        if (i === 0) { st.addTimeSignature("4/4"); sb.addTimeSignature("4/4"); }
      }
      if (i === score.bars - 1) { st.setEndBarType(VF.Barline.type.END); sb.setEndBarType(VF.Barline.type.END); }
      st.setContext(ctx).draw(); sb.setContext(ctx).draw();
      if (k === 0) {
        new VF.StaveConnector(st, sb).setType(VF.StaveConnector.type.BRACE).setContext(ctx).draw();
        new VF.StaveConnector(st, sb).setType(VF.StaveConnector.type.SINGLE_LEFT).setContext(ctx).draw();
      }
      new VF.StaveConnector(st, sb).setType(VF.StaveConnector.type.SINGLE_RIGHT).setContext(ctx).draw();
      const make = (evs, clef) => evs.map((e) => {
        const n = new VF.StaveNote({ clef, keys: e.keys.map((k) => k.key), duration: e.dur + (e.rest ? "r" : ""), dots: e.dots, auto_stem: !e.rest });
        if (!e.rest) e.keys.forEach((k, j) => { if (k.accidental) n.addModifier(new VF.Accidental(k.accidental), j); });
        if (e.dots) VF.Dot.buildAndAttach([n], { all: true });
        n._tie = e.tie;
        return n;
      });
      const nt = make(score.treble[i], "treble"), nb = make(score.bass[i], "bass");
      const vt = new VF.Voice({ num_beats: 4, beat_value: 4 }).setMode(VF.Voice.Mode.SOFT).addTickables(nt);
      const vb = new VF.Voice({ num_beats: 4, beat_value: 4 }).setMode(VF.Voice.Mode.SOFT).addTickables(nb);
      const beams = [...VF.Beam.generateBeams(nt), ...VF.Beam.generateBeams(nb)];
      new VF.Formatter().joinVoices([vt]).joinVoices([vb]).format([vt, vb], w - (st.getNoteStartX() - x) - 12);
      vt.draw(ctx, st); vb.draw(ctx, sb);
      beams.forEach((b) => b.setContext(ctx).draw());
      for (const list of [nt, nb]) list.forEach((n, j) => {
        if (n._tie && list[j + 1]) new VF.StaveTie({ first_note: n, last_note: list[j + 1], first_indices: n.keys.map((_, q) => q), last_indices: n.keys.map((_, q) => q) }).setContext(ctx).draw();
      });
      info.push({ index: i, x: st.getNoteStartX(), w: x + w - st.getNoteStartX() });
      x += w;
    }
    // stash the bar-to-bar tie that crosses into the next bar of the same line
    systems.push({ el: div, svg: div.querySelector("svg"), bars: info });
  }
  return systems;
}

// ---- PDF ----
export async function scoreToPdf(systems, title, subtitle) {
  await loadPdf();
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  const W = 595, H = 842, M = 40;
  let y = M;
  pdf.setFont("helvetica", "bold"); pdf.setFontSize(18); pdf.text(title, W / 2, y + 10, { align: "center" });
  pdf.setFont("helvetica", "normal"); pdf.setFontSize(9); pdf.setTextColor(110);
  pdf.text(subtitle, W / 2, y + 26, { align: "center" }); pdf.setTextColor(0);
  y += 44;
  for (const s of systems) {
    const svg = s.svg, vw = +svg.getAttribute("width"), vh = +svg.getAttribute("height");
    const scale = (W - 2 * M) / vw, h = vh * scale;
    if (y + h > H - M) { pdf.addPage(); y = M; }
    await pdf.svg(svg, { x: M, y, width: W - 2 * M, height: h });
    y += h + 4;
  }
  pdf.setFontSize(8); pdf.setTextColor(140);
  pdf.text("Made with StageKit Lite · stagekit.lumivoxx.com", W / 2, H - 20, { align: "center" });
  return pdf.output("blob");
}
