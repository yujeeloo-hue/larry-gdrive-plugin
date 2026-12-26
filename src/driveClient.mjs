// Zero-dependency Google Drive REST API v3 client using built-in fetch.
// Supports My Drive, Shared Drives, search, breadcrumbs, text preview,
// streaming downloads/exports to disk, chunked Resumable Uploads,
// file mutations, sharing permissions, comments, and revisions.

import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, mkdir, open, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const API_BASE = "https://www.googleapis.com/drive/v3";
const UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";

const FILE_FIELDS =
  "id,name,mimeType,size,modifiedTime,createdTime,parents,starred,trashed,shared," +
  "webViewLink,iconLink,thumbnailLink,driveId,description,owners(displayName,emailAddress,photoLink)," +
  "capabilities(canEdit,canComment,canShare,canDownload,canTrash,canDelete,canRename,canMoveItemWithinDrive,canAddChildren)";

const LIST_FIELDS = `nextPageToken,files(${FILE_FIELDS})`;

export const MIME_FOLDER = "application/vnd.google-apps.folder";
export const MIME_DOC = "application/vnd.google-apps.document";
export const MIME_SHEET = "application/vnd.google-apps.spreadsheet";
export const MIME_SLIDE = "application/vnd.google-apps.presentation";
export const MIME_DRAWING = "application/vnd.google-apps.drawing";
export const MIME_SHORTCUT = "application/vnd.google-apps.shortcut";

export const WORKSPACE_CREATE_MIMES = {
  doc: MIME_DOC,
  sheet: MIME_SHEET,
  slide: MIME_SLIDE,
};

