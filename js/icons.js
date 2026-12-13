// One consistent line-icon set (shapes from Lucide, ISC licence — https://lucide.dev).
// ic("play") returns inline SVG markup; hydrateIcons() fills every [data-i] element in the page.
const P = (d) => d.map((x) => (x.startsWith("<") ? x : `<path d="${x}"/>`)).join("");
const PATHS = {
  play: P(['<polygon points="6 3 20 12 6 21 6 3"/>']),
  pause: P(['<rect x="6" y="4" width="4" height="16" rx="1"/>', '<rect x="14" y="4" width="4" height="16" rx="1"/>']),
  back: P(["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5"]),
  fwd: P(["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"]),
  sun: P(['<circle cx="12" cy="12" r="4"/>', "M12 2v2", "M12 20v2", "m4.93 4.93 1.41 1.41", "m17.66 17.66 1.41 1.41", "M2 12h2", "M20 12h2", "m6.34 17.66-1.41 1.41", "m19.07 4.93-1.41 1.41"]),
  moon: P(["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"]),
  menu: P(["M4 6h16", "M4 12h16", "M4 18h16"]),
  x: P(["M18 6 6 18", "m6 6 12 12"]),
  left: P(["m15 18-6-6 6-6"]),
  plus: P(["M5 12h14", "M12 5v14"]),
  minus: P(["M5 12h14"]),
  pencil: P(["M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z", "m15 5 4 4"]),
  download: P(["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5", "M12 15V3"]),
  cloud: P(["M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"]),
  save: P(["M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7", "M7 3v4a1 1 0 0 0 1 1h7"]),
  undo: P(["M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"]),
  sparkles: P(["M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z", "M20 3v4", "M22 5h-4"]),
  cpu: P(['<rect x="4" y="4" width="16" height="16" rx="2"/>', '<rect x="9" y="9" width="6" height="6" rx="1"/>', "M15 2v2", "M15 20v2", "M2 15h2", "M2 9h2", "M20 15h2", "M20 9h2", "M9 2v2", "M9 20v2"]),
  star: P(["M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"]),
  help: P(['<circle cx="12" cy="12" r="10"/>', "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", "M12 17h.01"]),
  music: P(["M9 18V5l12-2v13", '<circle cx="6" cy="18" r="3"/>', '<circle cx="18" cy="16" r="3"/>']),
  sliders: P(["M21 4h-7", "M10 4H3", "M21 12h-9", "M8 12H3", "M21 20h-5", "M12 20H3", "M14 2v4", "M8 10v4", "M16 18v4"]),
  chords: P(['<rect x="3" y="3" width="18" height="18" rx="2"/>', "M8 3v18", "M12 3v18", "M16 3v18", "M3 9h18", "M3 15h18", '<circle cx="12" cy="12" r="1.2" fill="currentColor"/>']),
  mic: P(["M12 19v3", "M19 10v2a7 7 0 0 1-14 0v-2", '<rect x="9" y="2" width="6" height="13" rx="3"/>']),
  drum: P(["m2 2 8 8", "m22 2-8 8", '<ellipse cx="12" cy="9" rx="10" ry="5"/>', "M7 13.4v7.9", "M12 14v8", "M17 13.4v7.9", "M2 9v8a10 5 0 0 0 20 0V9"]),
  keys: P(['<rect x="2" y="4" width="20" height="16" rx="2"/>', "M6 4v8", "M10 4v8", "M14 4v8", "M18 4v8", "M8 12v8", "M12 12v8", "M16 12v8"]),
  guitar: P(["m11.9 12.1 4.514-4.514", "M20.1 2.3a1 1 0 0 0-1.4 0l-1.114 1.114A2 2 0 0 0 17 4.828v1.344a2 2 0 0 1-.586 1.414A2 2 0 0 1 17.828 7h1.344a2 2 0 0 0 1.414-.586L21.7 5.3a1 1 0 0 0 0-1.4z", "m6 16 2 2", "M8.2 9.9C8.7 8.8 9.8 8 11 8c2.8 0 5 2.2 5 5 0 1.2-.8 2.3-1.9 2.8l-.9.4A2 2 0 0 0 12 18a4 4 0 0 1-4 4c-3.3 0-6-2.7-6-6a4 4 0 0 1 4-4 2 2 0 0 0 1.8-1.2z"]),
  headphones: P(["M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"]),
  wave: P(["M2 10v3", "M6 6v11", "M10 3v18", "M14 8v7", "M18 5v13", "M22 10v3"]),
  paste: P(['<rect x="8" y="2" width="8" height="4" rx="1"/>', "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"]),
  search: P(['<circle cx="11" cy="11" r="8"/>', "m21 21-4.3-4.3"]),
  external: P(["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"]),
  timer: P(["M10 2h4", "m12 14 3-3", '<circle cx="12" cy="14" r="8"/>']),
  replace: P(["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"]),
  trash: P(["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"]),
  enter: P(["M20 4v7a4 4 0 0 1-4 4H4", "m9 10-5 5 5 5"]),
  check: P(["M20 6 9 17l-5-5"]),
  gauge: P(["m12 14 4-4", "M3.34 19a10 10 0 1 1 17.32 0"]),
  bell: P(["M10.268 21a2 2 0 0 0 3.464 0", "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"]),
  upload: P(["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m17 8-5-5-5 5", "M12 3v12"]),
};

export function ic(name, cls = "") {
  return `<svg class="i${cls ? " " + cls : ""}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name] || ""}</svg>`;
}

// <button data-i="download">Download</button>  ->  icon placed before the text.
export function hydrateIcons(root = document) {
  root.querySelectorAll("[data-i]").forEach((el) => {
    if (el.querySelector(":scope > svg.i")) return;
    el.insertAdjacentHTML("afterbegin", ic(el.dataset.i));
  });
}

// Set an element to icon + text in one go (for labels that change at runtime).
export function setIconLabel(el, name, text) {
  el.innerHTML = ic(name) + (text ? `<span>${text}</span>` : "");
}
