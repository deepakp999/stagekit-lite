// First-visit intro: tells a new visitor what StageKit Lite does, in under a minute.
// - Inline welcome card on the empty home screen (not a pop-up, so it never covers the page or ads).
//   Shown until the visitor hides it or adds a song; after that a one-line tagline stays.
// - "What StageKit does" in the menu and a link in Help reopen it as a dialog.
// - The card shows a small CSS animation (instant, nothing to download). When INTRO_VIDEO is set in
//   config.js, "Watch the 1-minute video" and the reopened dialog play that captioned video, with soft music.
import { INTRO_VIDEO, INTRO_POSTER } from "./config.js";
import { hydrateIcons } from "./icons.js";

const SEEN = "skl-intro-hidden-v1";
const PHONE = matchMedia("(max-width: 760px)");

const STEPS = [
  ["Add a song", "Any MP3 or audio file you have, or our demo song."],
  ["Split it into parts", "AI separates the voice from the music, right on your device."],
  ["Practise your way", "Take the singer out, change the key, slow it down, loop a hard bit, follow chords and lyrics."],
  ["Learn the tune", "See the melody as falling piano notes or sheet music, and hear it played on piano."],
];

function media(inDialog) {
  if (INTRO_VIDEO && inDialog) {
    const poster = INTRO_POSTER ? ` poster="${INTRO_POSTER}"` : "";
    return `<video class="intro-video" src="${INTRO_VIDEO}"${poster} loop playsinline controls preload="auto" aria-label="A one-minute video showing StageKit Lite in use"></video>`;
  }
  // A small animated mixer that acts out the three steps (CSS only, stops for reduced motion).
  return `<div class="intro-art" aria-hidden="true">
    <div class="ia-song"><span class="ia-file">♪ my-song.mp3</span></div>
    <div class="ia-rows">
      <div class="ia-row voc"><b>Vocals</b><i class="ia-wave"></i><em>M</em></div>
      <div class="ia-row"><b>Drums</b><i class="ia-wave"></i><em>M</em></div>
      <div class="ia-row"><b>Bass</b><i class="ia-wave"></i><em>M</em></div>
      <div class="ia-row"><b>Music</b><i class="ia-wave"></i><em>M</em></div>
    </div>
    <div class="ia-chips"><span class="ia-chip k">Key −2</span><span class="ia-chip s">Speed 85%</span><span class="ia-chip l">♫ Lyrics</span><span class="ia-chip n">🎹 Notes</span></div>
    <div class="ia-caps"><span>1 · Add a song</span><span>2 · It splits into parts</span><span>3 · Mute the singer, change key, slow down</span></div>
  </div>`;
}

function cardHTML(inDialog) {
  return `
    ${inDialog ? "" : `<button class="iconbtn intro-x" data-act="hide" aria-label="Hide intro" title="Hide intro" data-i="x"></button>`}
    <div class="intro-media">${media(inDialog)}</div>
    <div class="intro-body">
      <p class="intro-kicker">Free practice tool for singers and musicians</p>
      <h2 ${inDialog ? 'id="introH" tabindex="-1"' : ""}>Sing or play along to any song</h2>
      <ol class="intro-steps">${STEPS.map(([b, s], n) => `<li><span class="n">${n + 1}</span><span><b>${b}</b><small>${s}</small></span></li>`).join("")}</ol>
      <div class="intro-actions">
        <button class="btn primary" data-act="demo" data-i="play">Try the demo song</button>
        <button class="btn" data-act="add" data-i="plus">Add my own song</button>
      </div>
      <p class="muted small intro-privacy">Nothing is uploaded. It all runs in your browser.${INTRO_VIDEO && !inDialog ? ` <button class="linkbtn intro-watch" data-act="video" data-i="play">Watch the 1-minute video</button>` : ""}</p>
    </div>`;
}

let opts = null;
let state = { hidden: false, songs: 0 };

function seenSet() { try { localStorage.setItem(SEEN, "1"); } catch {} }
function seenGet() { try { return localStorage.getItem(SEEN) === "1"; } catch { return false; } }

function wire(root, where) {
  root.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => {
    const act = b.dataset.act;
    opts.track?.("intro_click", { action: act, where });
    if (where === "dialog") $dlg().close();
    if (act === "demo") opts.onDemo();
    else if (act === "add") opts.onAdd();
    else if (act === "video") openIntro("card");
    else if (act === "hide") { state.hidden = true; seenSet(); render(); }
  }));
  hydrateIcons(root);
}

const $dlg = () => document.getElementById("intro");

// Inline card lives in the stage's empty area on computers, at the top of the song list on phones.
function render() {
  const card = document.getElementById("introCard");
  const line = document.getElementById("introLine");
  if (!card || !line) return;
  const home = PHONE.matches ? document.getElementById("songsView") : document.getElementById("empty");
  const showCard = !state.songs && !state.hidden;
  const showLine = !state.songs && state.hidden;
  for (const el of [line, card]) if (el.parentElement !== home) home.prepend(el);
  if (showCard && !card.dataset.built) {
    card.innerHTML = cardHTML(false); card.dataset.built = "1"; wire(card, "card");
    opts.track?.("intro_shown", { where: PHONE.matches ? "phone" : "computer" });
  }
  card.hidden = !showCard;
  line.hidden = !showLine;
  document.body.classList.toggle("has-intro", showCard);
  const v = card.querySelector("video");
  if (v) { if (showCard) v.play?.().catch(() => {}); else v.pause?.(); }
}

export function openIntro(from = "menu") {
  const d = $dlg();
  d.innerHTML = `<button class="iconbtn intro-x" data-close aria-label="Close" title="Close" data-i="x"></button><div class="intro-card in-dialog">${cardHTML(true)}</div>`;
  d.querySelector("[data-close]").onclick = () => d.close();
  wire(d, "dialog");
  d.showModal();
  d.querySelector("#introH")?.focus?.();
  // Opened by a tap, so the video may start with its soft background music; if the browser says no, play muted.
  const v = d.querySelector("video");
  if (v) { v.volume = 0.6; v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); }
  opts.track?.("intro_open", { from });
}

// Call once at start; call updateIntro(songCount) whenever the library changes.
export function initIntro(o) {
  opts = o;
  state.hidden = seenGet();
  const d = $dlg();
  d.addEventListener("close", () => { d.querySelector("video")?.pause(); d.innerHTML = ""; });
  document.getElementById("introLineBtn")?.addEventListener("click", () => openIntro("tagline"));
  PHONE.addEventListener?.("change", render);
}

export function updateIntro(songCount) {
  if (!opts) return;
  // Adding a first song counts as having seen it: they know what to do now.
  if (songCount && !state.hidden) { state.hidden = true; seenSet(); }
  state.songs = songCount;
  render();
}
