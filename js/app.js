import { Engine } from "./engine.js";
import { saveSong, getSong, deleteSong, listSongs, storageEstimate } from "./store.js";

const $ = (s) => document.querySelector(s);
const engine = new Engine();
let current = null;          // song record from the library
let saveTimer = null;
let keyTimer = null;

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const cleanName = (f) => f.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();

// ---------- library ----------

async function renderLibrary() {
  const songs = await listSongs();
  const ul = $("#library");
  ul.innerHTML = songs.length ? "" : `<li class="muted">No songs yet</li>`;
  for (const s of songs) {
    const li = document.createElement("li");
    li.className = current?.id === s.id ? "active" : "";
    li.innerHTML = `<button class="song"><span></span><small>${s.trackCount} track${s.trackCount > 1 ? "s" : ""}</small></button>
                    <button class="del" title="Delete from this browser" aria-label="Delete">✕</button>`;
    li.querySelector("span").textContent = s.title;
    li.querySelector(".song").onclick = () => openSong(s.id);
    li.querySelector(".del").onclick = async () => {
      if (!confirm(`Delete “${s.title}” from this browser?`)) return;
      await deleteSong(s.id);
      if (current?.id === s.id) closeSong();
      renderLibrary();
    };
    ul.appendChild(li);
  }
  const est = await storageEstimate();
  $("#storage").textContent = est ? `${(est.usage / 1e6).toFixed(0)} MB used on this device` : "";
}

async function addFiles(files) {
  files = [...files].filter((f) => f.type.startsWith("audio/") || /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i.test(f.name));
  if (!files.length) return toast("Please choose audio files (MP3, WAV, FLAC, M4A, OGG).");
  const title = files.length === 1 ? cleanName(files[0].name) : prompt("Song name", cleanName(files[0].name)) || "Untitled";
  const song = {
    id: uid(), title, created: Date.now(),
    tracks: files.map((f) => ({ name: files.length === 1 ? "Full mix" : cleanName(f.name), blob: f })),
    settings: { semitones: 0, tempo: 1, mix: {} },
  };
  await saveSong(song);
  await renderLibrary();
  openSong(song.id);
}

async function openSong(id) {
  setBusy("Loading…");
  try {
    current = await getSong(id);
    await engine.load(current.tracks);
    const st = current.settings || {};
    engine.tracks.forEach((t) => {
      const m = st.mix?.[t.name];
      if (m) Object.assign(t, { vol: m.vol, mute: m.mute, solo: m.solo });
    });
    engine._applyGains();
    $("#empty").hidden = true;
    $("#player").hidden = false;
    $("#title").textContent = current.title;
    $("#key").value = st.semitones || 0;
    $("#tempo").value = Math.round((st.tempo || 1) * 100);
    renderTracks();
    renderLibrary();
    if (st.semitones || (st.tempo && st.tempo !== 1)) await applyKeyTempo();
  } catch (e) {
    console.error(e);
    toast("Couldn't open this song — the file may be in a format your browser can't decode.");
  } finally {
    setBusy(null);
    updateLabels();
  }
}

function closeSong() {
  engine.stop();
  current = null;
  $("#player").hidden = true;
  $("#empty").hidden = false;
}

function persistSettings() {
  if (!current) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    current.settings = {
      semitones: engine.semitones,
      tempo: engine.tempo,
      mix: Object.fromEntries(engine.tracks.map((t) => [t.name, { vol: t.vol, mute: t.mute, solo: t.solo }])),
    };
    saveSong(current);
  }, 400);
}

// ---------- mixer ----------

function renderTracks() {
  const box = $("#tracks");
  box.innerHTML = "";
  engine.tracks.forEach((t, i) => {
    const row = document.createElement("div");
    row.className = "track";
    row.innerHTML = `
      <span class="tname"></span>
      <input type="range" min="0" max="1.5" step="0.01" aria-label="Volume">
      <button class="m" title="Mute">M</button>
      <button class="s" title="Solo">S</button>`;
    row.querySelector(".tname").textContent = t.name;
    const vol = row.querySelector("input");
    vol.value = t.vol;
    vol.oninput = () => { engine.setVolume(i, +vol.value); persistSettings(); };
    const m = row.querySelector(".m"), s = row.querySelector(".s");
    const sync = () => { m.classList.toggle("on", t.mute); s.classList.toggle("on", t.solo); };
    m.onclick = () => { engine.toggleMute(i); sync(); persistSettings(); };
    s.onclick = () => { engine.toggleSolo(i); sync(); persistSettings(); };
    sync();
    box.appendChild(row);
  });
}

