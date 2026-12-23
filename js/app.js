import { Engine } from "./engine.js";
import { saveSong, getSong, deleteSong, listSongs, clearSongs } from "./store.js";
import { makeZip, readZip } from "./zip.js";
import * as drive from "./drive.js";
import { initAds } from "./ads.js";
import { initAnalytics, track } from "./analytics.js";
import { ic, hydrateIcons, setIconLabel } from "./icons.js";
import { guitarSVG, pianoSVG, chordNotes } from "./shapes.js";
import { PianoView, PianoSynth, chordNotesForStaff, melodyLift, chordRoot, splitAtBars } from "./pianoroll.js";
import { loadVexFlow, estimateBeat, buildScore, renderScore, scoreToPdf } from "./notation.js";
import { separate, isModelCached, isLiteModelCached, isCleanModelCached, hasWebGPU } from "./separate.js";
import { MODEL_SIZE_MB, WHISPER_MODELS, WHISPER_CACHE, SPLEETER, MDX } from "./config.js";
import { phrase, theory } from "./melody-fuse.js";
import { chordName, chordIntervals, keyName, keyUsesFlats, noteName } from "./chords.js";
import { initIntro, updateIntro, openIntro } from "./intro.js";
const CHORD_SR = 22050; // Basic Pitch rate
const CHORDS_VERSION = 4;
// Melody as a pianist plays it (ornaments folded in, legato, on the beat). Raw notes stay saved,
// so better phrasing later applies to songs already done.
const phrased = { key: "", notes: [] };
function melodyNotes(song) {
  const m = song?.melody; if (!m?.notes?.length) return [];
  const k = `${song.id}|${m.created}|${m.notes.length}|${m.beat?.beat}|${m.beat?.firstDownbeat}|${song.analysis?.version}|${song.analysis?.chords?.length}`;
  if (phrased.key !== k) { phrased.key = k; phrased.notes = theory(phrase(m.notes, m.beat), { key: song.analysis?.key, chords: song.analysis?.chords, beat: m.beat }); }
  return phrased.notes;
}
// Older chord results are found again (and the piano's bar lines follow the new beat).
function dropStaleChords(song) {
  if (song?.analysis && (song.analysis.version || 1) < CHORDS_VERSION && song.tracks?.length) { delete song.analysis; if (song.melody) delete song.melody.beat; }
}
let simpleChords = false;
try { simpleChords = localStorage.getItem("skl-simple-chords") === "1"; } catch {}

const $ = (s) => document.querySelector(s);
const engine = new Engine();
let current = null;          // song record from the library
let saveTimer = null;
let keyTimer = null;
let loop = { a: null, b: null };
let chordJob = null;        // songId being analysed
let chordIdx = -1;          // current chord index (for highlighting)
let showChords = false;
try { showChords = localStorage.getItem("skl-chords") === "1"; } catch {}
let sepJob = null;
let lyrJob = null;          // { songId, title, worker } while transcribing
let lyrIdx = -1;
let showLyrics = false;
try { showLyrics = localStorage.getItem("skl-lyrics") === "1"; } catch {}          // { songId, title, job } while a separation runs

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const cleanName = (f) => f.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
const AUDIO_RE = /\.(mp3|wav|flac|m4a|aac|ogg|opus|webm)$/i;

// ---------- library ----------

async function renderLibrary() {
  const songs = await listSongs();
  const ul = $("#library");
  ul.innerHTML = songs.length ? "" : `<li class="muted small none">Songs you add appear here.</li><li class="none"><button class="btn demo" data-i="play">Try a demo song</button></li>`;
  ul.querySelector(".demo")?.addEventListener("click", () => pickDemo());
  updateIntro(songs.length);
  hydrateIcons(ul);
  for (const s of songs) {
    const li = document.createElement("li");
    li.className = current?.id === s.id ? "active" : "";
    li.innerHTML = `<button class="song"><span></span><small>${s.trackCount > 1 ? s.trackCount + " parts" : "Full mix"}</small></button>
                    <button class="del" title="Delete from this browser" aria-label="Delete">${ic("trash")}</button>`;
    li.querySelector("span").textContent = s.title;
    if (s.driveId) li.querySelector("small").insertAdjacentHTML("beforeend", ` · <span class="cloud" title="Also saved in your Google Drive">${ic("cloud")} in Drive</span>`);
    li.querySelector(".song").onclick = () => openSong(s.id);
    li.querySelector(".del").onclick = async () => {
      if (!confirm(s.driveId
        ? `Remove “${s.title}” from this browser? It stays in your Google Drive, so you can open it again any time.`
        : `Delete “${s.title}” from this browser? This can't be undone.`)) return;
      await deleteSong(s.id);
      if (current?.id === s.id) closeSong();
      renderLibrary();
    };
    ul.appendChild(li);
  }
  // Our own figures (the browser's estimate can lag for hours after deleting).
  const models = await modelCacheNames();
  const songBytes = songs.reduce((n, s) => n + s.bytes, 0);
  const modelBytes = await modelCacheBytes(models);
  const mb = (b) => (b < 1e6 && b > 0 ? "<1" : (b / 1e6).toFixed(0)) + " MB";
  $("#storage").textContent = songs.length || modelBytes
    ? `On this device: songs ${mb(songBytes)} · AI ${mb(modelBytes)}`
    : "";
  $("#clearModels").hidden = !models.length || !!sepJob || !!lyrJob;
  $("#clearSongs").hidden = !songs.length || !!sepJob || !!lyrJob;
  $("#clearSongs").textContent = `Clear all songs (${songs.length})`;
  renderDrive();
}

// AI model downloads live in Cache Storage; songs live in IndexedDB. Removing models keeps songs.
const MODEL_CACHES = ["stagekit-lite-models-v1", "transformers-cache"];
async function modelCacheNames() {
  try {
    const out = [];
    for (const k of await caches.keys()) {
      if (MODEL_CACHES.includes(k) && (await (await caches.open(k)).keys()).length) out.push(k);
    }
    return out;
  } catch { return []; }
}
async function modelCacheBytes(names) {
  let total = 0;
  try {
    for (const k of names) {
      const c = await caches.open(k);
      for (const req of await c.keys()) {
        const res = await c.match(req);
        const len = +res?.headers.get("Content-Length");
        total += len > 0 ? len : (await res.blob()).size; // blob() of a cached file is disk-backed
      }
    }
  } catch {}
  return total;
}

async function clearModels() {
  if (sepJob || lyrJob) return toast("Wait for the current job to finish first.");
  if (!confirm("Remove the downloaded AI models (stems and lyrics)? Your songs, their parts and lyrics stay. The models download again next time you use those features.")) return;
  for (const k of await modelCacheNames()) { try { await caches.delete(k); } catch {} }
  toast("AI models removed.");
  renderLibrary();
  if (current) updateSepUI();
}

// ---------- save / restore a song as one file ----------

