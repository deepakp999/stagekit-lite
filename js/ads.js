// Google AdSense. Set ADSENSE_CLIENT to your publisher ID (same one Codewise uses), and optionally
// slot IDs from AdSense → Ads → By ad unit. With no slot IDs, Auto ads still work once the script loads.
// Ads never load on localhost, so local testing stays clean.
export const ADSENSE_CLIENT = "ca-pub-9139184252658211";        // e.g. "ca-pub-1234567890123456"
const SLOTS = { sidebar: "", content: "" }; // e.g. { sidebar: "1234567890", content: "0987654321" }

export function initAds() {
  if (!ADSENSE_CLIENT || /^(localhost|127\.|0\.0\.0\.0)/.test(location.hostname)) return;

  const s = document.createElement("script");
  s.async = true;
  s.crossOrigin = "anonymous";
  s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
  document.head.appendChild(s);

  document.querySelectorAll(".ad[data-slot]").forEach((box) => {
    const slot = SLOTS[box.dataset.slot];
    if (!slot) return;
    box.innerHTML = `<ins class="adsbygoogle" style="display:block" data-ad-client="${ADSENSE_CLIENT}"
      data-ad-slot="${slot}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;
    box.classList.add("live");
    (window.adsbygoogle = window.adsbygoogle || []).push({});
  });
}
