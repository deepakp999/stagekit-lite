// Web Worker wrapper so chord analysis never freezes the page.
import { analyse } from "./chords.js";

self.onmessage = (e) => {
  try {
    const result = analyse(e.data.signal, (p) => self.postMessage({ progress: p }));
    self.postMessage({ done: true, result });
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