const EXT = { "audio/wav": "wav", "audio/x-wav": "wav", "audio/flac": "flac", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/opus": "opus", "audio/webm": "webm", "audio/aac": "aac" };
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
const extOf = (t) => EXT[t.blob.type] || (t.blob.name || "").split(".").pop().toLowerCase() || "audio";
const safeName = (s) => s.replace(/[\\/:*?"<>|#%&{}$!'@+`=]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "song";

async function exportSong(song) {
  const files = [], tracks = [];
  song.tracks.forEach((t, i) => {
    const file = `tracks/${String(i + 1).padStart(2, "0")} ${safeName(t.name)}.${extOf(t)}`;
    files.push({ name: file, data: t.blob });
    tracks.push({ name: t.name, file });
  });
  let original = null;
  if (song.original) {
    original = { name: song.original.name, file: `original.${extOf(song.original)}` };
    files.push({ name: original.file, data: song.original.blob });
  }
  const manifest = {
    format: "stagekit-song", version: 1, app: "StageKit Lite", saved: new Date().toISOString(),
    title: song.title, created: song.created, settings: song.settings || {},
    analysis: song.analysis || null, lyrics: song.lyrics || null, melody: song.melody || null, tracks, original,
  };
  return makeZip([{ name: "manifest.json", data: JSON.stringify(manifest, null, 2) }, ...files]);
}

// "Save to Google Drive instead of Downloads" (remembered; only when Drive is connected).
function savesToDrive() { return savesToDrive.pref && drive.driveAvailable() && (drive.driveConnected() || drive.wasConnected()); }
try { savesToDrive.pref = localStorage.getItem("skl-drive-default") === "1"; } catch { savesToDrive.pref = false; }

function updateSaveLabels() {
  const d = savesToDrive();
  setIconLabel($("#export"), d ? "cloud" : "download", d ? "Save my version to Drive" : "Download my version");
  setIconLabel($("#saveSong"), d ? "cloud" : "save", d ? "Save song + parts to Drive" : "Save song + parts");
}

// Put a finished file in Drive (StageKit folder) or the Downloads folder, depending on the setting.
// On phones, hand files to the system share sheet (Save to Files, the Google Drive app, WhatsApp…).
async function shareOrDownload(blob, name, mime) {
  if (IS_MOBILE && navigator.canShare) {
    const file = new File([blob], name, { type: mime || blob.type || "application/octet-stream" });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return "shared"; }
      catch (e) { if (e.name === "AbortError") return "cancelled"; }
    }
  }
  download(blob, name);
  return "downloaded";
}
async function deliver(blob, name, mime) {
  if (!savesToDrive()) return shareOrDownload(blob, name, mime);
  await drive.uploadFile(blob, name, mime, {}, (p) => setBusy(`Saving to Google Drive… ${Math.round(p * 100)}%`));
  toast(`Saved “${name}” to your Google Drive (StageKit folder).`);
}

async function saveCurrentSong() {
  if (!current) return;
  if (savesToDrive()) return saveToDrive(); // keeps the Drive link so re-saving updates the same file
  setBusy("Preparing your file…");
  try {
    const blob = await exportSong(current);
    if ((await shareOrDownload(blob, `${safeName(current.title)}.stagekit.zip`, "application/zip")) === "cancelled") return;
    current.unsaved = false;
    try { await saveSong(current); } catch {} // only a flag; a full browser must not undo the export
    renderBackup();
    toast(`Saved “${current.title}”. Drop this file into StageKit any time to get the song, its parts and lyrics back.`);
  } catch (e) {
    console.error(e);
    toast("Couldn't create the file. The song may be too large for this device's memory.");
  } finally { setBusy(null); }
}

async function importSongFile(file) {
  const files = await readZip(file);
  if (!files["manifest.json"]) throw new Error("This .zip isn't a song saved by StageKit.");
  const m = JSON.parse(await files["manifest.json"].text());
  if (m.format !== "stagekit-song") throw new Error("This .zip isn't a song saved by StageKit.");
  const asTrack = (t) => {
    const data = files[t.file];
    if (!data) throw new Error(`The saved file is missing ${t.file}.`);
    return { name: t.name, blob: new Blob([data], { type: MIME[t.file.split(".").pop()] || "" }) };
  };
  const song = {
    id: uid(), title: m.title || cleanName(file.name.replace(/\.stagekit\.zip$/i, "")), created: Date.now(),
    tracks: m.tracks.map(asTrack),
    settings: m.settings || { semitones: 0, tempo: 1, mix: {} },
  };
  if (m.original) song.original = asTrack(m.original);
  if (m.analysis) song.analysis = m.analysis;
  if (m.melody) song.melody = m.melody;
  if (m.lyrics) song.lyrics = m.lyrics;
  await saveSong(song);
  return song;
}

// ---------- Google Drive ----------

let driveFiles = null; // last listing, or null when not loaded
const fmtMB = (b) => `${Math.max(1, Math.round((+b || 0) / 1e6))} MB`;
const fmtDate = (s) => new Date(s).toLocaleDateString(undefined, { day: "numeric", month: "short" });

let driveRenderSeq = 0;
async function renderDrive() {
  const seq = ++driveRenderSeq; // a newer render supersedes this one (avoids duplicate rows)
  const box = $("#driveBox");
  box.hidden = !drive.driveAvailable();
  if (box.hidden) return;
  const connected = drive.driveConnected();
  $("#driveConnect").hidden = connected;
  $("#driveIntro").hidden = connected;
  $("#driveDisconnect").hidden = !connected;
  $("#drivePick").hidden = !connected || !drive.pickerAvailable();
  $("#driveDefaultRow").hidden = !connected;
  $("#driveDefault").checked = savesToDrive.pref;
  updateSaveLabels();
  $("#driveSave").hidden = !current || savesToDrive();
  const ul = $("#driveList");
  if (!connected || !driveFiles) { ul.innerHTML = ""; return; }
  if (!driveFiles.length) {
    ul.innerHTML = "";
    $("#driveStatus").textContent = "No songs in your Drive yet. Open a song and tap Save to Drive.";
    return;
  }
  $("#driveStatus").textContent = "";
  const local = await listSongs();
  if (seq !== driveRenderSeq) return;
  const frag = document.createDocumentFragment();
  for (const f of driveFiles) {
    const here = local.find((s) => s.driveId === f.id);
    const li = document.createElement("li");
    li.innerHTML = `<button class="open"><span></span><small></small></button>`;
    li.querySelector("span").textContent = f.appProperties?.stagekitTitle || f.name.replace(/\.stagekit\.zip$/i, "");
    li.querySelector("small").textContent = `${fmtMB(f.size)} · ${fmtDate(f.modifiedTime)}`;
    if (here) li.insertAdjacentHTML("beforeend", `<span class="local">on this device</span>`);
    li.querySelector(".open").onclick = () => openFromDrive(f, here);
    frag.appendChild(li);
  }
  ul.replaceChildren(frag);
}

async function refreshDrive() {
  try {
    $("#driveStatus").textContent = "Loading your Drive songs…";
    driveFiles = await drive.listSongs();
  } catch (e) {
    console.error(e);
    driveFiles = null;
    $("#driveStatus").textContent = e.message;
  }
  renderDrive();
}

async function connectDrive() {
  try {
    await drive.connect();
    await refreshDrive();
  } catch (e) {
    console.error(e);
    toast(e.message);
  }
  renderDrive();
}

async function openFromDrive(file, here) {
  if (here) return openSong(here.id);
  setBusy("Downloading from Google Drive… 0%");
  try {
    const blob = await drive.downloadSong(file, (p) => setBusy(`Downloading from Google Drive… ${Math.round(p * 100)}%`));
    setBusy("Opening…");
    const song = await importSongFile(blob);
    song.driveId = file.id;
    await saveSong(song);
    await renderLibrary();
    await openSong(song.id);
    toast(`Opened “${song.title}” from Drive. When you're done, tap the bin icon in Your songs to free space. It stays in Drive.`);
  } catch (e) {
    console.error(e);
    toast(/storage|quota/i.test(`${e.name} ${e.message}`) ? "Your browser's storage is full. Remove a song and try again." : e.message);
  } finally {
    setBusy(null);
    renderDrive();
  }
}

async function saveToDrive() {
  if (!current) return;
  const song = current;
  setBusy("Preparing…");
  try {
    if (!drive.driveConnected()) await drive.connect();
    const blob = await exportSong(song);
    const name = `${safeName(song.title)}.stagekit.zip`;
    const progress = (p) => setBusy(`Saving to Google Drive… ${Math.round(p * 100)}%`);
    let id;
    try {
      id = await drive.uploadSong(blob, name, song.title, song.driveId, progress);
    } catch (e) {
      if (!song.driveId) throw e;
      id = await drive.uploadSong(blob, name, song.title, null, progress); // the old Drive copy was deleted: save a new one
    }
    song.driveId = id;
    song.unsaved = false;
    await saveSong(song);
    if (current?.id === song.id) renderBackup();
    await renderLibrary();
    await refreshDrive();
    toast(`Saved “${song.title}” to Google Drive (StageKit folder). Open it on any device from Google Drive. You can now remove it from this browser with the bin icon.`);
  } catch (e) {
    console.error(e);
    toast(e.message);
  } finally {
    setBusy(null);
  }
}

// Songs the user uploaded to Drive themselves (any folder): choose them in Google's picker.
async function pickFromDrive() {
  let picked;
  try {
    picked = await drive.pickFiles();
  } catch (e) {
    console.error(e);
    return toast(e.message);
  }
  if (!picked.length) return;
  const files = [];
  try {
    for (let i = 0; i < picked.length; i++) {
      const f = picked[i];
      const label = picked.length > 1 ? ` (${i + 1} of ${picked.length})` : "";
      files.push(await drive.downloadFile(f, (p) => setBusy(`Downloading “${f.name}”${label}… ${Math.round(p * 100)}%`)));
    }
  } catch (e) {
    console.error(e);
    setBusy(null);
    return toast(e.message);
  }
  setBusy(null);
  // Several plain audio files at once would be treated as stems of one song; add them one by one instead.
  const packages = files.filter((f) => /\.zip$/i.test(f.name));
  const audio = files.filter((f) => !/\.zip$/i.test(f.name));
  if (packages.length) await addFiles(packages);
  for (const a of audio) await addFiles([a]);
  if (audio.length > 1) toast(`Added ${audio.length} songs from Google Drive.`);
}

function disconnectDrive() {
  drive.disconnect();
  driveFiles = null;
  $("#driveStatus").textContent = "";
  renderDrive();
}

async function clearAllSongs() {
  const songs = await listSongs();
  if (!songs.length) return;
  if (!confirm(`Delete all ${songs.length} song${songs.length > 1 ? "s" : ""} from this browser, including their parts, chords and lyrics?\n\nThis can't be undone. To keep a song, open it and tap “Save song + parts” first. You can drop that file back in later.`)) return;
  engine.stop();
  await clearSongs();
  closeSong();
  renderLibrary();
  toast("All songs cleared.");
}

async function addFiles(files) {
  files = [...files];
  const isPackage = (f) => /\.zip$/i.test(f.name) || f.type === "application/zip" || f.type === "application/x-zip-compressed";
  const packages = files.filter(isPackage);
  if (packages.length) {
    let last = null;
    setBusy("Restoring saved song…");
    try {
      for (const f of packages) last = await importSongFile(f);
    } catch (e) {
      console.error(e);
      toast(/storage|quota/i.test(`${e.name} ${e.message}`) ? "Your browser's storage is full. Delete a song and try again." : e.message);
    } finally { setBusy(null); }
    if (last) {
      await renderLibrary();
      await openSong(last.id);
      toast(packages.length > 1 ? `Restored ${packages.length} songs.` : `Restored “${last.title}” with its parts.`);
    }
    files = files.filter((f) => !isPackage(f));
    if (!files.length) return;
  }
  files = files.filter((f) => f.type.startsWith("audio/") || AUDIO_RE.test(f.name));
  if (!files.length) return toast("That doesn't look like an audio file. Try MP3, WAV, FLAC, M4A or OGG, or a saved .stagekit.zip.");
  let title = cleanName(files[0].name);
  if (files.length > 1) title = prompt(`Adding ${files.length} files as parts of one song. What's it called?`, title) || "Untitled";
  const song = {
    id: uid(), title, created: Date.now(),
    tracks: files.map((f) => ({ name: files.length === 1 ? "Full mix" : cleanName(f.name), blob: f })),
    settings: { semitones: 0, tempo: 1, mix: {} },
  };
  track("song_added", { stems: files.length, device: IS_MOBILE ? "phone" : "computer" });
  try {
    await saveSong(song);
  } catch (e) {
    console.error(e);
    return toast("Your browser's storage is full. Delete a song and try again.");
  }
  await renderLibrary();
  openSong(song.id);
}

let openSeq = 0;
async function openSong(id) {
  const seq = ++openSeq;
  setBusy("Opening song…");
  try {
    const song = await getSong(id);
    if (seq !== openSeq) return;
    const loaded = await engine.load(song.tracks);
    if (loaded === false || seq !== openSeq) return; // superseded by a newer openSong
    current = song;
    lyrPasting = false; lyrSyncing = null;
    const st = current.settings || {};
    engine.tracks.forEach((t) => {
      const m = st.mix?.[t.name];
      if (m) Object.assign(t, { vol: m.vol, mute: m.mute, solo: m.solo });
    });
    engine._applyGains();
    clearLoop();
    $("#empty").hidden = true;
    $("#player").hidden = false;
    showView("player");
    $("#title").textContent = current.title;
    $("#key").value = st.semitones || 0;
    $("#tempo").value = Math.round((st.tempo || 1) * 100);
    updateSepUI();
    renderTracks();
    renderChords();
    renderLyrics();
    renderLibrary();
    renderPractice();
    renderBackup();
    renderDemoWelcome();
    pianoSynth?.stopAll(); if (activeTab === "piano") renderPiano();
    if (st.semitones || (st.tempo && st.tempo !== 1)) await applyKeyTempo();
  } catch (e) {
    console.error(e);
    toast("Couldn't open this song. Your browser may not support this file format — try MP3 or WAV.");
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
  showView("songs");
}

function renameSong() {
  if (!current) return;
  const t = prompt("Rename song", current.title)?.trim();
  if (!t) return;
  current.title = t;
  $("#title").textContent = t;
  saveSong(current).then(renderLibrary);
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

const ICONS = { vocals: "mic", vocal: "mic", voice: "mic", drums: "drum", drum: "drum", bass: "guitar", guitar: "guitar", piano: "keys", keys: "keys", other: "wave", instrumental: "wave", music: "wave", "full mix": "headphones" };
const iconFor = (name) => ICONS[Object.keys(ICONS).find((k) => name.toLowerCase().includes(k))] || "wave";

function renderTracks() {
  const box = $("#tracks");
  box.innerHTML = "";
  engine.tracks.forEach((t, i) => {
    const row = document.createElement("div");
    row.className = "track";
    row.innerHTML = `
      <span class="tname"><span class="ticon" aria-hidden="true"></span><span class="tlabel"></span></span>
      <input type="range" min="0" max="1.5" step="0.01" aria-label="Volume">
      <button class="m" title="Mute this track" aria-pressed="false">M</button>
      <button class="s" title="Play only soloed tracks" aria-pressed="false">S</button>`;
    row.querySelector(".ticon").innerHTML = ic(iconFor(t.name));
    row.querySelector(".tlabel").textContent = t.name;
    const vol = row.querySelector("input");
    vol.value = t.vol;
    vol.setAttribute("aria-label", `${t.name} volume`);
    vol.oninput = () => { engine.setVolume(i, +vol.value); persistSettings(); };
    const m = row.querySelector(".m"), s = row.querySelector(".s");
    const sync = () => {
      m.classList.toggle("on", t.mute); m.setAttribute("aria-pressed", t.mute);
      s.classList.toggle("on", t.solo); s.setAttribute("aria-pressed", t.solo);
      const anySolo = engine.tracks.some((x) => x.solo);
      row.classList.toggle("silent", anySolo ? !t.solo : t.mute);
    };
    m.onclick = () => { engine.toggleMute(i); refreshRows(); persistSettings(); };
    s.onclick = () => { engine.toggleSolo(i); refreshRows(); persistSettings(); };
    row._sync = sync;
    box.appendChild(row);
  });
  refreshRows();
}
const refreshRows = () => document.querySelectorAll(".track").forEach((r) => r._sync());

// ---------- heavy AI jobs: one at a time, and be honest on small devices ----------

const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
  || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)); // iPadOS reports as Mac
let sepPhoneOverride = false;
const LOW_MEMORY = IS_MOBILE || (navigator.deviceMemory && navigator.deviceMemory <= 4);

function busyWithOtherJob(kind) {
  if (kind !== "stems" && sepJob) return `Splitting “${sepJob.title}” is still running. Start this when it finishes, to avoid running out of memory.`;
  if (kind !== "lyrics" && lyrJob) return `Writing lyrics for “${lyrJob.title}” is still running. Start this when it finishes, to avoid running out of memory.`;
  return null;
}

// Keep the screen (and so the device) awake while a long AI job runs, like a video player does.
// The browser drops the lock when the tab is hidden, so re-take it whenever we're visible and busy.
let wakeLock = null;
async function syncWakeLock() {
  // Also while a song is playing: a screen lock pauses the audio, which ruins karaoke.
  const busy = !!(sepJob || lyrJob || engine.playing);
  try {
    if (busy && !wakeLock && document.visibilityState === "visible" && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } else if (!busy && wakeLock) {
      await wakeLock.release(); wakeLock = null;
    }
  } catch { wakeLock = null; } // e.g. battery saver on; not critical
}
setInterval(syncWakeLock, 1000);
// A refresh or closing the tab mid-split is not a crash: clear the marker so the next Clean run keeps the GPU.
// (When the phone kills the page for memory, this never runs, so real crashes are still caught.)
addEventListener("pagehide", () => { try { localStorage.removeItem("skl-clean-running-v5"); } catch {} });
document.addEventListener("visibilitychange", syncWakeLock);
// Leaving the app (or a phone call) stops Web Audio on phones. Pause cleanly so Play works when you come back.
function pauseForBackground() {
  if (!engine.playing) return;
  engine.pause(); pianoSynth?.stopAll(); updateLabels(); syncWakeLock();
}
const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
document.addEventListener("visibilitychange", () => { if (document.hidden && IS_IOS) pauseForBackground(); });
engine.ctx.onstatechange = () => { if (engine.ctx.state !== "running") pauseForBackground(); };
engine.onResumed = () => { updateLabels(); syncWakeLock(); };

function okOnThisDevice(what, mb) {
  if (!LOW_MEMORY) return true;
  return confirm(`${what} needs ${mb ? `a ${mb} MB download and ` : ""}1–2 GB of free memory. ${IS_MOBILE ? "Phones" : "Devices with 4 GB of RAM or less"} often run out of memory and reload the page. A laptop or desktop with Chrome or Edge works best.\n\nTry anyway?`);
}

// ---------- stem separation ----------

async function updateSepUI() {
  const running = !!sepJob;
  const single = current && current.tracks.length === 1;
  $("#sepProgress").hidden = !running;
  $("#sepPanel").hidden = running || !single;
  $("#unsplit").hidden = true;
  $("#unsplitBtn").hidden = running || !current?.original;
  if (single && !running) {
    // Phones: the 180 MB 4-stem model doesn't fit in a phone browser's memory, so it's behind "Try it anyway".
    const phoneBlocked = IS_MOBILE && !sepPhoneOverride;
    $("#sepBtn").hidden = phoneBlocked;
    $("#sepCleanBtn").hidden = false; // phones get the half-size (fp16) model in short pieces
    $("#sepPhone").hidden = !phoneBlocked;
    const liteCached = await isLiteModelCached();
    const cleanCached = await isCleanModelCached(IS_MOBILE);
    const cached = await isModelCached();
    const gpu = await hasWebGPU();
    const size = (ready, mb) => (ready ? "ready" : `${mb} MB`);
    const opt = (el, name, tag, what, time, sz, best) => {
      el.className = best ? "opt best" : "opt";
      el.innerHTML = `<span class="opt-top"><b></b><span class="tag"></span></span><span class="what"></span><small></small>`;
      el.querySelector("b").textContent = name;
      el.querySelector(".tag").textContent = tag;
      el.querySelector(".what").textContent = what;
      el.querySelector("small").textContent = `${time} · ${sz}`;
      el.title = `${name}: ${what}`;
    };
    const slow = !gpu;
    opt($("#sepCleanBtn"), "Karaoke", "Best sound", "Takes out the singer's voice. Sing along to the music.",
      IS_MOBILE ? "~5–15 min" : slow ? "20+ min" : "few min", size(cleanCached, IS_MOBILE ? MDX.smallMb : MDX.mb), true);
    opt($("#sepBtn"), "Instruments", "For musicians", "Splits into voice, drums, bass and the rest. Mute your part and play along.",
      slow ? "20+ min" : "5–20 min", size(cached, MODEL_SIZE_MB), false);
    opt($("#sepLiteBtn"), "Quick try", "Fastest", "Takes out the voice in about a minute. Sound is rougher.", "~1 min", size(liteCached, SPLEETER.mb), false);
    $("#sepNote").textContent = slow && !IS_MOBILE ? "No GPU in this browser: Chrome or Edge is much faster." : "";
  }
}

function sepStatus(m) {
  const title = $("#sepTitle"), detail = $("#sepDetail"), bar = $("#sepBar");
  if (m.phase === "upload") {
    title.textContent = "Pro: uploading the song…";
    detail.textContent = `${(m.loaded / 1e6).toFixed(1)} of ${(m.total / 1e6).toFixed(1)} MB`;
    bar.style.width = `${Math.round((m.loaded / (m.total || 1)) * 20)}%`;
    return;
  }
  if (m.phase === "gpu") {
    title.textContent = "Pro: separating on the GPU…";
    const t = Math.round(m.elapsed || 0);
    detail.textContent = `${t ? `${t} s so far. ` : ""}Usually under a minute; the first song after a quiet spell takes ~30–60 s longer while the server wakes up.`;
    bar.style.width = `${22 + Math.min(56, Math.round((t / 90) * 56))}%`;
    return;
  }
  if (m.phase === "download") {
    title.textContent = "Pro: downloading your stems…";
    detail.textContent = m.total ? `${(m.loaded / 1e6).toFixed(0)} of ${(m.total / 1e6).toFixed(0)} MB` : `${(m.loaded / 1e6).toFixed(0)} MB`;
    bar.style.width = `${80 + Math.round((m.total ? m.loaded / m.total : 0.5) * 18)}%`;
    return;
  }
  const name = sepJob?.title ? `“${sepJob.title}”` : "song";
  if (m.phase === "decode") { title.textContent = `Preparing ${name}…`; detail.textContent = "Reading the audio"; bar.style.width = "2%"; }
  else if (m.phase === "init") { title.textContent = "Loading the AI engine…"; detail.textContent = ""; }
  else if (m.phase === "model") {
    const pct = m.total ? m.loaded / m.total : 0;
    title.textContent = m.cached ? "Loading the AI model…" : "Downloading the AI model (first time only)…";
    detail.textContent = m.cached ? "From this browser's cache" : `${(m.loaded / 1e6).toFixed(0)} of ${(m.total / 1e6).toFixed(0)} MB`;
    bar.style.width = `${Math.round(pct * 30)}%`;
  }
  else if (m.phase === "prepare") { title.textContent = "Starting the AI model…"; detail.textContent = "This can take a few seconds"; bar.style.width = "32%"; }
  else if (m.phase === "separate") {
    title.textContent = `Separating ${name}… ${Math.round(m.progress * 100)}%`;
    const eta = m.eta != null && m.currentSegment > 1 ? ` · about ${m.eta > 90 ? Math.round(m.eta / 60) + " min" : Math.max(5, Math.round(m.eta / 5) * 5) + " s"} left` : "";
    detail.textContent = `Part ${m.currentSegment} of ${m.totalSegments} · ${m.backend === "webgpu" ? `using your GPU${m.gpuName ? ` (${m.gpuName})` : ""}` : `using your CPU${m.gpuWhy ? ` (${m.gpuWhy})` : ""}`}${eta}`;
    bar.style.width = `${32 + Math.round(m.progress * 66)}%`;
  }
  else if (m.phase === "saving") { title.textContent = "Saving the parts…"; detail.textContent = "Saving to this browser — usually a few seconds"; bar.style.width = "99%"; }
}

// The AI features work the phone hard; keep them to songs of a sensible length.
const MAX_AI_MIN = 8;
function tooLongForAI(what) {
  const min = engine.duration / 60;
  if (min <= MAX_AI_MIN) return false;
  toast(`${what} works on songs up to ${MAX_AI_MIN} minutes. This one is ${Math.round(min)} minutes. Trim it first, or use a shorter version.`);
  return true;
}
async function startSeparation(mode = "full") {
  if (!current || sepJob) return;
  if (tooLongForAI("Splitting")) return;
  const busy = busyWithOtherJob("stems");
  if (busy) return toast(busy);
  if (mode === "clean" && !okOnThisDevice("Clean vocals + music", (await isCleanModelCached(IS_MOBILE)) ? 0 : (IS_MOBILE ? MDX.smallMb : MDX.mb))) return;
  if (mode === "full" && !okOnThisDevice("Splitting into instruments", (await isModelCached()) ? 0 : MODEL_SIZE_MB)) return;
  const song = current;
  // Phones step down if a Clean run gets killed (page reloaded mid-run = out of GPU memory), and remember it:
  // level 0 = GPU, 64-frame pieces (fastest) -> 1 = GPU, 32-frame pieces (1/8 memory) -> 2 = CPU.
  const CRASH_KEY = "skl-clean-running-v5", LEVEL_KEY = "skl-clean-level-v5";
  let cleanCpuOnly = false, cleanFrames = 256;
  if (mode === "clean") {
    let level = 0;
    try {
      level = +(localStorage.getItem(LEVEL_KEY) || 0);
      var crashedLast = !!localStorage.getItem(CRASH_KEY);
      // Phones remember (their GPU memory won't grow); computers only skip the GPU for the one run after a crash
      // (a driver hiccup shouldn't lock a laptop onto the CPU).
      if (crashedLast && IS_MOBILE) { level = Math.min(2, level + 1); localStorage.setItem(LEVEL_KEY, String(level)); }
      localStorage.setItem(CRASH_KEY, "1");
    } catch {}
    // iPhone/iPad Safari can't fit 64-frame pieces on the GPU (tested), so start them at 32.
    const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (IOS) level = Math.max(level, 1);
    if (IS_MOBILE) { cleanFrames = level === 0 ? 64 : 32; cleanCpuOnly = level >= 2; }
    else cleanCpuOnly = !!crashedLast;
  }
  const job = separate(song.tracks[0].blob, sepStatus, mode, { cpuOnly: cleanCpuOnly, small: IS_MOBILE, frames: cleanFrames });
  sepJob = { songId: song.id, title: song.title, job };
  const t0 = Date.now(), dev = IS_MOBILE ? "phone" : "computer";
  track("split_start", { mode, device: dev });
  askNotify();
  updateSepUI();
  try {
    const res = await job.promise;
    const stems = res.stems;
    const backend = res.backend;
    const seconds = res.seconds ?? res.meta?.total_seconds ?? 0;
    const fresh = await getSong(song.id);
    if (!fresh) return; // deleted meanwhile
    fresh.original = fresh.tracks[0];
    fresh.tracks = stems;
    delete fresh.analysis; // re-detect chords from the cleaner stems
    fresh.settings = { ...(fresh.settings || {}), mix: {} };
    fresh.unsaved = true;
    await saveSong(fresh);
    sepJob = null;
    notifyDone(`“${song.title}” is split and ready`, "Open StageKit to play it.");
    track("split_done", { mode, device: dev, backend: backend || "cpu", seconds: Math.round(seconds) });
    toast(`Done in ${Math.round(seconds)} s${backend === "webgpu" ? " (GPU)" : ""}. Mute or solo any part below.`);
    if (current?.id === song.id) await openSong(song.id); else renderLibrary();
  } catch (e) {
    const wasCancelled = e.message === "cancelled" || !sepJob;
    sepJob = null;
    track(wasCancelled ? "split_cancel" : "split_failed", { mode, device: dev, step: e.step || "other", after_s: Math.round((Date.now() - t0) / 1000) });
    if (!wasCancelled) {
      console.error(e);
      const why = {
        engine: "Couldn't load the AI engine (onnxruntime from cdn.jsdelivr.net). An ad blocker or network filter may be blocking it.",
        model: "Couldn't download the AI model. Check your connection and try again.",
        session: "Couldn't start the AI model in this browser. Try the latest Chrome or Edge.",
        separate: "Separation stopped partway. This device may not have enough memory; try a shorter song.",
      }[e.step];
      const msg = /quota|abort|storage/i.test(`${e.name} ${e.message}`)
        ? "The parts were made but your browser has no room to save them. Delete a song or two (or free up disk space) and try again."
        : e.step === "timeout"
        ? "The separation stopped responding. Try again (the second run starts faster), close other heavy tabs, or use “Vocals + music only”."
        : /memory|allocat|OOM/i.test(e.message)
        ? `Not enough memory to separate this song on this device. Try a shorter song${IS_MOBILE ? " or a laptop" : ", close other heavy tabs"}, or use “Vocals + music only”.`
        : why || "Separation failed in this browser. Try the latest Chrome or Edge.";
      toast(`${msg} (Details: ${e.message.slice(0, 160)})`);
    }
  } finally {
    if (mode === "clean") { try { localStorage.removeItem("skl-clean-running-v5"); } catch {} }
    updateSepUI();
  }
}

function cancelSeparation() {
  if (!sepJob) return;
  const j = sepJob;
  sepJob = null;
  j.job.cancel();
  updateSepUI();
  toast("Separation cancelled.");
}

async function restoreFullMix() {
  if (!current?.original || !confirm("Go back to the full mix? The separated parts will be removed.")) return;
  current.tracks = [current.original];
  delete current.analysis;
  delete current.original;
  current.settings = { ...(current.settings || {}), mix: {} };
  await saveSong(current);
  await openSong(current.id);
}

window.addEventListener("beforeunload", (e) => { if (sepJob || lyrJob || lyrSyncing) { e.preventDefault(); e.returnValue = ""; } });

// ---------- chords ----------

// Mix the tracks that carry harmony (skip vocals and drums when we have stems) to mono at 11025 Hz.
async function harmonySignal() {
  const tracks = engine.tracks.length > 1
    ? engine.tracks.filter((t) => !/vocal|voice|drum/i.test(t.name))
    : engine.tracks;
  const use = tracks.length ? tracks : engine.tracks;
  const dur = Math.max(...use.map((t) => t.original.duration));
  const off = new OfflineAudioContext(1, Math.ceil(dur * CHORD_SR), CHORD_SR);
  for (const t of use) {
    const src = off.createBufferSource();
    src.buffer = t.original;
    src.connect(off.destination);
    src.start(0);
  }
  const rendered = await off.startRendering();
  return { signal: rendered.getChannelData(0).slice(), source: engine.tracks.length > 1 ? "stems" : "mix" };
}

async function detectChords() {
  if (!current || chordJob === current.id) return;
  const song = current;
  chordJob = song.id;
  $("#chordStatus").textContent = "Listening for the chords…";
  try {
    const { signal, source } = await harmonySignal();
    const result = await new Promise((resolve, reject) => {
      const w = new Worker(new URL("./chords-worker.js", import.meta.url), { type: "module" });
      w.onmessage = (e) => {
        if (e.data.progress != null && current?.id === song.id) $("#chordStatus").textContent = `Listening for the chords… ${Math.round(e.data.progress * 100)}%`;
        if (e.data.done) { w.terminate(); resolve(e.data.result); }
        else if (e.data.error) { w.terminate(); reject(new Error(e.data.error)); }
      };
      w.onerror = (e) => { w.terminate(); reject(new Error(e.message)); };
      w.postMessage({ signal, voiceIn: source === "mix", modelUrl: new URL("../models/basic-pitch.onnx", import.meta.url).href }, [signal.buffer]);
    });
    const fresh = await getSong(song.id);
    if (!fresh) return;
    fresh.analysis = { ...result, source, version: CHORDS_VERSION };
    track("chords_done", { method: result.method, source, n: result.chords.length });
    await saveSong(fresh);
    if (current?.id === song.id) { current.analysis = fresh.analysis; renderChords(); }
  } catch (e) {
    console.error(e);
    $("#chordStatus").textContent = "Couldn't detect chords for this song.";
  } finally {
    chordJob = null;
  }
}

function renderChords() {
  $("#chordsToggle").checked = showChords;
  const panel = $("#chordPanel");
  panel.hidden = !showChords || !current;
  chordIdx = -1;
  if (panel.hidden) return;
  dropStaleChords(current);
  const a = current.analysis;
  document.querySelectorAll("[data-cstyle]").forEach((b) => b.setAttribute("aria-pressed", (b.dataset.cstyle === "simple") === simpleChords));
  const strip = $("#chordStrip");
  strip.innerHTML = "";
  if (!a) {
    $("#chordNow").textContent = "–"; $("#chordNext").textContent = "–"; $("#chordIn").textContent = ""; $("#songKey").textContent = "–";
    detectChords();
    return;
  }
  const shift = engine.semitones;
  const flats = keyUsesFlats(a.key, shift);
  $("#songKey").textContent = a.key ? keyName(a.key, shift) + (shift ? ` (orig. ${keyName(a.key)})` : "") : "–";
  a.chords.forEach((c, i) => {
    const b = document.createElement("button");
    b.textContent = chordName(c, shift, flats, simpleChords);
    if (c.root < 0) b.classList.add("nc");
    b.title = `Jump to ${fmt(c.start)}`;
    b.onclick = () => engine.seek(c.start / engine.tempo + 0.01);
    strip.appendChild(b);
  });
  $("#chordStatus").textContent = a.source === "mix" && engine.tracks.length === 1
    ? "More accurate after a split."
    : "";
  updateChordNow(true);
}

// Guitar or piano drawings for the current and next chord.
let shapeMode = "guitar";
try { shapeMode = localStorage.getItem("skl-shapes") || "guitar"; } catch {}
function drawShapes(now, next, shift, flats) {
  const box = $("#shapes");
  box.hidden = shapeMode === "off";
  box.classList.toggle("piano-mode", shapeMode === "piano");
  document.querySelectorAll(".seg [data-shape]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.shape === shapeMode));
  if (shapeMode === "off") return;
  const one = (c, el, cap) => {
    if (!c || c.root < 0) { $(el).innerHTML = ""; $(cap).textContent = ""; return; }
    const r = c.root + shift;
    $(el).innerHTML = shapeMode === "piano"
      ? pianoSVG(r, c.minor, chordNotes(r, c.minor).map((x) => noteName(x, flats)))
      : guitarSVG(r, c.minor);
    $(cap).textContent = chordName(c, shift, flats, simpleChords);
  };
  one(now, "#shapeNow", "#shapeNowName");
  one(next, "#shapeNext", "#shapeNextName");
}
document.querySelectorAll(".seg [data-shape]").forEach((b) => (b.onclick = () => {
  shapeMode = b.dataset.shape;
  try { localStorage.setItem("skl-shapes", shapeMode); } catch {}
  track("chord_shapes", { mode: shapeMode });
  updateChordNow(true);
}));

function updateChordNow(force = false) {
  const a = current?.analysis;
  if (!showChords || !a || $("#chordPanel").hidden) return;
  const t = engine.heard * engine.tempo; // chord times are in the original song's time
  const ch = a.chords;
  let i = chordIdx >= 0 && chordIdx < ch.length && ch[chordIdx].start <= t ? chordIdx : 0;
  while (i < ch.length - 1 && ch[i].end <= t) i++;
  while (i > 0 && ch[i].start > t) i--;
  const shift = engine.semitones, flats = keyUsesFlats(a.key, shift);
  let n = i + 1;
  while (n < ch.length && ch[n].root < 0) n++;
  if (i !== chordIdx || force) {
    chordIdx = i;
    $("#chordNow").textContent = chordName(ch[i], shift, flats, simpleChords);
    $("#chordNext").textContent = n < ch.length ? chordName(ch[n], shift, flats, simpleChords) : "–";
    drawShapes(ch[i], n < ch.length ? ch[n] : null, shift, flats);
    const strip = $("#chordStrip");
    strip.querySelector(".now")?.classList.remove("now");
    const btn = strip.children[i];
    if (btn) {
      btn.classList.add("now");
      strip.scrollLeft = btn.offsetLeft - strip.clientWidth / 2 + btn.clientWidth / 2 - strip.offsetLeft;
    }
  }
  const secs = n < ch.length ? (ch[n].start - t) / engine.tempo : null;
  $("#chordIn").textContent = secs != null && secs < 10 ? `· in ${secs.toFixed(1)} s` : "";
}

// ---------- lyrics ----------

const officialLyricsUrl = (title) => `https://www.musixmatch.com/search?query=${encodeURIComponent(title || "")}`;

// The words come out far better from the vocals stem than from the full mix.
async function vocalSignal() {
  const voc = engine.tracks.find((t) => /vocal|voice/i.test(t.name));
  const use = voc ? [voc] : engine.tracks;
  const dur = Math.max(...use.map((t) => t.original.duration));
  const off = new OfflineAudioContext(1, Math.ceil(dur * 16000), 16000);
  for (const t of use) {
    const src = off.createBufferSource();
    src.buffer = t.original;
    src.connect(off.destination);
    src.start(0);
  }
  const r = await off.startRendering();
  return { audio: r.getChannelData(0).slice(), source: voc ? "vocals" : "mix" };
}

let lyrModelReady = false;
function lyrStatus(m) {
  const title = $("#lyrTitle"), detail = $("#lyrDetail"), bar = $("#lyrBar");
  if (m.phase === "prepare") { title.textContent = "Preparing the vocals…"; detail.textContent = ""; bar.style.width = "2%"; }
  else if (m.phase === "init") { title.textContent = "Loading the speech model…"; detail.textContent = ""; bar.style.width = "4%"; }
  else if (m.phase === "model") {
    if (lyrModelReady) { title.textContent = "Loading the speech model…"; detail.textContent = "From this browser"; return; }
    title.textContent = "Downloading the speech model (first time only)…";
    detail.textContent = `${(m.loaded / 1e6).toFixed(0)} of ${(m.total / 1e6).toFixed(0)} MB`;
    bar.style.width = `${4 + Math.round((m.loaded / (m.total || 1)) * 26)}%`;
  }
  else if (m.phase === "transcribe") {
    title.textContent = `Writing out the lyrics… ${Math.round(m.progress * 100)}%`;
    const eta = m.part > 1 && m.eta > 3 ? ` · about ${m.eta > 90 ? Math.round(m.eta / 60) + " min" : Math.round(m.eta) + " s"} left` : "";
    detail.textContent = `Part ${m.part} of ${m.parts} · ${m.backend === "webgpu" ? "using your GPU" : "using your CPU"} · ${m.lines} lines so far${eta}`;
    bar.style.width = `${30 + Math.round(m.progress * 68)}%`;
  }
}

// Which device the transcriber will use, to show honest download sizes.
let whisperDevice = null;
async function getWhisperDevice() {
  if (whisperDevice) return whisperDevice;
  try {
    const a = navigator.gpu && (await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }));
    whisperDevice = a ? (a.features.has("shader-f16") ? "gpu16" : "gpu") : "cpu";
  } catch { whisperDevice = "cpu"; }
  return whisperDevice;
}

