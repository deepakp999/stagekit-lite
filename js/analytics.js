// Google Analytics 4 — usage counts only. Never sends song names, file names, lyrics or audio.
// Set GA_ID to your measurement ID (G-XXXXXXXXXX). Empty = analytics off.
export const GA_ID = "G-MDGDZ49MWV";

const isLocal = /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(location.hostname);
let ready = false;

// Short campaign links (served by worker.js) become proper GA campaign sources.
const CAMPAIGNS = {
  "/ig": "instagram", "/insta": "instagram", "/wa": "whatsapp", "/yt": "youtube",
  "/fb": "facebook", "/qr": "qr", "/x": "x", "/friends": "friends",
};

export function initAnalytics() {
  if (!GA_ID || isLocal) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { dataLayer.push(arguments); };
  // Consent mode v2: denied by default in the EEA, UK and Switzerland until the visitor agrees
  // (Google's consent message, set up for AdSense, updates this). Granted elsewhere.
  const EEA = ["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IS","IE","IT","LV","LI","LT","LU","MT","NL","NO","PL","PT","RO","SK","SI","ES","SE","GB","CH"];
  const denied = { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "denied" };
  gtag("consent", "default", { ...denied, region: EEA, wait_for_update: 500 });
  gtag("consent", "default", { ad_storage: "granted", ad_user_data: "granted", ad_personalization: "granted", analytics_storage: "granted" });

  const path = location.pathname.replace(/\/$/, "") || "/";
  const src = CAMPAIGNS[path];
  const page = new URL(location.origin + "/");
  if (src) {
    page.searchParams.set("utm_source", src);
    page.searchParams.set("utm_medium", "social");
    page.searchParams.set("utm_campaign", "launch");
  }
  for (const [k, v] of new URLSearchParams(location.search)) if (k.startsWith("utm_")) page.searchParams.set(k, v);

  gtag("js", new Date());
  gtag("config", GA_ID, { page_location: page.href, page_path: "/" });
  const s = document.createElement("script");
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`;
  document.head.appendChild(s);
  ready = true;
}

// track("split_start", { mode: "clean" }) — keep params to small, non-personal values.
export function track(name, params = {}) {
  if (!ready) return;
  try { gtag("event", name, params); } catch {}
}
