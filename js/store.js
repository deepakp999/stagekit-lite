// Song library kept in the browser (IndexedDB). Nothing is uploaded anywhere.
const DB_NAME = "stagekit-lite";
const STORE = "songs";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result && "result" in result ? result.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new DOMException("Storage transaction aborted", "AbortError"));
  });
}

// song: { id, title, created, tracks: [{ name, blob }], settings: { semitones, tempo, mix: {name: {vol, mute, solo}} } }
export const saveSong = (song) => tx("readwrite", (s) => s.put(song));
export const getSong = (id) => tx("readonly", (s) => s.get(id));
export const deleteSong = (id) => tx("readwrite", (s) => s.delete(id));
export const clearSongs = () => tx("readwrite", (s) => s.clear());

export async function listSongs() {
  const all = (await tx("readonly", (s) => s.getAll())) || [];
  return all
    .map(({ id, title, created, tracks, original, driveId }) => ({
      id, title, created, trackCount: tracks.length, driveId,
      bytes: tracks.reduce((n, t) => n + (t.blob?.size || 0), 0) + (original?.blob?.size || 0),
    }))
    .sort((a, b) => b.created - a.created);
}

export async function storageEstimate() {
  if (!navigator.storage?.estimate) return null;
  const { usage, quota } = await navigator.storage.estimate();
  return { usage, quota };
}