async function whisperCached(modelKey) {
  try {
    const keys = await (await caches.open(WHISPER_CACHE)).keys();
    return keys.some((k) => k.url.includes(WHISPER_MODELS[modelKey].id) && k.url.endsWith(".onnx"));
  } catch { return false; }
}

async function refreshModelOptions() {
  const dev = await getWhisperDevice();
  const sel = $("#lyrModel");
  for (const opt of sel.options) {
    const m = WHISPER_MODELS[opt.value];
    const ready = await whisperCached(opt.value);
    opt.textContent = `${m.label} (${ready ? "downloaded" : `~${m.mb[dev]} MB, once`})`;
  }
}

async function startLyrics() {
  if (tooLongForAI("Writing out lyrics")) return;
  const busy = busyWithOtherJob("lyrics");
  if (busy) return toast(busy);
  if (!okOnThisDevice("Writing out lyrics", (await whisperCached($("#lyrModel").value)) ? 0 : WHISPER_MODELS[$("#lyrModel").value].mb.cpu)) return;
  // Ask the browser not to evict big model files (granted silently by most browsers for engaged sites).
  try { await navigator.storage?.persist?.(); } catch {}
  if (!current || lyrJob) return;
  const song = current;
  const model = $("#lyrModel").value, language = $("#lyrLang").value;
  try { localStorage.setItem("skl-lyr-prefs", JSON.stringify({ model, language })); } catch {}
  lyrModelReady = await whisperCached(model);
  lyrJob = { songId: song.id, title: song.title, worker: null };
  track("lyrics_ai_start", { model, language });
  askNotify();
  renderLyrics();
  lyrStatus({ phase: "prepare" });
  let step = "prepare";
  try {
    const { audio, source } = await vocalSignal();
    if (!lyrJob) return;
    const worker = new Worker(new URL("./lyrics-worker.js", import.meta.url), { type: "module" });
    lyrJob.worker = worker;
    const result = await new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === "status") lyrStatus(m);
        else if (m.type === "done") resolve(m);
        else if (m.type === "error") { step = m.step; reject(new Error(m.message)); }
      };
      worker.onerror = (e) => reject(new Error(e.message || "Lyrics worker failed"));
      worker.postMessage({ type: "run", audio, model, language }, [audio.buffer]);
    });
    worker.terminate();
    const fresh = await getSong(song.id);
    if (!fresh) return;
    fresh.lyrics = { lines: result.lines, model, language, source, created: Date.now() };
    fresh.unsaved = true;
    track("lyrics_ai_done", { model, language, lines: result.lines.length });
    await saveSong(fresh);
    if (current?.id === song.id) { current.lyrics = fresh.lyrics; current.unsaved = true; renderBackup(); }
    notifyDone(`Lyrics for “${song.title}” are ready`, "");
    const msg = result.lines.length ? `Lyrics ready: ${result.lines.length} lines. Tap a line to jump there.` : "No clear singing found. Try “Split into parts” first, and check the song language.";
    toast(result.cached === false ? `${msg} Note: your browser didn't keep the speech model (low disk space?), so it will download again next time.` : msg);
    refreshModelOptions();
  } catch (e) {
    if (lyrJob) {
      console.error(e);
      track("lyrics_ai_failed", { model, language, step });
      const why = { engine: "Couldn't load the speech engine (cdn.jsdelivr.net). An ad blocker may be blocking it.",
                    model: "Couldn't download the speech model. Check your connection and try again.",
                    transcribe: "Transcription stopped partway. This device may be low on memory; try the Standard quality." }[step];
      toast(`${why || "Transcription failed in this browser. Try the latest Chrome or Edge."} (Details: ${e.message.slice(0, 140)})`);
    }
  } finally {
    lyrJob?.worker?.terminate();
    lyrJob = null;
    renderLyrics();
  }
}

