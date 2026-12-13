// Google Drive sync for saved songs (.stagekit.zip), straight from the browser — no StageKit server.
// Scope drive.file: StageKit can only see files it created, never the rest of the user's Drive.
// Files go into a "StageKit" folder; the same Google account on another device sees the same songs.
import { GOOGLE_CLIENT_ID, GOOGLE_API_KEY, GOOGLE_APP_ID } from "./config.js";

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER = "StageKit";
const MIME_ZIP = "application/zip";

let tokenClient = null, token = null, tokenExpiry = 0, folderId = null;

export const driveAvailable = () => !!GOOGLE_CLIENT_ID;
export const pickerAvailable = () => !!(GOOGLE_CLIENT_ID && GOOGLE_API_KEY);
export const driveConnected = () => !!token && Date.now() < tokenExpiry;

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Couldn't load Google sign-in. An ad or tracker blocker may be blocking it."));
    document.head.appendChild(s);
  });
}

/** Ask for (or refresh) an access token. Must be called from a tap/click (it may open a Google popup). */
export async function connect() {
  if (!GOOGLE_CLIENT_ID) throw new Error("Google Drive isn't configured on this site yet.");
  if (driveConnected()) return;
  await loadGis();
  await new Promise((resolve, reject) => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: SCOPE,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error === "access_denied" ? "Google Drive access was not allowed." : r.error));
        token = r.access_token;
        tokenExpiry = Date.now() + (r.expires_in - 60) * 1000;
        try { localStorage.setItem("skl-drive", "1"); } catch {}
        resolve();
      },
      error_callback: (e) => reject(new Error(e?.type === "popup_closed" ? "Google sign-in was closed." : "Google sign-in failed.")),
    });
    tokenClient.requestAccessToken({ prompt: "" }); // asks for consent only the first time
  });
}

export function disconnect() {
  if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
  token = null; tokenExpiry = 0; folderId = null;
  try { localStorage.removeItem("skl-drive"); } catch {}
}

export const wasConnected = () => { try { return localStorage.getItem("skl-drive") === "1"; } catch { return false; } };

async function api(path, opts = {}) {
  if (!driveConnected()) await connect();
  const res = await fetch(path.startsWith("http") ? path : `${API}${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) },
  });
  if (res.status === 401) { token = null; throw new Error("Google sign-in expired. Tap Connect again."); }
  if (!res.ok) {
    let msg = `Google Drive error (${res.status})`;
    try { msg = (await res.json()).error?.message || msg; } catch {}
    throw new Error(msg);
  }
  return res;
}

async function ensureFolder() {
  if (folderId) return folderId;
  const q = encodeURIComponent(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const found = await (await api(`/files?q=${q}&fields=files(id)&spaces=drive`)).json();
  if (found.files?.length) return (folderId = found.files[0].id);
  const made = await (await api(`/files?fields=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: FOLDER, mimeType: "application/vnd.google-apps.folder" }),
  })).json();
  return (folderId = made.id);
}

/** Songs saved by StageKit in Drive, newest first. */
export async function listSongs() {
  const id = await ensureFolder();
  const q = encodeURIComponent(`'${id}' in parents and trashed=false`);
  const r = await (await api(`/files?q=${q}&orderBy=modifiedTime desc&pageSize=200&fields=files(id,name,size,modifiedTime,appProperties)`)).json();
  return (r.files || []).filter((f) => f.name.endsWith(".stagekit.zip"));
}

/** Upload (or replace, when fileId is given) a song file. Resumable upload with progress. */
export function uploadSong(blob, name, title, fileId, onProgress) {
  return uploadFile(blob, name, MIME_ZIP, { fileId, appProperties: { stagekitTitle: title.slice(0, 100) } }, onProgress);
}

/** Upload any file into the StageKit folder (or replace fileId). Returns the Drive file id. */
export async function uploadFile(blob, name, mime, { fileId = null, appProperties } = {}, onProgress) {
  const parent = await ensureFolder();
  const meta = fileId
    ? { name, ...(appProperties ? { appProperties } : {}) }
    : { name, parents: [parent], mimeType: mime, ...(appProperties ? { appProperties } : {}) };
  const start = await api(`${UPLOAD}/files${fileId ? `/${fileId}` : ""}?uploadType=resumable&fields=id`, {
    method: fileId ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": mime, "X-Upload-Content-Length": String(blob.size) },
    body: JSON.stringify(meta),
  });
  const session = start.headers.get("Location");
  if (!session) throw new Error("Google Drive didn't accept the upload.");
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", session);
    xhr.setRequestHeader("Content-Type", mime);
    xhr.upload.onprogress = (e) => onProgress?.(e.loaded / (e.total || blob.size));
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve(JSON.parse(xhr.responseText).id) : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection."));
    xhr.send(blob);
  });
}

