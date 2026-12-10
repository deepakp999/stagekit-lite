// StageKit Pro (beta): send the song to the GPU service, get studio-quality stems back.
// Hidden until configured on this device: open the site with ?pro to enter the service URL and key.
const KEY = "skl-pro";
const ORDER = ["vocals", "drums", "bass", "guitar", "piano", "other"];

// Accept whatever gets pasted: missing https://, http://, a trailing /health or /separate, spaces.
export function cleanProUrl(u) {
  u = (u || "").trim().replace(/\s+/g, "");
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  u = u.replace(/^http:\/\/(?!localhost|127\.)/i, "https://"); // http would redirect and turn the POST into a GET (405)
  u = u.replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/\/(health|separate)$/i, "");
  return u;
}

export function proConfig() {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) || "null");
    return c ? { ...c, url: cleanProUrl(c.url), key: (c.key || "").trim() } : null;
  } catch { return null; }
}

export function setupProFromUrl() {
  if (!new URLSearchParams(location.search).has("pro")) return false;
  const cur = proConfig() || {};
  const url = prompt("StageKit Pro (beta) — service URL (from `modal deploy`). Leave empty to turn Pro off.", cur.url || "");
  if (url === null) return false;
  if (!url.trim()) { localStorage.removeItem(KEY); return true; }
  const key = prompt("Pro key (the PRO_TOKEN you set in Modal)", cur.key || "");
  if (key === null) return false;
  const clean = cleanProUrl(url);
  if (!/\.modal\.run$|^https?:\/\/(localhost|127\.)/i.test(new URL(clean).host) && !confirm(`That doesn't look like the URL from "modal deploy" (it should end in .modal.run). Use it anyway?\n\n${clean}`)) return false;
  localStorage.setItem(KEY, JSON.stringify({ url: clean, key: key.trim() }));
  history.replaceState(null, "", location.pathname);
  return true;
}

// Minimal reader for ZIP files with stored (uncompressed) entries, which is what the service sends.
function unzipStored(buf) {
  const dv = new DataView(buf), files = {};
  let o = 0;
  while (o + 30 <= buf.byteLength && dv.getUint32(o, true) === 0x04034b50) {
    const method = dv.getUint16(o + 8, true), size = dv.getUint32(o + 18, true);
    const nameLen = dv.getUint16(o + 26, true), extraLen = dv.getUint16(o + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, o + 30, nameLen));
    const start = o + 30 + nameLen + extraLen;
    if (method !== 0) throw new Error("Unexpected compressed ZIP entry");
    files[name] = buf.slice(start, start + size);
    o = start + size;
  }
  return files;
}

/**
 * Run Pro separation. model: "4stems" | "6stems".
 * Returns { promise, cancel }. promise -> { stems: [{name, blob}], meta }.
 */
export function proSeparate(blob, model, onStatus) {
  const cfg = proConfig();
  const xhr = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    if (!cfg) return reject(new Error("Pro isn't set up on this device"));
    xhr.open("POST", `${cfg.url}/separate?model=${encodeURIComponent(model)}`);
    xhr.setRequestHeader("Authorization", `Bearer ${cfg.key}`);
    xhr.responseType = "arraybuffer";
    xhr.timeout = 15 * 60 * 1000;
    let uploaded = false;
    xhr.upload.onprogress = (e) => onStatus({ phase: "upload", loaded: e.loaded, total: e.total || blob.size });
    xhr.upload.onload = () => { uploaded = true; onStatus({ phase: "gpu" }); };
    xhr.onprogress = (e) => { if (uploaded) onStatus({ phase: "download", loaded: e.loaded, total: e.total }); };
    xhr.onerror = () => reject(new Error("Couldn't reach the Pro service. Check your connection."));
    xhr.ontimeout = () => reject(new Error("The Pro service took too long."));
    xhr.onabort = () => reject(new Error("cancelled"));
    xhr.onload = () => {
      if (xhr.status !== 200) {
        let msg = `Pro service error (${xhr.status})`;
        try { msg = JSON.parse(new TextDecoder().decode(xhr.response)).detail || msg; } catch {}
        if (xhr.status === 405 || xhr.status === 404) msg = `The Pro URL looks wrong (${xhr.status}). Open the site with ?pro and paste the URL from "modal deploy", ending in .modal.run. Now set to: ${cfg.url}`;
        return reject(new Error(xhr.status === 401 ? "Pro key not accepted. Open the site with ?pro to re-enter it." : msg));
      }
      try {
        const files = unzipStored(xhr.response);
        const meta = files["meta.json"] ? JSON.parse(new TextDecoder().decode(files["meta.json"])) : {};
        const names = Object.keys(files).filter((n) => n.endsWith(".flac")).map((n) => n.slice(0, -5));
        names.sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
        const stems = names.map((n) => ({
          name: n[0].toUpperCase() + n.slice(1),
          blob: new Blob([files[`${n}.flac`]], { type: "audio/flac" }),
        }));
        resolve({ stems, meta });
      } catch (e) { reject(e); }
    };
    onStatus({ phase: "upload", loaded: 0, total: blob.size });
    xhr.send(blob);
  });
  return { promise, cancel: () => xhr.abort() };
}