function cancelLyrics() {
  if (!lyrJob) return;
  lyrJob.worker?.terminate();
  lyrJob = null;
  renderLyrics();
  toast("Transcription cancelled.");
}

function renderLyrics() {
  $("#lyricsToggle").checked = showLyrics;
  const panel = $("#lyricsPanel");
  panel.hidden = !showLyrics || !current;
  lyrIdx = -1;
  if (panel.hidden) return;
  const running = lyrJob && lyrJob.songId === current.id;
  const L = current.lyrics;
  $("#lyricsProgress").hidden = !running;
  $("#lyricsSetup").hidden = running || !!L || lyrPasting;
  $("#lyricsPaste").hidden = running || !!L || !lyrPasting;
  $("#lyricsView").hidden = running || !L;
  for (const a of ["#lyrFind", "#lyrFind2"]) $(a).href = officialLyricsUrl(current.title);

  if (!L && !running) {
    // Phones can't run the speech model reliably: lyrics are made on a computer and come over with the song.
    $("#lyrAiBox").hidden = IS_MOBILE;
    $("#lyrPhone").hidden = !IS_MOBILE;
    $("#lyrPhone").textContent = "AI lyrics need a computer. Songs saved to Google Drive there come with their lyrics.";
    const busyElsewhere = lyrJob && lyrJob.songId !== current.id;
    $("#lyrStart").disabled = !!busyElsewhere;
    const hasVocals = engine.tracks.some((t) => /vocal|voice/i.test(t.name));
    refreshModelOptions();
    $("#lyrNote").textContent = busyElsewhere ? `Busy with “${lyrJob.title}”. Try again when it finishes.`
      : hasVocals ? "Uses the separated voice." : "Better after a split.";
  }
  if (L) {
    const box = $("#lyricsLines");
    box.innerHTML = "";
    box.classList.remove("editing");
    box.classList.toggle("syncing", !!lyrSyncing);
    $("#lyrSyncBar").hidden = !lyrSyncing;
    setIconLabel($("#lyrEdit"), "pencil", "Edit");
    if (!L.lines.length) box.innerHTML = `<p class="empty">No clear singing was found. Try Redo with a specific language, or split the song first.</p>`;
    L.lines.forEach((ln, i) => {
      const d = document.createElement("div");
      const timed = ln.start != null;
      d.className = timed ? "line" : "line untimed";
      d.textContent = ln.text;
      if (timed) d.title = fmt(ln.start);
      d.onclick = () => {
        if (box.classList.contains("editing")) return;
        if (lyrSyncing) { lyrSyncing.i = i; markSyncNext(); return; } // re-sync from this line
        if (timed) engine.seek(ln.start / engine.tempo + 0.01);
      };
      d.onblur = () => {
        const t = d.textContent.trim();
        if (t !== ln.text) { ln.text = t; saveSong(current); }
      };
      box.appendChild(d);
    });
    const lang = $("#lyrLang").querySelector(`option[value="${L.language}"]`)?.textContent || L.language;
    const timedCount = L.lines.filter((x) => x.start != null).length;
    $("#lyrResetTimes").hidden = !timedCount || !!lyrSyncing;
    $("#lyrNudge").hidden = !timedCount || !!lyrSyncing;
    $("#lyrMeta").textContent = L.source === "pasted"
      ? (timedCount ? "Your lyrics" : "Not synced yet: tap Sync and play")
      : `AI · ${lang} · may have mistakes`;
    if (lyrSyncing) markSyncNext();
  }
  updateLyricNow(true);
}