/** Download a song file from Drive as a Blob, with progress. */
export async function downloadSong(file, onProgress) {
  const res = await api(`/files/${file.id}?alt=media`);
  const total = +file.size || +res.headers.get("Content-Length") || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(total ? loaded / total : 0);
  }
  return new File(chunks, file.name, { type: MIME_ZIP });
}

export async function deleteSong(fileId) {
  await api(`/files/${fileId}`, { method: "DELETE" });
}

// ---------- Google Picker: choose your own audio files / saved songs anywhere in Drive ----------
// Picking a file grants StageKit (drive.file) access to just that file.

function loadPickerApi() {
  if (window.google?.picker) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => window.gapi.load("picker", { callback: resolve, onerror: () => reject(new Error("Couldn't load the Google Drive picker.")) });
    if (window.gapi) return done();
    const s = document.createElement("script");
    s.src = "https://apis.google.com/js/api.js";
    s.async = true;
    s.onload = done;
    s.onerror = () => reject(new Error("Couldn't load the Google Drive picker. An ad or tracker blocker may be blocking it."));
    document.head.appendChild(s);
  });
}

const AUDIO_MIMES = "audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/wave,audio/flac,audio/x-flac,audio/mp4,audio/x-m4a,audio/aac,audio/ogg,audio/opus,audio/webm,application/zip,application/x-zip-compressed";

/** Open Google's file picker. Resolves to [{ id, name, mimeType, sizeBytes }] (empty if cancelled). */
export async function pickFiles() {
  if (!pickerAvailable()) throw new Error("Choosing files from Google Drive isn't set up on this site yet.");
  if (!driveConnected()) await connect();
  await loadPickerApi();
  const P = google.picker;
  return new Promise((resolve) => {
    const files = new P.DocsView(P.ViewId.DOCS).setMimeTypes(AUDIO_MIMES).setIncludeFolders(true).setSelectFolderEnabled(false);
    const recent = new P.DocsView(P.ViewId.RECENTLY_PICKED).setMimeTypes(AUDIO_MIMES);
    const builder = new P.PickerBuilder()
      .setTitle("Choose songs (audio files or saved .stagekit.zip)")
      .addView(files)
      .addView(recent)
      .enableFeature(P.Feature.MULTISELECT_ENABLED)
      .enableFeature(P.Feature.SUPPORT_DRIVES)
      .setOAuthToken(token)
      .setDeveloperKey(GOOGLE_API_KEY)
      .setAppId(GOOGLE_APP_ID)
      .setOrigin(location.origin)
      .setCallback((data) => {
        if (data.action === P.Action.PICKED) {
          done((data.docs || []).map((d) => ({ id: d.id, name: d.name, mimeType: d.mimeType, sizeBytes: d.sizeBytes })));
        } else if (data.action === P.Action.CANCEL) done([]);
      });
    const picker = builder.build();
    // Google's picker sometimes shows "Can't access your Google Account" (Safari blocking its cookies)
    // with no way out. Our own Close button always sits on top of it.
    const close = document.createElement("button");
    close.className = "picker-close"; close.type = "button"; close.textContent = "✕ Close";
    close.onclick = () => done([]);
    let finished = false;
    function done(list) {
      if (finished) return; finished = true;
      try { picker.setVisible(false); picker.dispose(); } catch {}
      close.remove();
      resolve(list);
    }
    picker.setVisible(true);
    document.body.appendChild(close);
  });
}

/** Download any picked Drive file as a File (keeps its name and type). */
export async function downloadFile(f, onProgress) {
  const res = await api(`/files/${f.id}?alt=media&supportsAllDrives=true`);
  const total = +f.sizeBytes || +res.headers.get("Content-Length") || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(total ? loaded / total : 0);
  }
  return new File(chunks, f.name, { type: f.mimeType || "" });
}
