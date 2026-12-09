// Minimal ZIP (stored, no compression) writer and reader built on Blobs, so large audio files are
// referenced rather than copied. Audio is already compressed (or WAV, which barely compresses).

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

async function crc32(blob) {
  let c = 0xffffffff;
  const CHUNK = 8 * 1024 * 1024; // read 8 MB at a time to keep memory flat
  for (let off = 0; off < blob.size; off += CHUNK) {
    const bytes = new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer());
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** entries: [{ name, data: Blob | string }] -> Blob (application/zip). Max 4 GB (no ZIP64). */
export async function makeZip(entries, onProgress) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (let i = 0; i < entries.length; i++) {
    const { name } = entries[i];
    const blob = typeof entries[i].data === "string" ? new Blob([entries[i].data]) : entries[i].data;
    const nameBytes = enc.encode(name);
    const crc = await crc32(blob);
    const size = blob.size;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); local.setUint32(14, crc, true); local.setUint32(18, size, true); local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true); local.setUint16(28, 0, true);
    parts.push(local.buffer, nameBytes, blob);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true); cd.setUint32(16, crc, true); cd.setUint32(20, size, true); cd.setUint32(24, size, true);
    cd.setUint16(28, nameBytes.length, true); cd.setUint32(42, offset, true);
    central.push(cd.buffer, nameBytes);

    offset += 30 + nameBytes.length + size;
    onProgress?.((i + 1) / entries.length);
  }
  const cdSize = central.reduce((n, p) => n + (p.byteLength ?? p.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
}

/** Read a stored ZIP into { name: Blob } without loading the whole file into memory. */
export async function readZip(blob) {
  const files = {};
  let o = 0;
  const dec = new TextDecoder();
  while (o + 30 <= blob.size) {
    const h = new DataView(await blob.slice(o, o + 30).arrayBuffer());
    if (h.getUint32(0, true) !== 0x04034b50) break; // reached the central directory
    const flags = h.getUint16(6, true), method = h.getUint16(8, true);
    const size = h.getUint32(18, true), nameLen = h.getUint16(26, true), extraLen = h.getUint16(28, true);
    if (method !== 0) throw new Error("This file uses ZIP compression StageKit can't read. Use a file saved by StageKit.");
    if (flags & 0x08) throw new Error("Unsupported ZIP layout.");
    const name = dec.decode(await blob.slice(o + 30, o + 30 + nameLen).arrayBuffer());
    const start = o + 30 + nameLen + extraLen;
    files[name] = blob.slice(start, start + size);
    o = start + size;
  }
  return files;
}