function updateLyricNow(force = false) {
  const L = current?.lyrics;
  if (!showLyrics || !L?.lines.length || $("#lyricsView").hidden) return;
  const box = $("#lyricsLines");
  if (box.classList.contains("editing")) return;
  const t = engine.heard * engine.tempo;
  let i = -1;
  if (lyrSyncing) return;
  for (let k = 0; k < L.lines.length; k++) {
    const st = L.lines[k].start;
    if (st == null) continue;
    if (st <= t + 0.15) i = k; else break;
  }
  if (i === lyrIdx && !force) return;
  lyrIdx = i;
  box.querySelector(".now")?.classList.remove("now");
  const el = box.children[i];
  if (el) {
    el.classList.add("now");
    keepLineInView(box, el);
  }
}

// Keep the current line in the middle of the lyrics box, and the box's line on screen (above the player bar).
function keepLineInView(box, el) {
  const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const br = box.getBoundingClientRect(), er = el.getBoundingClientRect();
  box.scrollTo({ top: box.scrollTop + (er.top - br.top) - box.clientHeight / 2 + er.height / 2, behavior: smooth ? "smooth" : "auto" });
  requestAnimationFrame(() => {
    const r = el.getBoundingClientRect();
    const topLimit = ($(".topbar")?.getBoundingClientRect().bottom || 0) + 12;
    const bottomLimit = innerHeight - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--dock-h")) || 0) - 12;
    if (r.top < topLimit || r.bottom > bottomLimit) {
      const target = scrollY + r.top - (topLimit + (bottomLimit - topLimit) / 2 - r.height / 2);
      window.scrollTo({ top: Math.max(0, target), behavior: smooth ? "smooth" : "auto" });
    }
  });
}

function toggleEditLyrics() {
  const box = $("#lyricsLines");
  const editing = !box.classList.contains("editing");
  box.classList.toggle("editing", editing);
  box.querySelectorAll(".line").forEach((d) => (d.contentEditable = editing ? "plaintext-only" : "false"));
  setIconLabel($("#lyrEdit"), editing ? "check" : "pencil", editing ? "Done" : "Edit");
  if (!editing) { saveSong(current); updateLyricNow(true); }
}

// ---------- lyrics: paste, sync, download ----------

let lyrPasting = false, lyrSyncing = null; // lyrSyncing = { i: index of the next line to stamp }

function parseLyrics(text) {
  // Accepts plain text or .lrc ("[01:23.45] words", several tags per line allowed).
  const lines = [];
  let timed = false;
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const tags = [...raw.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const words = raw.replace(/\[[^\]]*\]/g, "").trim();
    if (tags.length) {
      timed = true;
      for (const m of tags) lines.push({ start: +m[1] * 60 + +m[2] + (m[3] ? +`0.${m[3]}` : 0), text: words });
    } else if (words && !/^\[[a-z]+:/i.test(raw.trim())) lines.push({ start: null, text: words });
  }
  if (timed) lines.sort((a, b) => (a.start ?? 1e9) - (b.start ?? 1e9));
  return lines.filter((l) => l.text);
}

async function savePastedLyrics() {
  const lines = parseLyrics($("#lyrText").value);
  if (!lines.length) return toast("Paste some lyrics first.");
  current.lyrics = { lines, source: "pasted", created: Date.now() };
  current.unsaved = true;
  track("lyrics_pasted", { lines: lines.length, timed: lines.some((l) => l.start != null) });
  lyrPasting = false;
  await saveSong(current);
  renderLyrics();
  renderBackup();
  if (!lines.some((l) => l.start != null)) toast("Tap Sync, play the song, and tap Next line as each line starts.");
}

function startSync() {
  if (!current?.lyrics?.lines.length) return;
  const box = $("#lyricsLines");
  if (box.classList.contains("editing")) toggleEditLyrics();
  const first = current.lyrics.lines.findIndex((l) => l.start == null);
  lyrSyncing = { i: first < 0 ? 0 : first };
  renderLyrics();
  if (!engine.playing) $("#play").click();
}
function markSyncNext() {
  const box = $("#lyricsLines");
  box.querySelector(".next")?.classList.remove("next");
  const el = box.children[lyrSyncing.i];
  if (el) { el.classList.add("next"); keepLineInView(box, el); }
}
function syncNext() {
  const L = current?.lyrics;
  if (!lyrSyncing || !L) return;
  const ln = L.lines[lyrSyncing.i];
  if (!ln) return stopSync();
  ln.start = Math.max(0, engine.heard * engine.tempo - 0.25); // a tap lands a little after the line starts
  const el = $("#lyricsLines").children[lyrSyncing.i];
  el?.classList.remove("untimed");
  lyrSyncing.i++;
  if (lyrSyncing.i >= L.lines.length) return stopSync();
  markSyncNext();
}
async function stopSync() {
  lyrSyncing = null;
  const L = current?.lyrics;
  track("lyrics_synced");
  if (L) {
    // Keep lines in time order; lines never tapped stay untimed.
    if (L.source !== "pasted") L.source = L.source || "pasted";
    current.unsaved = true;
    await saveSong(current);
  }
  renderLyrics();
  renderBackup();
}

function downloadLyrics() {
  track("lyrics_download");
  const L = current?.lyrics;
  if (!L?.lines.length) return;
  const timed = L.lines.some((l) => l.start != null);
  const stamp = (t) => `[${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(2).padStart(5, "0")}]`;
  const text = timed
    ? [`[ti:${current.title}]`, ...L.lines.map((l) => (l.start != null ? stamp(l.start) : "") + l.text)].join("\n")
    : L.lines.map((l) => l.text).join("\n");
  download(new Blob([text + "\n"], { type: "text/plain" }), `${safeName(current.title)}.${timed ? "lrc" : "txt"}`);
}

async function redoLyrics() {
  if (!current?.lyrics || !confirm("Remove these lyrics and start again?")) return;
  if (current.lyrics.language && current.lyrics.language !== "auto") $("#lyrLang").value = current.lyrics.language;
  $("#lyrModel").value = current.lyrics.model || "base";
  delete current.lyrics;
  await saveSong(current);
  renderLyrics();
}

// ---------- loop ----------

function setLoopPoint(which) {
  if (!current) return;
  const p = engine.position;
  loop[which] = p;
  if (loop.a !== null && loop.b !== null && loop.b <= loop.a) {
    if (which === "a") loop.b = null; else loop.a = null;
  }
  updateLabels();
}

function clearLoop() { loop = { a: null, b: null }; loopReps = 0; updateLabels(); }
const loopActive = () => loop.a !== null && loop.b !== null;

// ---------- transport ----------

function updateLabels() {
  const semis = +$("#key").value;
  $("#keyLabel").textContent = semis === 0 ? "0" : `${semis > 0 ? "+" : "−"}${Math.abs(semis)}`;
  $("#keyLabel").title = semis === 0 ? "Original key" : `${Math.abs(semis)} semitone${Math.abs(semis) > 1 ? "s" : ""} ${semis > 0 ? "up" : "down"}`;
  const k = current?.analysis?.key;
  $("#keyName").textContent = k ? keyName(k, semis).replace(" major", "").replace(" minor", "m") : "";
  if (k) $("#keyLabel").title = `${semis ? `${keyName(k)} → ` : ""}${keyName(k, semis)}`;
  const tempo = +$("#tempo").value;
  $("#tempoLabel").textContent = `${tempo}%`;
  document.querySelectorAll("#speedChips .chip").forEach((c) => c.classList.toggle("on", +c.dataset.v === tempo));
  $("#play").innerHTML = ic(engine.playing ? "pause" : "play"); $("#play").classList.toggle("playing", engine.playing); $("#dock").classList.toggle("is-playing", engine.playing); $("#play").setAttribute("aria-label", engine.playing ? "Pause" : "Play");
  $("#play").setAttribute("aria-label", engine.playing ? "Pause" : "Play");

  const d = engine.duration || 1;
  $("#loopLabel").textContent = loopActive() ? `${fmt(loop.a)}–${fmt(loop.b)}` : "";
  $("#setA").classList.toggle("on", loop.a !== null);
  $("#setB").classList.toggle("on", loop.b !== null);
  const band = $("#loopBand");
  band.hidden = !loopActive();
  if (loopActive()) {
    band.style.left = `${(loop.a / d) * 100}%`;
    band.style.width = `${((loop.b - loop.a) / d) * 100}%`;
  }
}

function tick() {
  const d = engine.duration || 0;
  let p = engine.position;
  if (engine.playing && loopActive() && p >= loop.b) { engine.seek(loop.a); p = loop.a; onLoopWrap(); }
  $("#pos").textContent = fmt(p);
  $("#dur").textContent = fmt(d);
  const frac = d ? p / d : 0;
  if (!$("#seek").matches(":active")) $("#seek").value = frac * 1000;
  $("#fill").style.width = `${frac * 100}%`;
  updateChordNow();
  updateLyricNow();
  drawEq();
  pianoTick();
  if (!engine.playing && $("#play").classList.contains("playing")) updateLabels();
  requestAnimationFrame(tick);
}

async function applyKeyTempo() {
  const semis = +$("#key").value;
  const tempo = +$("#tempo").value / 100;
  if (semis === engine.semitones && tempo === engine.tempo) return;
  const oldTempo = engine.tempo;
  setBusy("Adjusting key & speed… 0%");
  try {
    const applied = await engine.setKeyTempo(semis, tempo, (p) => setBusy(`Adjusting key & speed… ${Math.round(p * 100)}%`));
    if (applied) {
      // Keep the loop on the same musical section at the new speed.
      const k = oldTempo / tempo;
      if (loop.a !== null) loop.a *= k;
      if (loop.b !== null) loop.b *= k;
      persistSettings();
      setBusy(null);
      renderChords();
    }
  } catch (e) {
    console.error(e);
    setBusy(null);
    toast("Couldn't change key/speed in this browser. Try the latest Chrome, Edge or Firefox.");
  }
  updateLabels();
}

function scheduleKeyTempo() {
  updateLabels();
  clearTimeout(keyTimer);
  keyTimer = setTimeout(applyKeyTempo, 450);
}

// ---------- ui helpers ----------

function setBusy(msg) {
  $("#busy").hidden = !msg;
  if (msg) $("#busyText").textContent = msg;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.hidden = true), 5000);
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- wiring ----------

for (const id of ["#file", "#file2"]) $(id).onchange = (e) => { addFiles(e.target.files); e.target.value = ""; };
$("#dropzone").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#file2").click(); } });

let dragDepth = 0;
document.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; document.body.classList.add("dragging"); });
document.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => { e.preventDefault(); dragDepth = 0; document.body.classList.remove("dragging"); addFiles(e.dataTransfer.files); });

