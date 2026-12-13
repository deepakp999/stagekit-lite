// Chord shape drawings: guitar chord boxes and a piano keyboard, as SVG strings.
// Covers what the chord detector finds: 12 major and 12 minor triads.

// Guitar strings low E → high e; -1 = don't play, 0 = open, n = fret.
const GUITAR = {
  maj: [[-1,3,2,0,1,0],[-1,4,6,6,6,4],[-1,-1,0,2,3,2],[-1,6,8,8,8,6],[0,2,2,1,0,0],[1,3,3,2,1,1],
        [2,4,4,3,2,2],[3,2,0,0,0,3],[4,6,6,5,4,4],[-1,0,2,2,2,0],[-1,1,3,3,3,1],[-1,2,4,4,4,2]],
  min: [[-1,3,5,5,4,3],[-1,4,6,6,5,4],[-1,-1,0,2,3,1],[-1,6,8,8,7,6],[0,2,2,0,0,0],[1,3,3,1,1,1],
        [2,4,4,2,2,2],[3,5,5,3,3,3],[4,6,6,4,4,4],[-1,0,2,2,1,0],[-1,1,3,3,2,1],[-1,2,4,4,3,2]],
};

export function guitarSVG(root, minor) {
  const f = GUITAR[minor ? "min" : "maj"][((root % 12) + 12) % 12];
  const played = f.filter((x) => x > 0);
  const maxF = Math.max(...played, 0), minF = Math.min(...played, 99);
  const base = maxF > 4 ? minF : 1; // first fret shown
  const W = 120, H = 140, x0 = 18, y0 = 30, sw = 16.8, fh = 20, frets = 5;
  let s = `<svg class="shape guitar" viewBox="0 0 ${W} ${H}" role="img" aria-label="Guitar chord shape">`;
  // nut or fret number
  s += base === 1 ? `<rect x="${x0 - 1}" y="${y0 - 4}" width="${sw * 5 + 2}" height="4" rx="1" class="nut"/>`
    : `<text x="${x0 + sw * 5 + 6}" y="${y0 + fh / 2 + 4}" class="fr">${base}fr</text>`;
  for (let k = 0; k <= frets; k++) s += `<line x1="${x0}" y1="${y0 + k * fh}" x2="${x0 + sw * 5}" y2="${y0 + k * fh}" class="fret"/>`;
  for (let k = 0; k < 6; k++) s += `<line x1="${x0 + k * sw}" y1="${y0}" x2="${x0 + k * sw}" y2="${y0 + frets * fh}" class="string"/>`;
  // barre: lowest fretted note shared by 2+ strings from the first played string
  const firstPlayed = f.findIndex((x) => x >= 0);
  const barreStrings = f.map((x, k) => (x === minF ? k : -1)).filter((k) => k >= 0);
  if (minF < 99 && barreStrings.length >= 2 && f[firstPlayed] === minF && minF >= base && f.slice(firstPlayed).every((x) => x >= minF)) {
    const a = barreStrings[0], b = barreStrings[barreStrings.length - 1];
    const y = y0 + (minF - base + 0.5) * fh;
    s += `<rect x="${x0 + a * sw - 7}" y="${y - 7}" width="${(b - a) * sw + 14}" height="14" rx="7" class="dot"/>`;
  }
  f.forEach((x, k) => {
    const cx = x0 + k * sw;
    if (x < 0) s += `<text x="${cx}" y="${y0 - 10}" class="mark">×</text>`;
    else if (x === 0) s += `<circle cx="${cx}" cy="${y0 - 14}" r="4.5" class="open"/>`;
    else s += `<circle cx="${cx}" cy="${y0 + (x - base + 0.5) * fh}" r="6.5" class="dot"/>`;
  });
  return s + `</svg>`;
}

// Two octaves from C; the chord's three notes are lit, the root strongest. Labels under lit keys.
const WHITE = [0, 2, 4, 5, 7, 9, 11], BLACK = { 1: 0, 3: 1, 6: 3, 8: 4, 10: 5 };
export function pianoSVG(root, minor, names) {
  const r = ((root % 12) + 12) % 12;
  const notes = [r, r + (minor ? 3 : 4), r + 7]; // root position, may run into octave 2
  const lit = new Map(notes.map((n, i) => [n, i]));
  const ww = 15, wh = 64, bw = 9, bh = 40, W = ww * 14;
  let s = `<svg class="shape piano" viewBox="0 0 ${W} ${wh + 16}" role="img" aria-label="Piano chord notes">`;
  for (let o = 0; o < 2; o++) WHITE.forEach((pc, i) => {
    const n = o * 12 + pc, x = (o * 7 + i) * ww, on = lit.has(n);
    s += `<rect x="${x + 0.5}" y="0.5" width="${ww - 1}" height="${wh}" rx="2" class="wk${on ? (lit.get(n) === 0 ? " root" : " on") : ""}"/>`;
    if (on) s += `<text x="${x + ww / 2}" y="${wh + 12}" class="nl">${names[lit.get(n)]}</text>`;
  });
  for (let o = 0; o < 2; o++) for (const [pc, after] of Object.entries(BLACK)) {
    const n = o * 12 + +pc, x = (o * 7 + after + 1) * ww - bw / 2, on = lit.has(n);
    s += `<rect x="${x}" y="0" width="${bw}" height="${bh}" rx="1.5" class="bk${on ? (lit.get(n) === 0 ? " root" : " on") : ""}"/>`;
    if (on) s += `<text x="${x + bw / 2}" y="${wh + 12}" class="nl">${names[lit.get(n)]}</text>`;
  }
  return s + `</svg>`;
}

export const chordNotes = (root, minor) => [root, root + (minor ? 3 : 4), root + 7];
