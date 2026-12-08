// Runs in a Web Worker: pitch-shift and/or time-stretch one stereo track with SoundTouch.
// Input:  { id, left, right, semitones, tempo }   (Float32Arrays, transferred)
// Output: { id, progress } while working, then { id, done: true, left, right }
import { SoundTouch, SimpleFilter } from "../vendor/soundtouch.js";

const BLOCK = 8192;

// Minimal sample source for SimpleFilter (the bundled one misbehaves past the end of the buffer).
class ArraySource {
  constructor(left, right) { this.left = left; this.right = right; }
  extract(target, numFrames = 0, position = 0) {
    const n = Math.max(0, Math.min(numFrames, this.left.length - position));
    for (let i = 0; i < n; i++) {
      target[i * 2] = this.left[i + position];
      target[i * 2 + 1] = this.right[i + position];
    }
    return n;
  }
}

self.onmessage = (e) => {
  const { id, left, right, semitones, tempo } = e.data;
  const st = new SoundTouch();
  st.pitchSemitones = semitones;
  st.tempo = tempo;
  // SoundTouch holds back a few thousand samples; pad with silence so the song's tail comes out,
  // then trim the result to the exact expected length.
  const PAD = 65536;
  const padL = new Float32Array(left.length + PAD); padL.set(left);
  const padR = new Float32Array(right.length + PAD); padR.set(right);
  const filter = new SimpleFilter(new ArraySource(padL, padR), st);

  const want = Math.round(left.length / tempo);
  const cap = Math.ceil(padL.length / tempo) + BLOCK * 4;
  const outL = new Float32Array(cap);
  const outR = new Float32Array(cap);
  const tmp = new Float32Array(BLOCK * 2);
  let pos = 0, iter = 0;

  for (;;) {
    const n = filter.extract(tmp, BLOCK);
    if (!n) break;
    const m = Math.min(n, cap - pos);
    for (let i = 0; i < m; i++) {
      outL[pos + i] = tmp[i * 2];
      outR[pos + i] = tmp[i * 2 + 1];
    }
    pos += m;
    if (pos >= cap) break;
    if (++iter % 40 === 0) self.postMessage({ id, progress: Math.min(0.99, pos / want) });
  }

  const end = Math.min(pos, want);
  const l = outL.slice(0, end), r = outR.slice(0, end);
  self.postMessage({ id, done: true, left: l, right: r }, [l.buffer, r.buffer]);
};