$("#play").onclick = () => { if (engine.playing || counting) { stopCountIn(); engine.pause(); } else playWithCountIn(); updateLabels(); syncWakeLock(); };
$("#back").onclick = () => engine.seek(engine.position - 5);
$("#fwd").onclick = () => engine.seek(engine.position + 5);
$("#seek").oninput = (e) => engine.seek((e.target.value / 1000) * engine.duration);
$("#key").oninput = scheduleKeyTempo;
$("#tempo").oninput = scheduleKeyTempo;
$("#keyDown").onclick = () => { $("#key").stepDown(); scheduleKeyTempo(); };
$("#keyUp").onclick = () => { $("#key").stepUp(); scheduleKeyTempo(); };
document.querySelectorAll("#speedChips .chip").forEach((c) => (c.onclick = () => { $("#tempo").value = c.dataset.v; scheduleKeyTempo(); }));
$("#reset").onclick = () => { $("#key").value = 0; $("#tempo").value = 100; scheduleKeyTempo(); };
$("#setA").onclick = () => setLoopPoint("a");
$("#setB").onclick = () => setLoopPoint("b");
$("#clearLoop").onclick = clearLoop;
$("#rename").onclick = renameSong;
$("#title").onclick = renameSong;
document.querySelectorAll("[data-cstyle]").forEach((b) => b.onclick = () => {
  simpleChords = b.dataset.cstyle === "simple";
  try { localStorage.setItem("skl-simple-chords", simpleChords ? "1" : "0"); } catch {}
  track("chord_style", { style: b.dataset.cstyle });
  renderChords();
  if (typeof sheet !== "undefined") sheet = null;
});
$("#chordsToggle").onchange = (e) => {
  showChords = e.target.checked;
  try { localStorage.setItem("skl-chords", showChords ? "1" : "0"); } catch {}
  renderChords();
};
$("#lyricsToggle").onchange = (e) => {
  showLyrics = e.target.checked;
  try { localStorage.setItem("skl-lyrics", showLyrics ? "1" : "0"); } catch {}
  renderLyrics();
};
for (const [k, m] of Object.entries(WHISPER_MODELS)) $("#lyrModel").add(new Option(m.label, k));
try {
  const prefs = JSON.parse(localStorage.getItem("skl-lyr-prefs") || "{}");
  if (prefs.model) $("#lyrModel").value = prefs.model;
  if (prefs.language && prefs.language !== "auto") $("#lyrLang").value = prefs.language;
} catch {}
$("#lyrStart").onclick = startLyrics;
$("#lyrModel").onchange = refreshModelOptions;
$("#lyrCancel").onclick = cancelLyrics;
$("#lyrEdit").onclick = toggleEditLyrics;
$("#lyrRedo").onclick = redoLyrics;
$("#lyrPasteBtn").onclick = () => { lyrPasting = true; $("#lyrText").value = ""; renderLyrics(); $("#lyrText").focus(); };
$("#lyrPasteCancel").onclick = () => { lyrPasting = false; renderLyrics(); };
$("#lyrPasteSave").onclick = savePastedLyrics;
$("#lyrSync").onclick = () => (lyrSyncing ? stopSync() : startSync());
$("#lyrSyncNext").onclick = syncNext;
$("#lyrSyncDone").onclick = stopSync;
$("#lyrDownload").onclick = downloadLyrics;
$("#sepBtn").onclick = () => startSeparation("full");
$("#sepLiteBtn").onclick = () => startSeparation("lite");
$("#sepCleanBtn").onclick = () => startSeparation("clean");
$("#sepTryAnyway").onclick = () => { sepPhoneOverride = true; updateSepUI(); };
$("#sepCancel").onclick = cancelSeparation;
$("#unsplitBtn").onclick = restoreFullMix;
$("#clearModels").onclick = clearModels;
$("#clearSongs").onclick = clearAllSongs;
$("#saveSong").onclick = saveCurrentSong;
$("#driveConnect").onclick = connectDrive;
$("#drivePick").onclick = pickFromDrive;
$("#driveDisconnect").onclick = disconnectDrive;
$("#driveSave").onclick = saveToDrive;
if (matchMedia("(pointer: coarse)").matches) document.querySelectorAll(".pick-verb").forEach((e) => (e.textContent = "or tap to choose"));
$("#helpBtn").onclick = () => $("#help").showModal();
initIntro({ onDemo: () => pickDemo(), onAdd: () => $("#file").click(), track });
$("#introBtn").onclick = () => openIntro("menu");
$("#helpIntro").onclick = () => { $("#help").close(); openIntro("help"); };
$("#aiBtn").onclick = () => { const d = $("#aiInfo"); d.showModal(); d.scrollTop = 0; d.querySelector("h2").focus?.(); };

// ---------- layout: views, tabs, menu, dock ----------

// In-app browsers (Instagram, Facebook, etc.) often block GPU, wake lock, storage and Google sign-in.
(() => {
  const ua = navigator.userAgent || "";
  const app = /Instagram/i.test(ua) ? "Instagram" : /FBAN|FBAV|FB_IAB|FBIOS/i.test(ua) ? "Facebook"
    : /Snapchat/i.test(ua) ? "Snapchat" : /LinkedInApp/i.test(ua) ? "LinkedIn" : /\bLine\//i.test(ua) ? "LINE"
    : /Twitter|TwitterAndroid/i.test(ua) ? "X" : "";
  try { if (!app || sessionStorage.getItem("skl-iab-dismissed")) return; } catch { if (!app) return; }
  const android = /Android/i.test(ua);
  $("#iabText").textContent = android
    ? `You're inside ${app}. StageKit works best in Chrome.`
    : `You're inside ${app}. For the best experience tap ⋯ (top right) → Open in browser.`;
  if (android) {
    const u = new URL(location.href);
    const intent = `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(u.href)};end`;
    $("#iabOpen").href = intent;
    $("#iabOpen").hidden = false;
  }
  $("#iabBanner").hidden = false;
  $("#iabClose").onclick = () => { $("#iabBanner").hidden = true; try { sessionStorage.setItem("skl-iab-dismissed", "1"); } catch {} };
})();

function showView(v) {
  document.body.classList.toggle("view-songs", v === "songs");
  document.body.classList.toggle("view-player", v === "player");
  document.body.classList.toggle("has-song", !!current);
  $("#dock").hidden = !current;
  syncDockHeight();
}
$("#toSongs").onclick = () => showView("songs");

// GitHub star count for the menu (cached for a day; the public API allows 60 calls/hour per visitor).
(async () => {
  try {
    const c = JSON.parse(localStorage.getItem("skl-stars") || "null");
    let n = c && Date.now() - c.t < 864e5 ? c.n : null;
    if (n == null) {
      const r = await fetch("https://api.github.com/repos/deepakp999/stagekit-lite");
      if (!r.ok) return;
      n = (await r.json()).stargazers_count;
      localStorage.setItem("skl-stars", JSON.stringify({ n, t: Date.now() }));
    }
    if (n > 0) $("#starCount").textContent = n;
  } catch {}
})();

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  $("#themeBtn").innerHTML = ic(t === "light" ? "moon" : "sun");
  $("#themeBtn").setAttribute("aria-label", t === "light" ? "Switch to dark mode" : "Switch to light mode");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "light" ? "#f5f6f8" : "#0f1115");
}
applyTheme(document.documentElement.dataset.theme || "dark");
$("#themeBtn").onclick = () => {
  const t = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  try { localStorage.setItem("skl-theme", t); } catch {}
  applyTheme(t);
};

let activeTab = "mix";
function setTab(t) {
  activeTab = t;
  if (t === "piano") setTimeout(renderPiano, 0);
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  document.querySelectorAll(".pane").forEach((p) => (p.hidden = p.dataset.pane !== t));
  for (const [id, want] of [["#chordsToggle", t === "chords"], ["#lyricsToggle", t === "lyrics"]]) {
    const box = $(id);
    if (box.checked !== want) { box.checked = want; box.dispatchEvent(new Event("change")); }
  }
  try { localStorage.setItem("skl-tab", t); } catch {}
}
document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
try { setTab(localStorage.getItem("skl-tab") || "mix"); } catch { setTab("mix"); }

const menu = $("#moreMenu");
$("#moreBtn").onclick = (e) => {
  e.stopPropagation();
  menu.hidden = !menu.hidden;
  $("#moreBtn").setAttribute("aria-expanded", String(!menu.hidden));
};
menu.addEventListener("click", () => { menu.hidden = true; });
document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest(".menuwrap")) menu.hidden = true; });

const stepTempo = (d) => { const t = $("#tempo"); t.value = Math.min(150, Math.max(50, +t.value + d)); scheduleKeyTempo(); };
$("#speedDown").onclick = () => stepTempo(-5);
$("#speedUp").onclick = () => stepTempo(5);

function syncDockHeight() {
  const h = $("#dock").hidden ? 0 : $("#dock").offsetHeight;
  document.documentElement.style.setProperty("--dock-h", `${h}px`);
}
new ResizeObserver(syncDockHeight).observe($("#dock"));
addEventListener("resize", syncDockHeight);
engine.onEnded = updateLabels;

$("#partsBtn").onclick = () => {
  if (!current) return;
  const list = $("#partsList"); list.innerHTML = "";
  const base = safeName(current.title.replace(/^Demo:\s*/, ""));
  const label = (n) => (/vocal|voice/i.test(n) ? "Voice only" : /^(music|instrumental|accompaniment)$/i.test(n) ? "Karaoke (no voice)" : n.charAt(0).toUpperCase() + n.slice(1));
  const items = current.tracks.map((t) => ({ name: label(t.name), file: `${base} - ${label(t.name)}.${extOf(t)}`, blob: t.blob }));
  if (current.original) items.push({ name: "Original song", file: `${base} - original.${extOf(current.original)}`, blob: current.original.blob });
  for (const it of items) {
    const b = document.createElement("button");
    b.className = "opt";
    b.innerHTML = `<span class="opt-top"><b></b><span class="tag"></span></span>`;
    b.querySelector("b").textContent = it.name;
    b.querySelector(".tag").textContent = `${(it.blob.size / 1048576).toFixed(1)} MB`;
    b.onclick = async () => {
      const how = await shareOrDownload(it.blob, it.file, it.blob.type);
      track("part_export", { part: it.name, how });
      if (how === "downloaded" && IS_MOBILE) toast("Saved to your Downloads.");
    };
    list.appendChild(b);
  }
  $("#partsHint").textContent = IS_MOBILE && navigator.canShare ? "Tap a part, then choose Save to Files, Google Drive or any app." : "Tap a part to download it.";
  $("#moreMenu").hidden = true;
  $("#partsDlg").showModal();
};
$("#export").onclick = async () => {
  track("export_mix", { to: savesToDrive() ? "drive" : "download" });
  try {
    // Sign in first, while we're still inside the tap (Google's popup needs it).
    if (savesToDrive() && !drive.driveConnected()) await drive.connect();
  } catch (e) { return toast(e.message); }
  setBusy("Preparing your version…");
  try {
    const blob = await engine.exportMix();
    const tag = [engine.semitones ? `${engine.semitones > 0 ? "+" : ""}${engine.semitones} key` : "", engine.tempo !== 1 ? `${Math.round(engine.tempo * 100)}% speed` : ""].filter(Boolean).join(", ");
    await deliver(blob, `${safeName(current.title)}${tag ? " (" + tag + ")" : ""}.wav`, "audio/wav");
  } catch (e) {
    console.error(e);
    toast(savesToDrive() ? e.message : "Download failed — the song may be too long for this device's memory.");
  } finally { setBusy(null); }
};
$("#driveDefault").onchange = (e) => {
  savesToDrive.pref = e.target.checked;
  try { localStorage.setItem("skl-drive-default", e.target.checked ? "1" : "0"); } catch {}
  renderDrive();
};

document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, select, dialog") || e.target.isContentEditable || $("#player").hidden || e.ctrlKey || e.metaKey || e.altKey) return;
  if (lyrSyncing && (e.key === "Enter" || e.key === "ArrowDown")) { e.preventDefault(); syncNext(); return; }
  const k = e.key.toLowerCase();
  if (e.code === "Space") { e.preventDefault(); $("#play").click(); }
  else if (e.key === "ArrowLeft") $("#back").click();
  else if (e.key === "ArrowRight") $("#fwd").click();
  else if (e.key === "ArrowUp") { e.preventDefault(); $("#keyUp").click(); }
  else if (e.key === "ArrowDown") { e.preventDefault(); $("#keyDown").click(); }
  else if (k === "a") setLoopPoint("a");
  else if (k === "b") setLoopPoint("b");
  else if (e.key === "Escape") clearLoop();
});

