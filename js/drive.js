// Google Drive sync for saved songs (.stagekit.zip), straight from the browser — no StageKit server.
// Scope drive.file: StageKit can only see files it created, never the rest of the user's Drive.
// Files go into a "StageKit" folder; the same Google account on another device sees the same songs.
import { GOOGLE_CLIENT_ID } from "./config.js";

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER = "StageKit";
const MIME_ZIP = "application/zip";

let tokenClient = null, token = null, tokenExpiry = 0, folderId = null;

export const driveAvailable = () => !!GOOGLE_CLIENT_ID;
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
export async function uploadSong(blob, name, title, fileId, onProgress) {
  const parent = await ensureFolder();
  const meta = fileId
    ? { name, appProperties: { stagekitTitle: title.slice(0, 100) } }
    : { name, parents: [parent], mimeType: MIME_ZIP, appProperties: { stagekitTitle: title.slice(0, 100) } };
  const start = await api(`${UPLOAD}/files${fileId ? `/${fileId}` : ""}?uploadType=resumable&fields=id`, {
    method: fileId ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": MIME_ZIP, "X-Upload-Content-Length": String(blob.size) },
    body: JSON.stringify(meta),
  });
  const session = start.headers.get("Location");
  if (!session) throw new Error("Google Drive didn't accept the upload.");
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", session);
    xhr.setRequestHeader("Content-Type", MIME_ZIP);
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
