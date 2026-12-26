// Coordinates Third Pane state, file listing, details, uploads, downloads, and context extraction.

export class PanelService {
  constructor({ auth, client, store, logger = null }) {
    this.auth = auth;
    this.client = client;
    this.store = store;
    this.logger = logger;
  }

  async getState({
    view = "mydrive",
    folderId = "root",
    driveId = "",
    query = "",
    mimeKind = "all",
    orderBy = "modifiedTime desc",
    pageSize = 60,
    pageToken = "",
  } = {}) {
    const authStatus = this.auth.getStatus();
    if (!authStatus.signedIn) {
      return {
        mode: "signed_out",
        auth: authStatus,
        quota: null,
        files: [],
        breadcrumbs: [],
        nextPageToken: "",
      };
    }

    const [aboutRes, listRes, crumbsRes] = await Promise.allSettled([
      this.client.getAbout(),
      this.client.listFiles({ view, folderId, driveId, query, mimeKind, orderBy, pageSize, pageToken }),
      (view === "mydrive" || view === "shared_drives") && !query
        ? this.client.getBreadcrumbs(folderId, { view, driveId })
        : Promise.resolve([]),
    ]);

    const about = aboutRes.status === "fulfilled" ? aboutRes.value : null;
    if (listRes.status === "rejected") {
      throw listRes.reason;
    }

    return {
      mode: "signed_in",
      auth: this.auth.getStatus(),
      quota: about?.quota || null,
      files: listRes.value.files,
      nextPageToken: listRes.value.nextPageToken,
      breadcrumbs: crumbsRes.status === "fulfilled" ? crumbsRes.value : [],
    };
  }

  async getFileDetail(fileId) {
    const file = await this.client.getFile(fileId);
    const [permsRes, commentsRes, revRes, textRes] = await Promise.allSettled([
      this.client.listPermissions(fileId),
      file.isFolder ? Promise.resolve([]) : this.client.listComments(fileId),
      file.isFolder ? Promise.resolve([]) : this.client.listRevisions(fileId),
      file.isFolder ? Promise.resolve({ readable: false, text: "", truncated: false }) : this.client.readTextContent(fileId, 8192),
    ]);
    return {
      file,
      permissions: permsRes.status === "fulfilled" ? permsRes.value : [],
      comments: commentsRes.status === "fulfilled" ? commentsRes.value : [],
      revisions: revRes.status === "fulfilled" ? revRes.value : [],
      preview: textRes.status === "fulfilled" ? textRes.value : { readable: false, text: "", truncated: false },
    };
  }

  async getMoveTargets() {
    const res = await this.client.listFiles({
      view: "search",
      query: "",
      mimeKind: "folder",
      orderBy: "name asc",
      pageSize: 80,
    });
    return res.files.filter((f) => f.isFolder && !f.trashed);
  }

  async isParentShared(parentId) {
    if (!parentId || parentId === "root" || parentId === "sd_root") return false;
    try {
      const f = await this.client.getFile(parentId);
      return Boolean(f?.shared || f?.driveId);
    } catch {
      return false;
    }
  }

  async buildContextPayload(fileId) {
    const file = await this.client.getFile(fileId);
    let snippet = "";
    if (!file.isFolder) {
      try {
        const content = await this.client.readTextContent(fileId, 16384);
        if (content.readable && content.text) {
          snippet = content.text;
        }
      } catch {
        // Non-exportable or binary file: metadata-only context is still useful.
      }
    }
    const header = [
      `Google Drive File: ${file.name}`,
      `ID: ${file.id}`,
      `Type: ${file.mimeType}`,
      file.size != null ? `Size: ${file.size} bytes` : null,
      file.webViewLink ? `URL: ${file.webViewLink}` : null,
    ].filter(Boolean).join("\n");

    const text = snippet ? `${header}\n\n---\n${snippet}` : header;
    return {
      id: file.id,
      label: file.name,
      text,
    };
  }
}