// On a computer, a first-time visitor lands on the demo song, already open, with a welcome strip.
// Once per browser. Phones keep the welcome card on the home screen.
(async () => {
  await renderLibrary();
  const KEY = "skl-demo-auto-v1";
  let done = false; try { done = !!localStorage.getItem(KEY); } catch {}
  if (done || matchMedia("(max-width: 760px)").matches || current) return;
  if ((await listSongs()).length) return;
  try { localStorage.setItem(KEY, "1"); } catch {}
  await loadDemo(DEMOS[0], { auto: true });
})();
updateLabels();
tick();
// ---------- live equalizer behind the play button: follows the actual sound ----------
var eqBars = [...document.querySelectorAll(".eq i")];
var eqLevels = new Float32Array(eqBars.length);
var eqCalm = matchMedia("(prefers-reduced-motion: reduce)");
var eqAn = null, eqData = null, eqBands = null, eqRange = [];
function setupEq() {
  try {
    eqAn = engine.ctx.createAnalyser();
    eqAn.fftSize = 1024; eqAn.smoothingTimeConstant = 0.25;
    engine.master.connect(eqAn);
    // Safari only processes nodes that lead to the speakers: route through a silent gain.
    const mute = engine.ctx.createGain(); mute.gain.value = 0; eqAn.connect(mute).connect(engine.ctx.destination);
    eqData = new Float32Array(eqAn.frequencyBinCount);
    // Bars mirror around the play button: bass in the middle, treble at the edges (log-spaced bands).
    const half = Math.ceil(eqBars.length / 2), lo = 2, hi = 300;
    const edges = Array.from({ length: half + 1 }, (_, k) => Math.round(lo * Math.pow(hi / lo, k / half)));
    eqRange = eqBars.map(() => ({ lo: -90, hi: -30 }));
    eqBands = eqBars.map((_, i) => {
      const d = Math.min(half - 1, Math.floor(Math.abs(i - (eqBars.length - 1) / 2)));
      return [edges[d], Math.max(edges[d] + 1, edges[d + 1])];
    });
  } catch { eqAn = null; }
}
var eqTd = null, eqLoud = { lo: -60, hi: -10 }, eqBassAvg = 0, eqPulse = 0, eqSpread = 0;
function drawEq() {
  if (!eqAn || $("#dock").hidden) return;
  const live = engine.playing;
  const half = (eqBars.length - 1) / 2;
  if (live) {
    eqAn.getFloatFrequencyData(eqData);
    eqTd ||= new Float32Array(eqAn.fftSize);
    eqAn.getFloatTimeDomainData(eqTd);
    let e = 0; for (let k = 0; k < eqTd.length; k++) e += eqTd[k] * eqTd[k];
    const db = 10 * Math.log10(e / eqTd.length + 1e-12);
    eqLoud.lo = db < eqLoud.lo ? db : eqLoud.lo + (db - eqLoud.lo) * 0.01;
    eqLoud.hi = db > eqLoud.hi ? db : eqLoud.hi - (eqLoud.hi - db) * 0.01;
    const loud = Math.min(1, Math.max(0, (db - eqLoud.lo) / Math.max(10, eqLoud.hi - eqLoud.lo)));
    // drum/bass hits: sudden rise in the low bins
    let bass = 0; for (let k = 1; k < 8; k++) bass += Math.pow(10, eqData[k] / 20);
    if (bass > eqBassAvg * 1.35 && bass > 1e-4) eqPulse = 1;
    eqBassAvg = eqBassAvg * 0.9 + bass * 0.1;
    eqPulse *= 0.86;
    const target = Math.min(1, 0.15 + loud * 0.65 + eqPulse * 0.35);
    eqSpread += (target - eqSpread) * (target > eqSpread ? 0.6 : 0.15);
  } else eqSpread *= 0.85;
  for (let i = 0; i < eqBars.length; i++) {
    let v = 0;
    if (live) {
      const [a, b] = eqBands[i];
      let db = -140;
      for (let k = a; k < b; k++) db = Math.max(db, eqData[k]);
      const st = eqRange[i];
      st.lo = db < st.lo ? db : st.lo + (db - st.lo) * 0.02;
      st.hi = db > st.hi ? db : st.hi - (st.hi - db) * 0.015;
      const band = Math.min(1, Math.max(0, (db - st.lo) / Math.max(12, st.hi - st.lo)));
      // bars light up outward from the play button as the music gets louder or a drum hits
      const d = Math.abs(i - half) / half;
      const mask = Math.min(1, Math.max(0, (eqSpread - d) / 0.18 + 0.2));
      v = mask * (0.35 + 0.65 * band) * (1 + eqPulse * 0.4 * (1 - d));
    }
    const prev = eqLevels[i];
    const next = v > prev ? prev + (v - prev) * 0.75 : prev + (v - prev) * 0.25;
    if (Math.abs(next - prev) < 0.002 && !live) continue;
    eqLevels[i] = next;
    const taper = 1 - 0.78 * Math.pow(Math.abs(i - half) / half, 0.8); // tallest beside the play button, shortest at the ends
    eqBars[i].style.transform = `scaleY(${((0.06 + Math.min(1, next) * 0.94) * taper).toFixed(3)})`;
    if (live) eqBars[i].style.setProperty("opacity", (0.06 + Math.min(1, next) * 0.24).toFixed(2), "important");
    else eqBars[i].style.removeProperty("opacity");
  }
}
setupEq();

// ---------- Piano tab: melody (treble clef) + chords (bass clef), falling notes, piano playback ----------
var pianoView = null, pianoSynth = null, pianoJob = null, pianoLastT = -1;
var pianoOpts = { play: "melody", view: "roll" };
try { Object.assign(pianoOpts, JSON.parse(localStorage.getItem("skl-piano2") || "{}")); } catch {}
const savePianoOpts = () => { try { localStorage.setItem("skl-piano2", JSON.stringify(pianoOpts)); } catch {} };

function renderPiano() {
  if (!current) return;
  pianoView ||= new PianoView($("#staffCanvas"), $("#rollCanvas"));
  pianoSynth ||= new PianoSynth(engine.ctx, engine.master);
  const vi = vocalIndex();
  if (current.melody && (current.melody.version || 1) < 4) current.melody = null; // older, less accurate finder
  const mel = current.melody?.notes;
  const ready = !!mel?.length;
  $("#pianoView").hidden = !ready;
  $("#pianoSetup").hidden = ready;
  if (!ready) {
    const busy = pianoJob === current.id;
    $("#pianoFind").hidden = vi < 0 || busy;
    $("#pianoProg").hidden = !busy;
    $("#pianoMsg").textContent = vi < 0
      ? "Split the song first (Karaoke is best). The melody is read from the singer's voice."
      : busy ? "Listening to the singer and writing down the notes…" : "See the tune as notes and hear it played on piano, with the music.";
    return;
  }
  dropStaleChords(current);
  if (!current.analysis && current.tracks.length) detectChords();
  document.querySelectorAll("#pPlay [data-play]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.play === pianoOpts.play));
  document.querySelectorAll("#pView [data-view]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.view === pianoOpts.view));
  $("#rollWrap").hidden = pianoOpts.view !== "roll";
  $("#sheetWrap").hidden = pianoOpts.view !== "sheet";
  $("#pPdf").hidden = pianoOpts.view !== "sheet";
  if (pianoOpts.view === "sheet") showSheet();
  $("#pSinger").setAttribute("aria-pressed", vi >= 0 && !engine.tracks[vi].mute);
  pianoDataFor();
  // find the beat once, so the left hand can strike chords again at each bar
  if (!current.melody.beat && current.analysis && !renderPiano.beatJob) {
    const song = current; renderPiano.beatJob = true;
    songBeat(song).then(() => { if (current?.id === song.id) pianoDataFor(); }).catch(() => {}).finally(() => (renderPiano.beatJob = false));
  }
  pianoView.draw(engine.heard * engine.tempo, engine.semitones);
}
function pianoDataFor() {
  const a = current?.analysis;
  pianoView.setData(melodyNotes(current), a ? chordNotesForStaff(a.chords, current?.melody?.beat) : [], a ? keyUsesFlats(a.key, engine.semitones) : false);
}

// Pitch models that vote on the melody. Phones skip RMVPE (186 MB, heavy) and use the two lighter ones.
function pitchModels() {
  const hf = (repo, file) => (/^(localhost|127\.)/.test(location.hostname) ? `https://huggingface.co/${repo}/resolve/main/${file}` : `/hf/${repo}/resolve/main/${file}`);
  const list = [];
  if (!IS_MOBILE) list.push({ kind: "rmvpe", label: "RMVPE", url: hf("Scicom-intl/rmvpe-onnx", "rmvpe.onnx"), threshold: 0.35 });
  list.push({ kind: "fcpe", label: "FCPE", url: hf("Scicom-intl/fcpe-onnx", "fcpe.onnx"), threshold: 0.33 });
  list.push({ kind: "crepe", label: "CREPE", url: hf("Scicom-intl/crepe-onnx", "crepe-tiny.onnx"), threshold: 0.58 });
  return list;
}
async function findMelody() {
  const vi = vocalIndex();
  if (!current || vi < 0 || pianoJob) return;
  if (tooLongForAI("Finding the melody")) return;
  if (!current.analysis) { try { await detectChords(); } catch {} }
  const song = current;
  pianoJob = song.id; renderPiano();
  // Phones slow a backgrounded or dimmed page right down; keep the screen on while we work.
  let wake = null; try { wake = await navigator.wakeLock?.request("screen"); } catch {}
  const bar = $("#pianoProg > div");
  try {
    let beat = null;
    try { beat = await beatOf(song); } catch {}
    const t = engine.tracks[vi].original;
    const off = new OfflineAudioContext(1, Math.ceil(t.duration * 16000), 16000);
    const src = off.createBufferSource(); src.buffer = t; src.connect(off.destination); src.start(0);
    const signal = (await off.startRendering()).getChannelData(0).slice();
    const notes = await new Promise((resolve, reject) => {
      const w = new Worker(new URL("./melody-worker.js", import.meta.url), { type: "module" });
      w.onmessage = (e) => {
        if (e.data.progress != null) { bar.style.width = `${Math.round(e.data.progress * 100)}%`; if (e.data.status) $("#pianoMsg").textContent = e.data.status; }
        else if (e.data.error) { w.terminate(); reject(new Error(e.data.error)); }
        else { w.terminate(); resolve(e.data.notes); }
      };
      w.onerror = (e) => { w.terminate(); reject(new Error(e.message || "Melody finder failed")); };
      w.postMessage({ signal, key: song.analysis?.key || null, chords: song.analysis?.chords || null, beat, models: pitchModels() }, [signal.buffer]);
    });
    const fresh = (await getSong(song.id)) || song;
    fresh.melody = { notes, version: 4, beat, created: Date.now() };
    fresh.unsaved = true;
    await saveSong(fresh);
    if (current?.id === song.id) { current.melody = fresh.melody; current.unsaved = true; renderBackup(); }
    track("melody_done", { notes: notes.length });
    if (!notes.length) toast("Couldn't hear a clear melody in the singer's part.");
  } catch (e) { toast(e?.message || "Couldn't find the melody."); }
  finally { try { wake?.release(); } catch {} pianoJob = null; bar.style.width = "0"; if (current?.id === song.id) renderPiano(); }
}
$("#pianoFind").onclick = findMelody;
$("#pianoRedo").onclick = async () => { if (!current) return; current.melody = null; sheet = null; await saveSong(current); findMelody(); };
document.querySelectorAll("#pPlay [data-play]").forEach((b) => (b.onclick = () => { pianoOpts.play = b.dataset.play; savePianoOpts(); pianoSynth?.stopAll(); renderPiano(); track("piano_play", { what: pianoOpts.play }); }));
document.querySelectorAll("#pView [data-view]").forEach((b) => (b.onclick = () => { pianoOpts.view = b.dataset.view; savePianoOpts(); renderPiano(); track("piano_view", { view: pianoOpts.view }); }));

// ---- sheet music (engraved) ----
var sheet = null; // { songId, shift, width, score, systems, line }
async function beatOf(song) {
  if (song.melody?.beat) return song.melody.beat;
  if (!song.analysis) { try { await detectChords(); } catch {} }
  const ab = song.analysis?.beat;
  if (ab?.period && ab.firstDownbeat != null) { // same beat and bar lines as the chords
    const fd = ab.firstDownbeat - Math.floor(ab.firstDownbeat / (ab.period * 4)) * ab.period * 4;
    const beat = { bpm: 60 / ab.period, beat: ab.period, firstDownbeat: fd };
    if (song.melody) { song.melody.beat = beat; saveSong(song); }
    return beat;
  }
  const music = engine.tracks.filter((t) => !/vocal|voice/i.test(t.name));
  const use = music.length ? music : engine.tracks;
  const dur = Math.max(...use.map((t) => t.original.duration)), SR = 11025;
  const off = new OfflineAudioContext(1, Math.ceil(dur * SR), SR);
  for (const t of use) { const src = off.createBufferSource(); src.buffer = t.original; src.connect(off.destination); src.start(0); }
  const sig = (await off.startRendering()).getChannelData(0);
  const beat = estimateBeat(sig, SR, song.analysis?.chords || []);
  if (beat && song.melody) { song.melody.beat = beat; saveSong(song); }
  return beat;
}
const songBeat = beatOf;
function scoreFor(song, shift) {
  const a = song.analysis;
  return buildScore(melodyNotes(song), a ? chordNotesForStaff(a.chords, song.melody.beat) : [], song.melody.beat, shift, a?.key);
}
async function showSheet(force = false) {
  const song = current, box = $("#sheet");
  if (!song?.melody?.notes?.length) return;
  const width = Math.max(320, box.clientWidth - 4), shift = engine.semitones;
  if (!force && sheet && sheet.songId === song.id && sheet.shift === shift && Math.abs(sheet.width - width) < 30 && song.analysis && sheet.hasChords) return;
  $("#sheetMeta").textContent = "Writing the sheet music…";
  try {
    await loadVexFlow();
    if (!song.analysis) await detectChords();
    const beat = await songBeat(song);
    if (!beat) { $("#sheetMeta").textContent = "This song is too short to write as sheet music."; return; }
    if (current?.id !== song.id) return;
    const score = scoreFor(song, shift);
    const barsPerLine = width < 520 ? 2 : width < 900 ? 3 : 4;
    const systems = renderScore(box, score, { width, barsPerLine });
    sheet = { songId: song.id, shift, width, score, systems, line: -1, hasChords: !!song.analysis };
    $("#sheetMeta").textContent = `About ${score.bpm} beats per minute · 4/4 · key of ${score.key.name}${score.key.name.length ? "" : ""}${score.octaveUp ? " · melody raised an octave for piano" : ""}`;
  } catch (e) { $("#sheetMeta").textContent = e?.message || "Couldn't write the sheet music."; }
}
function markSheetBar(t) {
  if (!sheet || $("#sheetWrap").hidden) return;
  const i = Math.floor((t - sheet.score.t0) / sheet.score.barSeconds);
  let mark = $("#sheet .barmark");
  const sys = sheet.systems.find((s) => s.bars.some((b) => b.index === i));
  if (!sys) { mark?.remove(); return; }
  const b = sys.bars.find((q) => q.index === i);
  if (!mark || mark.parentNode !== sys.el) { mark?.remove(); mark = document.createElement("div"); mark.className = "barmark"; sys.el.appendChild(mark); }
  const frac = Math.min(1, Math.max(0, ((t - sheet.score.t0) / sheet.score.barSeconds) - i));
  mark.style.left = `${b.x}px`; mark.style.width = `${b.w}px`;
  mark.style.setProperty("--p", frac.toFixed(3));
  const li = sheet.systems.indexOf(sys);
  if (li !== sheet.line && engine.playing) {
    sheet.line = li;
    keepLineInView($("#sheet"), sys.el);
  }
}
$("#pPdf").onclick = async () => {
  const song = current; if (!song?.melody?.notes?.length) return;
  setBusy("Making the PDF…");
  try {
    await loadVexFlow();
    if (!song.melody.beat) await songBeat(song);
    const tmp = document.createElement("div");
    tmp.style.cssText = "position:fixed;left:-10000px;top:0;width:1000px;background:#fff";
    document.body.appendChild(tmp);
    const score = scoreFor(song, engine.semitones);
    const systems = renderScore(tmp, score, { width: 1000, barsPerLine: 4 });
    const blob = await scoreToPdf(systems, song.title.replace(/^Demo:\s*/, ""), `Melody (right hand) and chords (left hand) · about ${score.bpm} BPM · key of ${score.key.name}${engine.semitones ? ` (shifted ${engine.semitones > 0 ? "+" : ""}${engine.semitones})` : ""} · found automatically, may need corrections`);
    tmp.remove();
    download(blob, `${safeName(song.title)} - notes.pdf`);
    track("piano_pdf");
  } catch (e) { toast(e?.message || "Couldn't make the PDF."); } finally { setBusy(null); }
};
addEventListener("resize", () => { if (pianoOpts.view === "sheet" && activeTab === "piano") { clearTimeout(sheet?._rt); if (sheet) sheet._rt = setTimeout(() => showSheet(), 300); } });
$("#pSinger").onclick = () => {
  const vi = vocalIndex(); if (vi < 0) return;
  engine.toggleMute(vi); renderTracks(); persistSettings(); renderPiano();
};

// Called every frame from the player loop.
function pianoTick() {
  if (!pianoView || !current?.melody?.notes?.length) return;
  const t = engine.heard * engine.tempo;
  if (activeTab === "piano" && !$("#pianoView").hidden) {
    if (current.analysis && !pianoView.chords.length) pianoDataFor();
    pianoView.draw(t, engine.semitones);
  }
  // play along on piano
  if (!engine.playing || Math.abs(t - pianoLastT) > 0.6) pianoSynth.stopAll();
  pianoLastT = engine.playing ? t : -1;
  if (activeTab === "piano" && pianoOpts.view === "sheet") { if (sheet && sheet.shift !== engine.semitones) showSheet(); markSheetBar(t); }
  const playM = pianoOpts.play === "melody" || pianoOpts.play === "both", playC = pianoOpts.play === "chords" || pianoOpts.play === "both";
  if (!engine.playing || (!playM && !playC)) return;
  const ahead = 0.35 * engine.tempo, now = engine.ctx.currentTime, tp = engine.position * engine.tempo; // sound is scheduled on the audio clock
  const at = (s) => engine.startedAt + (s / engine.tempo - engine.offset);
  const sched = (key, midi, s, e, vel) => {
    if (pianoSynth.done.has(key) || s < tp - 0.03 || s > tp + ahead) return;
    pianoSynth.done.add(key);
    pianoSynth.note(midi + engine.semitones, Math.max(now, at(s)), (e - s) / engine.tempo, vel);
  };
  pianoSynth.load(new URL("../piano/", import.meta.url).href);
  const mel = melodyNotes(current), up = melodyLift(mel);
  if (playM) mel.forEach((n, i) => sched(`m${i}`, n.midi + up, n.start, n.end, 0.9));
  if (playC && current.analysis) splitAtBars(current.analysis.chords, current.melody.beat).forEach((c, i) => {
    if (c.root < 0) return;
    const r = chordRoot(c.root);
    chordIntervals(c, simpleChords).forEach((x, j) => sched(`c${i}_${j}`, r + x, c.start, c.end, 0.42));
    if (c.bass && !simpleChords) sched(`c${i}_b`, chordRoot(c.root + c.bass) - 12, c.start, c.end, 0.42);
  });
}

// ---------- practice mode, backups, lyric timing ----------

let practice = false, countIn = false, speedUp = false, counting = null, loopReps = 0;
try { practice = localStorage.getItem("skl-practice") === "1"; countIn = localStorage.getItem("skl-countin") === "1"; speedUp = localStorage.getItem("skl-speedup") === "1"; } catch {}
const vocalIndex = () => engine.tracks.findIndex((t) => /vocal|voice/i.test(t.name));

function renderPractice() {
  document.body.classList.toggle("practice", practice);
  $("#practiceBtn").setAttribute("aria-pressed", practice);
  $("#countInBtn").setAttribute("aria-pressed", countIn);
  $("#speedUpBtn").setAttribute("aria-pressed", speedUp);
  const vi = vocalIndex();
  $("#guideBox").hidden = vi < 0 || engine.tracks.length < 2;
  if (vi >= 0) {
    const t = engine.tracks[vi];
    const v = t.mute ? 0 : Math.min(0.4, t.vol);
    $("#guide").value = v; $("#guideVal").textContent = `${Math.round(v * 100)}%`;
  }
  syncDockHeight();
}
function setPractice(on) {
  practice = on;
  try { localStorage.setItem("skl-practice", on ? "1" : "0"); } catch {}
  if (!on) { clearLoop(); stopCountIn(); }
  renderPractice();
  track("practice_mode", { on });
}
$("#practiceBtn").onclick = () => setPractice(!practice);
const DEMOS = [
  { file: "subah-ki-dhoop", title: "Subah Ki Dhoop", lang: "Hindi", note: "With synced lyrics" },
  { file: "kalvilakku", title: "Kalvilakku (കൽവിളക്ക്)", lang: "Malayalam", note: "Original song made with Mozart AI, with synced lyrics" },
  { file: "honey-just-dont", title: "Honey Just Don't", lang: "English", note: "By Ciera Hoover, remix by Stefan Kartenburg (CC BY 3.0)" },
];
function pickDemo() {
  const dlg = $("#demoPick"), list = dlg.querySelector(".demo-list");
  list.innerHTML = "";
  for (const d of DEMOS) {
    const b = document.createElement("button");
    b.className = "opt";
    b.innerHTML = `<span class="opt-top"><b></b><span class="tag"></span></span><small></small>`;
    b.querySelector("b").textContent = d.title; b.querySelector(".tag").textContent = d.lang; b.querySelector("small").textContent = d.note;
    b.onclick = () => { dlg.close(); loadDemo(d); };
    list.appendChild(b);
  }
  dlg.showModal();
}
async function loadDemo(d = DEMOS[0], { auto = false } = {}) {
  setBusy("Loading the demo song…");
  try {
    const res = await fetch(`demo/${d.file}.stagekit.zip`);
    if (!res.ok) throw new Error("Couldn't load the demo song. Check your connection.");
    const song = await importSongFile(new File([await res.blob()], "demo.stagekit.zip"));
    await renderLibrary();
    await openSong(song.id);
    setTab("mix");
    track("demo_open", { song: d.file, auto: auto ? 1 : 0 });
    if (auto) { demoWelcomeFor = song.id; renderDemoWelcome(); }
    else toast("Demo loaded. Press play, then tap M on Vocals to take the singer out and sing along yourself.");
  } catch (e) { toast(e?.message || "Couldn't open the demo song in this browser."); } finally { setBusy(null); }
}
$("#demoBtn").onclick = pickDemo;
// Welcome strip above the auto-opened demo (computers, first visit). Shown only on that song.
let demoWelcomeFor = null;
function renderDemoWelcome() { $("#demoWelcome").hidden = !demoWelcomeFor || current?.id !== demoWelcomeFor; }
$("#dwClose").onclick = () => { demoWelcomeFor = null; renderDemoWelcome(); track("demo_welcome_close"); };
$("#dwVideo").onclick = () => openIntro("demo");
$("#countInBtn").onclick = () => { countIn = !countIn; try { localStorage.setItem("skl-countin", countIn ? "1" : "0"); } catch {} renderPractice(); };
$("#speedUpBtn").onclick = () => {
  speedUp = !speedUp; loopReps = 0;
  try { localStorage.setItem("skl-speedup", speedUp ? "1" : "0"); } catch {}
  renderPractice();
  if (speedUp) toast(loopActive() ? "Speed goes up 5% every 2 times the loop plays, until 100%." : "Set a loop with A and B first. Speed then goes up 5% every 2 times it plays.");
};
$("#guide").oninput = () => {
  const vi = vocalIndex(); if (vi < 0) return;
  const v = +$("#guide").value, t = engine.tracks[vi];
  if (v > 0 && t.mute) engine.toggleMute(vi);
  if (v === 0 && !t.mute) engine.toggleMute(vi);
  if (v > 0) engine.setVolume(vi, v);
  $("#guideVal").textContent = `${Math.round(v * 100)}%`;
  renderTracks(); persistSettings();
};

// 3-2-1 count-in with soft clicks (practice mode only); starts at the loop start when a loop is set.
function click(hi) {
  try {
    const c = engine.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.value = hi ? 1320 : 880;
    g.gain.setValueAtTime(0.25, c.currentTime); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.12);
    o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + 0.13);
  } catch {}
}
function stopCountIn() { if (counting) { clearTimeout(counting); counting = null; } $("#countIn").hidden = true; }
function playWithCountIn() {
  if (practice && loopActive() && (engine.position < loop.a || engine.position >= loop.b)) engine.seek(loop.a);
  if (!(practice && countIn)) return engine.play();
  try { engine.ctx.resume(); } catch {}
  let n = 3;
  const step = () => {
    if (n === 0) { $("#countIn").hidden = true; counting = null; engine.play(); updateLabels(); syncWakeLock(); return; }
    $("#countIn").hidden = false; $("#countIn").textContent = n; click(n === 1); n--;
    counting = setTimeout(step, 700);
  };
  step();
}
function onLoopWrap() {
  if (!practice || !speedUp) return;
  const v = +$("#tempo").value;
  if (v >= 100) return;
  if (++loopReps % 2) return;
  $("#tempo").value = Math.min(100, v + 5);
  scheduleKeyTempo();
  toast(`Nice. Speed up to ${$("#tempo").value}%`);
}

