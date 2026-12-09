// Download a model file once and keep it in Cache Storage (on disk). The download streams straight
// to disk and is read back once, so it never sits in memory twice. Works in pages and workers.
export async function loadModelBytes(url, cacheName, onProgress) {
  let cache = null;
  try { cache = await caches.open(cacheName); } catch {}
  let hit = cache && (await cache.match(url));
  if (hit) {
    onProgress?.({ cached: true, loaded: 1, total: 1 });
    return await hit.arrayBuffer();
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Model download failed (HTTP ${res.status})`);
  const total = +res.headers.get("Content-Length") || 0;
  let loaded = 0, lastPost = 0;
  const counter = new TransformStream({
    transform(chunk, ctrl) {
      loaded += chunk.length;
      if (loaded - lastPost > 500_000) { lastPost = loaded; onProgress?.({ loaded, total }); }
      ctrl.enqueue(chunk);
    },
  });
  const counted = new Response(res.body.pipeThrough(counter), { headers: { "Content-Type": "application/octet-stream" } });

  if (cache) {
    try {
      await cache.put(url, counted);
      hit = await cache.match(url);
      if (hit) return await hit.arrayBuffer();
    } catch (e) {
      console.warn("Could not cache the model, keeping it in memory this time:", e);
    }
  }
  if (counted.bodyUsed) {
    const again = await fetch(url);
    if (!again.ok) throw new Error(`Model download failed (HTTP ${again.status})`);
    return await again.arrayBuffer();
  }
  return await counted.arrayBuffer();
}

export async function isCached(url, cacheName) {
  try { return !!(await (await caches.open(cacheName)).match(url)); } catch { return false; }
}
