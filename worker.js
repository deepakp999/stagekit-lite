// Cloudflare Worker in front of the static site.
// Serves the stem-separation model from this site's own origin (/models/...), fetched from
// Hugging Face and cached at Cloudflare's edge. Same-origin means no CORS problems in browsers.
// Every other request is a normal static file.
const MODELS = {
  "/models/htdemucs_embedded.onnx":
    "https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx",
  // UVR-MDX-NET-Inst_HQ_3, Ultimate Vocal Remover team (MIT), from UVR's official model repository.
  "/models/uvr-mdx-net-inst-hq3.onnx":
    "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
};

// Hugging Face repos whose files may be fetched through /hf/<org>/<repo>/resolve/<rev>/<file>.
const HF_REPOS = new Set([
  "onnx-community/whisper-base",
  "onnx-community/whisper-small",
  "csukuangfj/sherpa-onnx-spleeter-2stems-int8",
  "Scicom-intl/rmvpe-onnx",
  "Scicom-intl/fcpe-onnx",
  "Scicom-intl/crepe-onnx",
]);

function hfUpstream(pathname) {
  const m = pathname.match(/^\/hf\/([\w.-]+\/[\w.-]+)\/resolve\/([\w.-]+)\/(.+)$/);
  if (!m || !HF_REPOS.has(m[1]) || m[3].includes("..")) return null;
  return `https://huggingface.co/${m[1]}/resolve/${m[2]}/${m[3]}`;
}

// Campaign links: stagekit.lumivoxx.com/ig, /wa ... open the normal app but keep that path,
// so each campaign shows up as its own page in Cloudflare Web Analytics.
const CAMPAIGNS = new Set(["/ig", "/insta", "/wa", "/yt", "/fb", "/qr", "/x", "/friends"]);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (CAMPAIGNS.has(url.pathname.replace(/\/$/, "").toLowerCase())) {
      if (url.pathname.endsWith("/")) return Response.redirect(url.origin + url.pathname.slice(0, -1) + url.search, 301);
      const home = await env.ASSETS.fetch(new Request(new URL("/", url), request));
      const res = new Response(home.body, home);
      res.headers.set("Cache-Control", "no-cache");
      return res;
    }
    const upstream = MODELS[url.pathname] || hfUpstream(url.pathname);
    if (!upstream) return env.ASSETS.fetch(request);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });

    const cache = caches.default;
    const key = new Request(url.origin + url.pathname, { method: "GET" });
    let res = await cache.match(key);
    if (!res) {
      const up = await fetch(upstream, { cf: { cacheEverything: true, cacheTtl: 60 * 60 * 24 * 30 } });
      if (up.status === 404) return new Response("Not found", { status: 404 });
      if (!up.ok) return new Response(`Model unavailable (upstream ${up.status})`, { status: 502 });
      res = new Response(up.body, {
        status: 200,
        headers: {
          "Content-Type": up.headers.get("Content-Type") || "application/octet-stream",
          "Content-Length": up.headers.get("Content-Length") || "",
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
      if (!res.headers.get("Content-Length")) res.headers.delete("Content-Length");
      ctx.waitUntil(cache.put(key, res.clone()));
    }
    return request.method === "HEAD" ? new Response(null, { headers: res.headers }) : res;
  },
};