// ---------- transport ----------

function updateLabels() {
  const semis = +$("#key").value;
  $("#keyLabel").textContent = semis === 0 ? "Original key" : `${semis > 0 ? "+" : ""}${semis} semitone${Math.abs(semis) > 1 ? "s" : ""}`;
  $("#tempoLabel").textContent = `${$("#tempo").value}%`;
  $("#play").textContent = engine.playing ? "❚❚" : "▶";
  $("#play").setAttribute("aria-label", engine.playing ? "Pause" : "Play");
}

function tick() {
  const d = engine.duration || 0, p = engine.position;
  $("#time").textContent = `${fmt(p)} / ${fmt(d)}`;
  if (!$("#seek").matches(":active")) $("#seek").value = d ? (p / d) * 1000 : 0;
  requestAnimationFrame(tick);
}

async function applyKeyTempo() {
  const semis = +$("#key").value;
  const tempo = +$("#tempo").value / 100;
  if (semis === engine.semitones && tempo === engine.tempo) return;
  setBusy("Changing key/tempo… 0%");
  try {
    const applied = await engine.setKeyTempo(semis, tempo, (p) => setBusy(`Changing key/tempo… ${Math.round(p * 100)}%`));
    if (applied) { persistSettings(); setBusy(null); }
  } catch (e) {
    console.error(e);
    setBusy(null);
    toast("Key/tempo change failed in this browser.");
  }
  updateLabels();
}

function scheduleKeyTempo() {
  updateLabels();
  clearTimeout(keyTimer);
  keyTimer = setTimeout(applyKeyTempo, 500);
}

// ---------- ui helpers ----------

function setBusy(msg) {
  $("#busy").hidden = !msg;
  if (msg) $("#busy").textContent = msg;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.hidden = true), 4000);
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- wiring ----------

$("#file").onchange = (e) => { addFiles(e.target.files); e.target.value = ""; };
const drop = document.body;
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("dragging"); });
drop.addEventListener("dragleave", (e) => { if (e.target === drop) drop.classList.remove("dragging"); });
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("dragging"); addFiles(e.dataTransfer.files); });

$("#play").onclick = () => { engine.playing ? engine.pause() : engine.play(); updateLabels(); };
$("#back").onclick = () => engine.seek(engine.position - 5);
$("#fwd").onclick = () => engine.seek(engine.position + 5);
$("#seek").oninput = (e) => engine.seek((e.target.value / 1000) * engine.duration);
$("#key").oninput = scheduleKeyTempo;
$("#tempo").oninput = scheduleKeyTempo;
$("#keyDown").onclick = () => { $("#key").stepDown(); scheduleKeyTempo(); };
$("#keyUp").onclick = () => { $("#key").stepUp(); scheduleKeyTempo(); };
$("#reset").onclick = () => { $("#key").value = 0; $("#tempo").value = 100; scheduleKeyTempo(); };
engine.onEnded = updateLabels;

$("#export").onclick = async () => {
  setBusy("Rendering mix…");
  try {
    const blob = await engine.exportMix();
    const tag = [engine.semitones ? `${engine.semitones > 0 ? "+" : ""}${engine.semitones}st` : "", engine.tempo !== 1 ? `${Math.round(engine.tempo * 100)}pct` : ""].filter(Boolean).join(" ");
    download(blob, `${current.title}${tag ? " (" + tag + ")" : ""}.wav`);
  } finally { setBusy(null); }
};

document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea") || $("#player").hidden) return;
  if (e.code === "Space") { e.preventDefault(); $("#play").click(); }
  if (e.code === "ArrowLeft") $("#back").click();
  if (e.code === "ArrowRight") $("#fwd").click();
});

renderLibrary();
updateLabels();
tick();