// Gentle "keep a copy" reminder after work that took time (a split, lyrics, syncing).
const backupHidden = new Set();
function renderBackup() {
  const show = !!current?.unsaved && !backupHidden.has(current.id) && !sepJob;
  $("#backupNote").hidden = !show;
  if (!show) return;
  const parts = current.tracks.length > 1, lyr = !!current.lyrics?.lines?.length;
  const what = parts && lyr ? "The separated parts and lyrics" : parts ? "The separated parts" : "The lyrics";
  $("#backupText").textContent = `${what} are only saved in this browser. Clearing browser data loses them.`;
  $("#backupSave").textContent = drive.driveAvailable() ? "Save to Drive" : "Download a copy";
}
$("#backupSave").onclick = () => (drive.driveAvailable() ? saveToDrive() : saveCurrentSong());
$("#backupLater").onclick = () => { if (current) backupHidden.add(current.id); renderBackup(); };

// Lyric timing helpers
$("#lyrResetTimes").onclick = async () => {
  const L = current?.lyrics; if (!L) return;
  if (!confirm("Clear all the line timings? The words stay, and you can sync again.")) return;
  L.lines.forEach((l) => (l.start = null));
  await saveSong(current); renderLyrics();
  toast("Timings cleared. Tap Sync to time the lines again.");
};
$("#lyrSyncUndo").onclick = () => {
  const L = current?.lyrics; if (!lyrSyncing || !L || lyrSyncing.i === 0) return;
  lyrSyncing.i--;
  L.lines[lyrSyncing.i].start = null;
  $("#lyricsLines").children[lyrSyncing.i]?.classList.add("untimed");
  engine.seek(Math.max(0, engine.position - 3));
  markSyncNext();
};
let nudgeTimer = null;
function nudgeLyrics(d) {
  const L = current?.lyrics; if (!L) return;
  L.lines.forEach((l) => { if (l.start != null) l.start = Math.max(0, l.start + d); });
  clearTimeout(nudgeTimer); nudgeTimer = setTimeout(() => saveSong(current), 500);
  updateLyricNow(true);
  toast(d < 0 ? "Lines now appear a little earlier." : "Lines now appear a little later.");
}
$("#lyrEarlier").onclick = () => nudgeLyrics(-0.25);
$("#lyrLater").onclick = () => nudgeLyrics(0.25);

// Tell the user when a long job finishes, even if they switched apps.
function askNotify() { try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission(); } catch {} }
function notifyDone(title, body) {
  click(true); setTimeout(() => click(true), 160);
  try { if (document.hidden && "Notification" in window && Notification.permission === "granted") new Notification(title, { body, icon: "icon-192.png", tag: "stagekit" }); } catch {}
}

renderPractice();
hydrateIcons();
initAnalytics();
initAds();

// Bluetooth delay: picture (falling notes, sheet, chords, lyrics) waits this much longer for the sound.
{
  let ms = 0; try { ms = +localStorage.getItem("skl-sync-ms") || 0; } catch {}
  const set = (v) => {
    ms = Math.max(0, Math.min(500, v)); engine.extraLatency = ms / 1000;
    $("#syncVal").textContent = `${ms} ms`;
    try { localStorage.setItem("skl-sync-ms", String(ms)); } catch {}
  };
  $("#syncMinus").onclick = () => { set(ms - 25); track("sync_delay", { ms }); };
  $("#syncPlus").onclick = () => { set(ms + 25); track("sync_delay", { ms }); };
  set(ms);
}