export const EXPORT_FORMATS = {
  [MIME_DOC]: [
    { ext: "pdf", mime: "application/pdf", label: "PDF (.pdf)" },
    { ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "Word (.docx)" },
    { ext: "md", mime: "text/markdown", label: "Markdown (.md)" },
    { ext: "html", mime: "text/html", label: "HTML (.html)" },
    { ext: "txt", mime: "text/plain", label: "Plain Text (.txt)" },
  ],
  [MIME_SHEET]: [
    { ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", label: "Excel (.xlsx)" },
    { ext: "csv", mime: "text/csv", label: "CSV (.csv)" },
    { ext: "tsv", mime: "text/tab-separated-values", label: "TSV (.tsv)" },
    { ext: "pdf", mime: "application/pdf", label: "PDF (.pdf)" },
  ],
  [MIME_SLIDE]: [
    { ext: "pdf", mime: "application/pdf", label: "PDF (.pdf)" },
    { ext: "pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", label: "PowerPoint (.pptx)" },
    { ext: "txt", mime: "text/plain", label: "Plain Text (.txt)" },
  ],
  [MIME_DRAWING]: [
    { ext: "pdf", mime: "application/pdf", label: "PDF (.pdf)" },
    { ext: "png", mime: "image/png", label: "PNG (.png)" },
    { ext: "svg", mime: "image/svg+xml", label: "SVG (.svg)" },
  ],
};

export class DriveError extends Error {
  constructor(message, status = 0, code = "") {
    super(message);
    this.name = "DriveError";
    this.status = status;
    this.code = code;
  }
}

export function inferKind(mimeType, name = "") {
  const mt = String(mimeType || "").toLowerCase();
  if (mt === MIME_FOLDER) return "folder";
  if (mt === MIME_DOC) return "doc";
  if (mt === MIME_SHEET) return "sheet";
  if (mt === MIME_SLIDE) return "slide";
  if (mt === "application/pdf") return "pdf";
  if (mt.startsWith("image/")) return "image";
  if (mt.startsWith("video/")) return "video";
  if (mt.includes("zip") || mt.includes("tar") || mt.includes("gzip") || mt.includes("compressed")) return "zip";
  if (mt.includes("markdown") || mt === "text/plain" || mt === "application/json" || /\.(md|txt|json|ya?ml|ts|js|mjs|py)$/i.test(name)) return "md";
  if (mt.includes("spreadsheet") || mt.includes("excel") || mt === "text/csv") return "sheet";
  if (mt.includes("wordprocessingml") || mt === "application/msword") return "doc";
  if (mt.includes("presentationml") || mt === "application/vnd.ms-powerpoint") return "slide";
  return "other";
}

export function normalizeFile(raw) {
  if (!raw || typeof raw !== "object") return null;
  const mimeType = String(raw.mimeType || "");
  const name = String(raw.name || "");
  const isFolder = mimeType === MIME_FOLDER;
  const isWorkspace = mimeType.startsWith("application/vnd.google-apps.") && !isFolder && mimeType !== MIME_SHORTCUT;
  const firstOwner = Array.isArray(raw.owners) && raw.owners[0] ? raw.owners[0] : null;
  return {
    id: String(raw.id || ""),
    name,
    mimeType,
    kind: inferKind(mimeType, name),
    isFolder,
    isWorkspace,
    exportFormats: EXPORT_FORMATS[mimeType] || [],
    size: raw.size != null && raw.size !== "" ? Number(raw.size) : null,
    modifiedTime: raw.modifiedTime || "",
    createdTime: raw.createdTime || "",
    parents: Array.isArray(raw.parents) ? raw.parents.slice() : [],
    starred: Boolean(raw.starred),
    trashed: Boolean(raw.trashed),
    shared: Boolean(raw.shared),
    driveId: raw.driveId || "",
    description: raw.description || "",
    webViewLink: raw.webViewLink || (raw.id ? (isFolder ? `https://drive.google.com/drive/folders/${raw.id}` : `https://drive.google.com/file/d/${raw.id}/view`) : ""),
    ownerName: firstOwner?.displayName || firstOwner?.emailAddress || "",
    ownerEmail: firstOwner?.emailAddress || "",
    ownerPhoto: firstOwner?.photoLink || "",
    capabilities: raw.capabilities && typeof raw.capabilities === "object" ? raw.capabilities : {},
  };
}

function escapeQ(str) {
  return String(str || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export function sanitizeFileName(rawName, fallback = "download") {
  const cleaned = String(rawName || "")
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 180);
  return cleaned || fallback;
}

export function guessMimeType(filename) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  const map = {
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".json": "application/json",
    ".csv": "text/csv",
    ".tsv": "text/tab-separated-values",
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".ts": "text/typescript",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".mp3": "audio/mpeg",
    ".zip": "application/zip",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".ipynb": "application/vnd.google.colaboratory",
  };
  return map[ext] || "application/octet-stream";
}

async function resolveUniquePath(destDir, baseName) {
  await mkdir(destDir, { recursive: true });
  const ext = path.extname(baseName);
  const stem = ext ? baseName.slice(0, -ext.length) : baseName;
  let candidate = path.join(destDir, baseName);
  for (let i = 1; i <= 999; i++) {
    try {
      await access(candidate);
      candidate = path.join(destDir, `${stem} (${i})${ext}`);
    } catch {
      return candidate;
    }
  }
  return path.join(destDir, `${stem}-${Date.now()}${ext}`);
}

export class GoogleDriveClient {
  constructor({ auth, fetchImpl = globalThis.fetch, logger = null }) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
    this.logger = logger;
    this.uploads = new Map(); // uploadId -> { sessionUri, name, mimeType, totalSize, parentId, createdAt }
  }

  async _fetchAuth(url, init = {}, retryAuth = true) {
    const token = await this.auth.getValidAccessToken();
    const headers = new Headers(init.headers || {});
    headers.set("authorization", `Bearer ${token}`);
    const res = await this.fetchImpl(url, { ...init, headers });
    if (res.status === 401 && retryAuth) {
      const refreshed = await this.auth.getValidAccessToken({ forceRefresh: true }).catch(() => null);
      if (refreshed) {
        headers.set("authorization", `Bearer ${refreshed}`);
        return this.fetchImpl(url, { ...init, headers });
      }
    }
    return res;
  }

  async _json(url, init = {}) {
    const res = await this._fetchAuth(url, init);
    if (res.status === 204) return null;
    const text = await res.text();
    let json = null;
    if (text) {
      try { json = JSON.parse(text); } catch { json = null; }
    }
    if (!res.ok) {
      const errMsg = json?.error?.message || text.slice(0, 240) || `Google Drive API error (HTTP ${res.status})`;
      const code = json?.error?.errors?.[0]?.reason || String(res.status);
      throw new DriveError(errMsg, res.status, code);
    }
    return json;
  }

  async getAbout() {
    const url = `${API_BASE}/about?fields=user(displayName,emailAddress,photoLink),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)`;
    const json = await this._json(url);
    const q = json?.storageQuota || {};
    return {
      user: {
        name: json?.user?.displayName || "",
        email: json?.user?.emailAddress || "",
        photoLink: json?.user?.photoLink || "",
      },
      quota: {
        limit: q.limit != null ? Number(q.limit) : null,
        usage: q.usage != null ? Number(q.usage) : 0,
        usageInDrive: q.usageInDrive != null ? Number(q.usageInDrive) : 0,
        usageInDriveTrash: q.usageInDriveTrash != null ? Number(q.usageInDriveTrash) : 0,
      },
    };
  }

  async listSharedDrives({ pageSize = 50 } = {}) {
    const params = new URLSearchParams({
      pageSize: String(Math.min(100, Math.max(1, pageSize))),
      fields: "nextPageToken,drives(id,name,createdTime,capabilities)",
    });
    const json = await this._json(`${API_BASE}/drives?${params}`);
    return (json?.drives || []).map((d) => ({
      id: d.id,
      name: d.name,
      mimeType: MIME_FOLDER,
      kind: "folder",
      isFolder: true,
      isWorkspace: false,
      isSharedDrive: true,
      exportFormats: [],
      size: null,
      modifiedTime: d.createdTime || "",
      createdTime: d.createdTime || "",
      parents: [],
      starred: false,
      trashed: false,
      shared: true,
      driveId: d.id,
      webViewLink: `https://drive.google.com/drive/folders/${d.id}`,
      ownerName: d.name,
      ownerEmail: "",
      ownerPhoto: "",
      capabilities: d.capabilities || {},
    }));
  }

  async listFiles({
    view = "mydrive", // mydrive | shared_drives | shared | recent | starred | trash | search
    folderId = "root",
    driveId = "",
    query = "",
    mimeKind = "all",
    orderBy = "modifiedTime desc",
    pageSize = 60,
    pageToken = "",
  } = {}) {
    if (view === "shared_drives" && (!folderId || folderId === "sd_root")) {
      const drives = await this.listSharedDrives({ pageSize });
      const qLower = String(query || "").trim().toLowerCase();
      const filtered = qLower ? drives.filter((d) => d.name.toLowerCase().includes(qLower)) : drives;
      return { files: filtered, nextPageToken: "" };
    }

    const clauses = [];
    if (view === "trash") {
      clauses.push("trashed = true");
    } else {
      clauses.push("trashed = false");
    }

    const qTrim = String(query || "").trim();
    if (qTrim) {
      clauses.push(`(name contains '${escapeQ(qTrim)}' or fullText contains '${escapeQ(qTrim)}')`);
    } else if (view === "mydrive") {
      clauses.push(`'${escapeQ(folderId || "root")}' in parents`);
    } else if (view === "shared_drives") {
      clauses.push(`'${escapeQ(folderId)}' in parents`);
    } else if (view === "shared") {
      clauses.push("sharedWithMe = true");
    } else if (view === "starred") {
      clauses.push("starred = true");
    } else if (view === "recent") {
      clauses.push(`mimeType != '${MIME_FOLDER}'`);
    }

    const kindClause = mimeClauseForKind(mimeKind);
    if (kindClause) clauses.push(kindClause);

    const safeOrder = sanitizeOrderBy(orderBy, view === "mydrive" || view === "shared_drives");
    const params = new URLSearchParams({
      q: clauses.join(" and "),
      fields: LIST_FIELDS,
      pageSize: String(Math.min(100, Math.max(1, Number(pageSize) || 60))),
      orderBy: safeOrder,
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (driveId) {
      params.set("corpora", "drive");
      params.set("driveId", driveId);
    }
    if (pageToken) params.set("pageToken", pageToken);

    const json = await this._json(`${API_BASE}/files?${params}`);
    const files = (json?.files || []).map(normalizeFile).filter(Boolean);
    return { files, nextPageToken: json?.nextPageToken || "" };
  }

  async searchFiles({
    nameContains = "",
    contentContains = "",
    mimeKind = "all",
    parentId = "",
    modifiedAfter = "",
    includeTrashed = false,
    pageSize = 50,
  } = {}) {
    const clauses = [];
    if (!includeTrashed) clauses.push("trashed = false");
    if (nameContains) clauses.push(`name contains '${escapeQ(nameContains)}'`);
    if (contentContains) clauses.push(`fullText contains '${escapeQ(contentContains)}'`);
    if (parentId) clauses.push(`'${escapeQ(parentId)}' in parents`);
    if (modifiedAfter) clauses.push(`modifiedTime > '${escapeQ(modifiedAfter)}'`);
    const kindClause = mimeClauseForKind(mimeKind);
    if (kindClause) clauses.push(kindClause);
    if (clauses.length === 0) clauses.push("trashed = false");

    const params = new URLSearchParams({
      q: clauses.join(" and "),
      fields: LIST_FIELDS,
      pageSize: String(Math.min(100, Math.max(1, Number(pageSize) || 50))),
      orderBy: "modifiedTime desc",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    const json = await this._json(`${API_BASE}/files?${params}`);
    return {
      files: (json?.files || []).map(normalizeFile).filter(Boolean),
      nextPageToken: json?.nextPageToken || "",
    };
  }

  async getFile(fileId) {
    const params = new URLSearchParams({
      fields: FILE_FIELDS,
      supportsAllDrives: "true",
    });
    const json = await this._json(`${API_BASE}/files/${encodeURIComponent(fileId)}?${params}`);
    return normalizeFile(json);
  }

  async getBreadcrumbs(folderId, { view = "mydrive", driveId = "" } = {}) {
    if (!folderId || folderId === "root" || folderId === "sd_root") return [];
    const trail = [];
    const seen = new Set();
    let cur = folderId;
    for (let depth = 0; depth < 16 && cur && !seen.has(cur); depth++) {
      seen.add(cur);
      if (driveId && cur === driveId) {
        try {
          const d = await this._json(`${API_BASE}/drives/${encodeURIComponent(driveId)}?fields=id,name`);
          trail.unshift({ id: d.id, name: d.name, driveId: d.id });
        } catch {
          trail.unshift({ id: driveId, name: driveId, driveId });
        }
        break;
      }
      try {
        const meta = await this._json(
          `${API_BASE}/files/${encodeURIComponent(cur)}?fields=id,name,parents,driveId&supportsAllDrives=true`,
        );
        if (!meta?.id) break;
        const parent = Array.isArray(meta.parents) ? meta.parents[0] : "";
        // Root folder of My Drive typically has no parent and name "My Drive"
        if (!parent && !meta.driveId && view === "mydrive") break;
        trail.unshift({ id: meta.id, name: meta.name, driveId: meta.driveId || driveId || "" });
        cur = parent;
      } catch {
        break;
      }
    }
    return trail;
  }

  async readTextContent(fileId, maxBytes = 65536) {
    const meta = await this.getFile(fileId);
    if (meta.isFolder) {
      throw new DriveError("Cannot read text content of a folder.", 400);
    }
    let res;
    let exportMime = meta.mimeType;
    if (meta.mimeType === MIME_DOC) {
      exportMime = "text/markdown";
      res = await this._fetchAuth(
        `${API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`,
      );
      if (!res.ok) {
        exportMime = "text/plain";
        res = await this._fetchAuth(
          `${API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`,
        );
      }
    } else if (meta.mimeType === MIME_SHEET) {
      exportMime = "text/csv";
      res = await this._fetchAuth(
        `${API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`,
      );
    } else if (meta.mimeType === MIME_SLIDE) {
      exportMime = "text/plain";
      res = await this._fetchAuth(
        `${API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`,
      );
    } else if (
      meta.mimeType.startsWith("text/") ||
      meta.mimeType === "application/json" ||
      meta.mimeType === "application/xml" ||
      meta.kind === "md"
    ) {
      res = await this._fetchAuth(
        `${API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
        { headers: { range: `bytes=0-${Math.max(1024, maxBytes) - 1}` } },
      );
    } else {
      return { file: meta, readable: false, text: "", truncated: false, mimeType: meta.mimeType };
    }

    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new DriveError(txt.slice(0, 200) || `Failed to read file (HTTP ${res.status})`, res.status);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const truncated = buf.byteLength > maxBytes;
    const text = buf.subarray(0, maxBytes).toString("utf8");
    return { file: meta, readable: true, text, truncated, mimeType: exportMime };
  }

  async downloadFile(fileId, { destDir, outputPath = "", format = "" } = {}) {
    const meta = await this.getFile(fileId);
    if (meta.isFolder) {
      throw new DriveError("Folders cannot be downloaded directly.", 400);
    }

    let url;
    let outName;
    let effectiveMime = meta.mimeType;

    if (meta.isWorkspace) {
      const formats = EXPORT_FORMATS[meta.mimeType] || [];
      const chosen =
        formats.find((f) => f.ext === String(format || "").toLowerCase()) ||
        formats[0];
      if (!chosen) {
        throw new DriveError(`Unsupported Google Workspace export type: ${meta.mimeType}`, 400);
      }
      effectiveMime = chosen.mime;
      url = `${API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(chosen.mime)}`;
      const safeStem = sanitizeFileName(meta.name, "document");
      outName = safeStem.toLowerCase().endsWith(`.${chosen.ext}`) ? safeStem : `${safeStem}.${chosen.ext}`;
    } else {
      url = `${API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
      outName = sanitizeFileName(meta.name, "file");
    }

    const res = await this._fetchAuth(url);
    if (!res.ok || !res.body) {
      const txt = await res.text().catch(() => "");
      throw new DriveError(txt.slice(0, 240) || `Download failed (HTTP ${res.status})`, res.status);
    }

    let targetPath;
    if (outputPath) {
      targetPath = path.resolve(outputPath);
      await mkdir(path.dirname(targetPath), { recursive: true });
    } else {
      targetPath = await resolveUniquePath(path.resolve(destDir), outName);
    }

    await pipeline(Readable.fromWeb(res.body), createWriteStream(targetPath));
    const st = await stat(targetPath);
    return {
      localPath: targetPath,
      fileName: path.basename(targetPath),
      size: st.size,
      mimeType: effectiveMime,
      fileId: meta.id,
    };
  }

  /**
   * Streams a binary Drive file or Workspace export directly to Larry Agent's
   * loopback file-promise endpoint (`http://127.0.0.1:<port>/upload/<token>`).
   */
  async streamFileToUrl(fileId, { uploadUrl, uploadToken, format = "" } = {}) {
    let parsed;
    try {
      parsed = new URL(String(uploadUrl || ""));
    } catch {
      throw new DriveError("Invalid loopback promise upload URL.", 400);
    }
    if (
      parsed.protocol !== "http:" ||
      parsed.hostname !== "127.0.0.1" ||
      !parsed.pathname.startsWith("/upload/")
    ) {
      throw new DriveError("Promise stream URL must target http://127.0.0.1/upload/.", 400);
    }
    const token = String(uploadToken || "").trim();
    if (!token) throw new DriveError("Missing promise upload token.", 400);

    const meta = await this.getFile(fileId);
    if (meta.isFolder) {
      throw new DriveError("Folders cannot be streamed as single promise files.", 400);
    }

    let sourceUrl;
    let effectiveMime = meta.mimeType;
    if (meta.isWorkspace) {
      const formats = EXPORT_FORMATS[meta.mimeType] || [];
      const chosen =
        formats.find((f) => f.ext === String(format || "").toLowerCase()) ||
        formats[0];
      if (!chosen) {
        throw new DriveError(`Unsupported Google Workspace export type: ${meta.mimeType}`, 400);
      }
      effectiveMime = chosen.mime;
      sourceUrl = `${API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(chosen.mime)}`;
    } else {
      sourceUrl = `${API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
    }

    const srcRes = await this._fetchAuth(sourceUrl);
    if (!srcRes.ok || !srcRes.body) {
      const txt = await srcRes.text().catch(() => "");
      throw new DriveError(txt.slice(0, 240) || `Drive stream failed (HTTP ${srcRes.status})`, srcRes.status);
    }

    const contentLength = srcRes.headers.get("content-length");
    const uploadHeaders = {
      authorization: `Bearer ${token}`,
      "content-type": effectiveMime,
      ...(contentLength && /^\d+$/.test(contentLength) ? { "content-length": contentLength } : {}),
    };

    const pushRes = await this.fetchImpl(parsed.toString(), {
      method: "POST",
      headers: uploadHeaders,
      body: srcRes.body,
      duplex: "half",
    });
    if (!pushRes.ok) {
      const txt = await pushRes.text().catch(() => "");
      throw new DriveError(txt.slice(0, 200) || `Host promise stream rejected (HTTP ${pushRes.status})`, pushRes.status);
    }

    return { ok: true, fileId: meta.id, mimeType: effectiveMime };
  }

  /* ---------- Chunked Resumable Upload (for Third Pane iframe & disk) ---------- */

  _gcUploads() {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [id, u] of this.uploads.entries()) {
      if (u.createdAt < cutoff) this.uploads.delete(id);
    }
  }

  async beginResumableUpload({ name, mimeType = "", size = 0, parentId = "" }) {
    this._gcUploads();
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new DriveError("Upload file name is required.", 400);
    const effectiveMime = String(mimeType || "").trim() || guessMimeType(cleanName);
    const metadata = {
      name: cleanName,
      ...(parentId && parentId !== "root" && parentId !== "sd_root" ? { parents: [parentId] } : {}),
    };

    const res = await this._fetchAuth(
      `${UPLOAD_BASE}/files?uploadType=resumable&supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          "x-upload-content-type": effectiveMime,
          ...(Number(size) > 0 ? { "x-upload-content-length": String(Number(size)) } : {}),
        },
        body: JSON.stringify(metadata),
      },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new DriveError(txt.slice(0, 240) || `Failed to start resumable upload (HTTP ${res.status})`, res.status);
    }
    const sessionUri = res.headers.get("location");
    if (!sessionUri) {
      throw new DriveError("Google Drive did not return a resumable upload session URL.", 502);
    }

    const uploadId = randomUUID();
    this.uploads.set(uploadId, {
      sessionUri,
      name: cleanName,
      mimeType: effectiveMime,
      totalSize: Math.max(0, Number(size) || 0),
      parentId: parentId || "",
      createdAt: Date.now(),
    });
    return { uploadId, name: cleanName, mimeType: effectiveMime, totalSize: Math.max(0, Number(size) || 0) };
  }

  async appendUploadChunk(uploadId, { offset = 0, totalSize, dataBase64 = "", isLast = false }) {
    const sess = this.uploads.get(uploadId);
    if (!sess) throw new DriveError("Upload session not found or expired.", 404);

    const chunk = Buffer.from(String(dataBase64 || ""), "base64");
    const total = totalSize != null ? Number(totalSize) : sess.totalSize;
    const start = Number(offset) || 0;
    const end = start + chunk.byteLength - 1;

    const headers = { "content-type": sess.mimeType };
    if (chunk.byteLength === 0 && total === 0) {
      headers["content-range"] = "bytes */0";
    } else if (isLast || total > 0) {
      headers["content-range"] = `bytes ${start}-${end}/${total > 0 ? total : end + 1}`;
    } else {
      headers["content-range"] = `bytes ${start}-${end}/*`;
    }

    const res = await this._fetchAuth(sess.sessionUri, {
      method: "PUT",
      headers,
      body: chunk,
    }, false);

    if (res.status === 308) {
      return { done: false, uploadedBytes: end + 1, range: res.headers.get("range") || "" };
    }
    if (res.ok) {
      const json = await res.json().catch(() => ({}));
      this.uploads.delete(uploadId);
      return { done: true, uploadedBytes: end + 1, file: normalizeFile(json) };
    }
    const txt = await res.text().catch(() => "");
    this.uploads.delete(uploadId);
    throw new DriveError(txt.slice(0, 240) || `Upload chunk failed (HTTP ${res.status})`, res.status);
  }

  cancelUpload(uploadId) {
    this.uploads.delete(uploadId);
  }

  async uploadLocalFile(localPath, { parentId = "", name = "", mimeType = "" } = {}) {
    const absPath = path.resolve(localPath);
    const st = await stat(absPath);
    if (!st.isFile()) throw new DriveError(`Not a regular file: ${absPath}`, 400);

    const fileName = name || path.basename(absPath);
    const effectiveMime = mimeType || guessMimeType(fileName);
    const { uploadId } = await this.beginResumableUpload({
      name: fileName,
      mimeType: effectiveMime,
      size: st.size,
      parentId,
    });

    if (st.size === 0) {
      const res = await this.appendUploadChunk(uploadId, { offset: 0, totalSize: 0, dataBase64: "", isLast: true });
      return res.file;
    }

    // Use 4 MiB chunks (multiple of 256 KiB as required by Google Drive Resumable Upload).
    const CHUNK = 4 * 1024 * 1024;
    const fh = await open(absPath, "r");
    try {
      let offset = 0;
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, st.size));
      while (offset < st.size) {
        const toRead = Math.min(buf.length, st.size - offset);
        const { bytesRead } = await fh.read(buf, 0, toRead, offset);
        if (bytesRead <= 0) break;
        const isLast = offset + bytesRead >= st.size;
        const result = await this.appendUploadChunk(uploadId, {
          offset,
          totalSize: st.size,
          dataBase64: buf.subarray(0, bytesRead).toString("base64"),
          isLast,
        });
        offset += bytesRead;
        if (result.done) return result.file;
      }
      throw new DriveError("Upload ended before Google Drive returned file metadata.", 502);
    } finally {
      await fh.close();
    }
  }

  /* ---------- Mutations ---------- */

  async createFolder(name, parentId = "") {
    const clean = String(name || "").trim();
    if (!clean) throw new DriveError("Folder name is required.", 400);
    const body = {
      name: clean,
      mimeType: MIME_FOLDER,
      ...(parentId && parentId !== "root" && parentId !== "sd_root" ? { parents: [parentId] } : {}),
    };
    const json = await this._json(`${API_BASE}/files?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
    });
    return normalizeFile(json);
  }

  async createWorkspaceFile(name, kind, parentId = "") {
    const mimeType = WORKSPACE_CREATE_MIMES[kind];
    if (!mimeType) throw new DriveError(`Unsupported Workspace kind: ${kind}`, 400);
    const clean = String(name || "").trim() || `Untitled ${kind}`;
    const body = {
      name: clean,
      mimeType,
      ...(parentId && parentId !== "root" && parentId !== "sd_root" ? { parents: [parentId] } : {}),
    };
    const json = await this._json(`${API_BASE}/files?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
    });
    return normalizeFile(json);
  }

  async renameFile(fileId, newName) {
    const clean = String(newName || "").trim();
    if (!clean) throw new DriveError("New name is required.", 400);
    const json = await this._json(
      `${API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ name: clean }),
      },
    );
    return normalizeFile(json);
  }

  async moveFile(fileId, newParentId) {
    const current = await this.getFile(fileId);
    const prevParents = current.parents || [];
    const params = new URLSearchParams({
      addParents: newParentId || "root",
      supportsAllDrives: "true",
      fields: FILE_FIELDS,
    });
    if (prevParents.length) params.set("removeParents", prevParents.join(","));
    const json = await this._json(`${API_BASE}/files/${encodeURIComponent(fileId)}?${params}`, {
      method: "PATCH",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({}),
    });
    return normalizeFile(json);
  }

  async copyFile(fileId, newName = "", parentId = "") {
    const body = {
      ...(newName ? { name: newName } : {}),
      ...(parentId && parentId !== "root" && parentId !== "sd_root" ? { parents: [parentId] } : {}),
    };
    const json = await this._json(
      `${API_BASE}/files/${encodeURIComponent(fileId)}/copy?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify(body),
      },
    );
    return normalizeFile(json);
  }

  async setStarred(fileId, starred) {
    const json = await this._json(
      `${API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ starred: Boolean(starred) }),
      },
    );
    return normalizeFile(json);
  }

  async setTrashed(fileId, trashed) {
    const json = await this._json(
      `${API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ trashed: Boolean(trashed) }),
      },
    );
    return normalizeFile(json);
  }

  async deleteFileForever(fileId) {
    await this._json(`${API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, {
      method: "DELETE",
    });
    return { deleted: true, fileId };
  }

  async emptyTrash() {
    await this._json(`${API_BASE}/files/trash`, { method: "DELETE" });
    return { emptied: true };
  }

  /* ---------- Permissions, Comments, Revisions ---------- */

  async listPermissions(fileId) {
    const params = new URLSearchParams({
      supportsAllDrives: "true",
      fields: "permissions(id,type,role,emailAddress,displayName,domain)",
    });
    const json = await this._json(`${API_BASE}/files/${encodeURIComponent(fileId)}/permissions?${params}`);
    return json?.permissions || [];
  }

  async addPermission(fileId, { type = "user", role = "reader", emailAddress = "", sendNotificationEmail = false }) {
    const params = new URLSearchParams({
      supportsAllDrives: "true",
      sendNotificationEmail: sendNotificationEmail ? "true" : "false",
      fields: "id,type,role,emailAddress,displayName,domain",
    });
    const body = {
      type,
      role,
      ...(type === "user" || type === "group" ? { emailAddress } : {}),
    };
    return this._json(`${API_BASE}/files/${encodeURIComponent(fileId)}/permissions?${params}`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
    });
  }

  async removePermission(fileId, permissionId) {
    await this._json(
      `${API_BASE}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}?supportsAllDrives=true`,
      { method: "DELETE" },
    );
    return { removed: true, permissionId };
  }

  async listComments(fileId) {
    const params = new URLSearchParams({
      fields: "comments(id,content,createdTime,modifiedTime,resolved,author(displayName,photoLink),replies(id,content,createdTime,author(displayName)))",
      pageSize: "50",
    });
    const json = await this._json(`${API_BASE}/files/${encodeURIComponent(fileId)}/comments?${params}`);
    return json?.comments || [];
  }

  async addComment(fileId, content) {
    const clean = String(content || "").trim();
    if (!clean) throw new DriveError("Comment text is required.", 400);
    const params = new URLSearchParams({
      fields: "id,content,createdTime,modifiedTime,resolved,author(displayName,photoLink)",
    });
    return this._json(`${API_BASE}/files/${encodeURIComponent(fileId)}/comments?${params}`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ content: clean }),
    });
  }

  async resolveComment(fileId, commentId, content = "Resolved.") {
    const params = new URLSearchParams({
      fields: "id,content,createdTime,action,author(displayName)",
    });
    return this._json(
      `${API_BASE}/files/${encodeURIComponent(fileId)}/comments/${encodeURIComponent(commentId)}/replies?${params}`,
      {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ action: "resolve", content: String(content || "Resolved.") }),
      },
    );
  }

  async listRevisions(fileId) {
    const params = new URLSearchParams({
      fields: "revisions(id,modifiedTime,size,lastModifyingUser(displayName,emailAddress))",
      pageSize: "20",
    });
    const json = await this._json(`${API_BASE}/files/${encodeURIComponent(fileId)}/revisions?${params}`);
    return (json?.revisions || []).reverse();
  }
}

function mimeClauseForKind(kind) {
  switch (kind) {
    case "folder": return `mimeType = '${MIME_FOLDER}'`;
    case "doc": return `mimeType = '${MIME_DOC}'`;
    case "sheet": return `mimeType = '${MIME_SHEET}'`;
    case "slide": return `mimeType = '${MIME_SLIDE}'`;
    case "pdf": return "mimeType = 'application/pdf'";
    case "image": return "mimeType contains 'image/'";
    default: return "";
  }
}

function sanitizeOrderBy(orderBy, foldersFirst) {
  const allowed = new Set([
    "modifiedTime desc",
    "modifiedTime asc",
    "name asc",
    "name desc",
    "quotaBytesUsed desc",
    "quotaBytesUsed asc",
  ]);
  const base = allowed.has(orderBy) ? orderBy : "modifiedTime desc";
  return foldersFirst ? `folder,${base}` : base;
}
