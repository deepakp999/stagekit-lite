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
 * Uploads the song (POST /jobs -> job id), then polls GET /jobs/{id} until the ZIP of stems comes back.
 * Returns { promise, cancel }. promise -> { stems: [{name, blob}], meta }.
 */
export function proSeparate(blob, model, onStatus) {
  const cfg = proConfig();
  let xhr = null, cancelled = false, timer = null;
  const auth = cfg ? { Authorization: `Bearer ${cfg.key}` } : {};

  const request = (method, path, body, onUp, onDown) => new Promise((resolve, reject) => {
    xhr = new XMLHttpRequest();
    xhr.open(method, cfg.url + path);
    for (const [k, v] of Object.entries(auth)) xhr.setRequestHeader(k, v);
    xhr.responseType = "arraybuffer";
    xhr.timeout = 10 * 60 * 1000;
    if (onUp) xhr.upload.onprogress = onUp;
    if (onDown) xhr.onprogress = onDown;
    xhr.onerror = () => reject(Object.assign(new Error("network"), { network: true }));
    xhr.ontimeout = () => reject(Object.assign(new Error("network"), { network: true }));
    xhr.onabort = () => reject(new Error("cancelled"));
    xhr.onload = () => resolve({ status: xhr.status, type: xhr.getResponseHeader("content-type") || "", body: xhr.response });
    xhr.send(body);
  });

  const errorFrom = (r) => {
    if (r.status === 401) return "Pro key not accepted. Open the site with ?pro to re-enter it.";
    if (r.status === 405 || (r.status === 404 && !/json/.test(r.type)))
      return `The Pro URL looks wrong (${r.status}), or the service needs redeploying. Open the site with ?pro and check the URL. Now set to: ${cfg.url}`;
    try { return JSON.parse(new TextDecoder().decode(r.body)).detail || `Pro service error (${r.status})`; } catch { return `Pro service error (${r.status})`; }
  };
  const sleep = (ms) => new Promise((res) => { timer = setTimeout(res, ms); });

  const promise = (async () => {
    if (!cfg) throw new Error("Pro isn't set up on this device");
    onStatus({ phase: "upload", loaded: 0, total: blob.size });
    let r;
    try {
      r = await request("POST", `/jobs?model=${encodeURIComponent(model)}`, blob,
        (e) => onStatus({ phase: "upload", loaded: e.loaded, total: e.total || blob.size }));
    } catch (e) { if (e.network) throw new Error("Couldn't upload to the Pro service. Check your connection."); throw e; }
    if (r.status !== 200) throw new Error(errorFrom(r));
    const { id } = JSON.parse(new TextDecoder().decode(r.body));

    const started = Date.now();
    let misses = 0;
    while (true) {
      if (cancelled) throw new Error("cancelled");
      onStatus({ phase: "gpu", elapsed: (Date.now() - started) / 1000 });
      await sleep(3000);
      if (cancelled) throw new Error("cancelled");
      try {
        r = await request("GET", `/jobs/${id}`, null, null,
          (e) => { if (!/json/.test(xhr.getResponseHeader("content-type") || "")) onStatus({ phase: "download", loaded: e.loaded, total: e.total }); });
      } catch (e) {
        if (!e.network) throw e;
        if (++misses > 20) throw new Error("Lost contact with the Pro service. Check your connection and try again.");
        continue; // a dropped poll is harmless: ask again
      }
      misses = 0;
      if (r.status === 200 && /json/.test(r.type)) {
        if ((Date.now() - started) / 1000 > 20 * 60) throw new Error("The Pro service took too long.");
        continue;
      }
      if (r.status !== 200) throw new Error(errorFrom(r));
      break;
    }

    const files = unzipStored(r.body);
    const meta = files["meta.json"] ? JSON.parse(new TextDecoder().decode(files["meta.json"])) : {};
    const names = Object.keys(files).filter((n) => n.endsWith(".flac")).map((n) => n.slice(0, -5));
    names.sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
    const stems = names.map((n) => ({
      name: n[0].toUpperCase() + n.slice(1),
      blob: new Blob([files[`${n}.flac`]], { type: "audio/flac" }),
    }));
    return { stems, meta };
  })();

  return { promise, cancel: () => { cancelled = true; clearTimeout(timer); xhr?.abort(); } };
}
