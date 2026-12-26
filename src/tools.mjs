// MCP tool definitions + handlers for the Google Drive plugin.
// Model-visible `gdrive_*` tools give Larry Agent full Drive access;
// App-only `panel_*` tools power the Google Drive Third Pane (`ui/pane.html`).

import { DriveError } from "./driveClient.mjs";

const APP_ONLY_META = { ui: { visibility: ["app"] } };

function jsonResult(payload, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

function requireAuth(auth) {
  if (!auth.store.isSignedIn()) {
    throw new Error("Not signed in to Google Drive. Open the Drive pane to sign in first.");
  }
}

function toError(err) {
  if (err instanceof DriveError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

export const MODEL_TOOLS = [
  {
    name: "gdrive_get_status",
    description: "Get the signed-in Google Drive account, storage quota, and configured local download directory (never returns tokens).",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "gdrive_list_files",
    description: "List Google Drive files and folders in My Drive, Shared Drives, Shared with me, Recent, Starred, or Trash.",
    inputSchema: {
      type: "object",
      properties: {
        view: {
          type: "string",
          enum: ["mydrive", "shared_drives", "shared", "recent", "starred", "trash"],
          description: "Drive section to list (default mydrive).",
        },
        folderId: { type: "string", description: "Folder ID for mydrive/shared_drives (default root)." },
        driveId: { type: "string", description: "Optional Shared Drive ID when browsing inside a shared drive." },
        mimeKind: {
          type: "string",
          enum: ["all", "folder", "doc", "sheet", "slide", "pdf", "image"],
          description: "Optional file type filter (default all).",
        },
        limit: { type: "number", description: "Max items to return (1-100, default 50)." },
        pageToken: { type: "string", description: "Optional pagination token from a previous listing." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "gdrive_search",
    description: "Search Google Drive files by filename, full-text content, type, parent folder, or modification date.",
    inputSchema: {
      type: "object",
      properties: {
        nameContains: { type: "string", description: "Match files whose name contains this text." },
        contentContains: { type: "string", description: "Match files whose indexed body content contains this text." },
        mimeKind: {
          type: "string",
          enum: ["all", "folder", "doc", "sheet", "slide", "pdf", "image"],
          description: "Optional type filter.",
        },
        parentId: { type: "string", description: "Restrict search to direct children of this folder ID." },
        modifiedAfter: { type: "string", description: "ISO-8601 timestamp lower bound, e.g. 2026-01-01T00:00:00Z." },
        includeTrashed: { type: "boolean", description: "Include trashed files (default false)." },
        limit: { type: "number", description: "Max results (1-100, default 30)." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "gdrive_get_file_info",
    description: "Get detailed metadata, capabilities, permissions, comments, and revisions for a Google Drive file or folder.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Google Drive file or folder ID." },
      },
      required: ["fileId"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "gdrive_read_file",
    description: "Read text content of a Google Doc (as Markdown), Sheet (as CSV), Slides (as text), or plain-text/Markdown/JSON Drive file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Google Drive file ID." },
        maxBytes: { type: "number", description: "Max UTF-8 bytes to read (default 65536)." },
      },
      required: ["fileId"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "gdrive_download",
    description: "Download a binary Google Drive file or export a Google Docs/Sheets/Slides file directly to local disk.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Google Drive file ID." },
        outputPath: { type: "string", description: "Optional explicit local destination file path; defaults to configured Drive download folder." },
        format: {
          type: "string",
          enum: ["pdf", "docx", "md", "html", "txt", "xlsx", "csv", "tsv", "pptx", "png", "svg"],
          description: "Export format for Google Workspace native files (Docs/Sheets/Slides/Drawings).",
        },
      },
      required: ["fileId"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "gdrive_upload",
    description: "Upload a local file from disk to Google Drive using Resumable Upload.",
    inputSchema: {
      type: "object",
      properties: {
        localPath: { type: "string", description: "Absolute local path of the file to upload." },
        parentId: { type: "string", description: "Destination Google Drive folder ID (default My Drive root)." },
        name: { type: "string", description: "Optional Drive filename override." },
        mimeType: { type: "string", description: "Optional MIME type override." },
      },
      required: ["localPath"],
    },
  },
  {
    name: "gdrive_mkdir",
    description: "Create a new folder in Google Drive.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Folder name." },
        parentId: { type: "string", description: "Optional parent folder ID (default My Drive root)." },
      },
      required: ["name"],
    },
  },
  {
    name: "gdrive_rename",
    description: "Rename a Google Drive file or folder.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "File or folder ID." },
        name: { type: "string", description: "New name." },
      },
      required: ["fileId", "name"],
    },
  },
  {
    name: "gdrive_move",
    description: "Move a Google Drive file or folder into another parent folder.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "File or folder ID to move." },
        newParentId: { type: "string", description: "Destination parent folder ID (or 'root')." },
      },
      required: ["fileId", "newParentId"],
    },
  },
  {
    name: "gdrive_copy",
    description: "Make a copy of a Google Drive file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Source file ID." },
        name: { type: "string", description: "Optional name for the copy." },
        parentId: { type: "string", description: "Optional destination folder ID." },
      },
      required: ["fileId"],
    },
  },
  {
    name: "gdrive_share",
    description: "List, add, or remove sharing permissions on a Google Drive file or folder.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "File or folder ID." },
        action: { type: "string", enum: ["list", "add", "remove"], description: "Operation (default list)." },
        type: { type: "string", enum: ["user", "group", "domain", "anyone"], description: "Grantee type for add." },
        email: { type: "string", description: "Recipient email for user/group add." },
        role: { type: "string", enum: ["reader", "commenter", "writer"], description: "Permission role for add (default reader)." },
        permissionId: { type: "string", description: "Permission ID for remove." },
        notify: { type: "boolean", description: "Send Google notification email on add (default false)." },
      },
      required: ["fileId"],
    },
  },
  {
    name: "gdrive_trash",
    description: "Move a Google Drive file or folder to Trash, or restore it from Trash.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "File or folder ID." },
        restore: { type: "boolean", description: "Set true to restore from Trash instead of trashing." },
      },
      required: ["fileId"],
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "gdrive_comment",
    description: "List, add, or resolve comments on a Google Drive file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "File ID." },
        action: { type: "string", enum: ["list", "add", "resolve"], description: "Operation (default list)." },
        content: { type: "string", description: "Comment text (for add or resolve note)." },
        commentId: { type: "string", description: "Comment thread ID (for resolve)." },
      },
      required: ["fileId"],
    },
  },
];

export const PANEL_TOOLS = [
  {
    name: "panel_get_state",
    description: "Return Third Pane auth state, storage quota, current file listing, and breadcrumbs.",
    inputSchema: {
      type: "object",
      properties: {
        view: { type: "string" },
        folderId: { type: "string" },
        driveId: { type: "string" },
        query: { type: "string" },
        mimeKind: { type: "string" },
        orderBy: { type: "string" },
        pageSize: { type: "number" },
        pageToken: { type: "string" },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_get_file_detail",
    description: "Return metadata, text preview snippet, permissions, comments, and revisions for one Drive item.",
    inputSchema: { type: "object", properties: { fileId: { type: "string" } }, required: ["fileId"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_get_folders",
    description: "Return folders available as Move destinations plus shared-parent check.",
    inputSchema: { type: "object", properties: { sourceParentId: { type: "string" } } },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_download_file",
    description: "Download or export a Drive file directly into the configured local download directory.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string" }, format: { type: "string" } },
      required: ["fileId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_stream_promise_file",
    description: "Stream a Drive file or Workspace export directly to Larry Agent's loopback file-promise drag endpoint.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string" },
        format: { type: "string" },
        uploadUrl: { type: "string" },
        uploadToken: { type: "string" },
      },
      required: ["fileId", "uploadUrl", "uploadToken"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_upload_begin",
    description: "Start a Google Drive resumable upload session for a file selected or dropped in the Third Pane.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        mimeType: { type: "string" },
        size: { type: "number" },
        parentId: { type: "string" },
      },
      required: ["name"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_upload_chunk",
    description: "Append one base64-encoded chunk to an active Google Drive resumable upload session.",
    inputSchema: {
      type: "object",
      properties: {
        uploadId: { type: "string" },
        offset: { type: "number" },
        totalSize: { type: "number" },
        dataBase64: { type: "string" },
        isLast: { type: "boolean" },
      },
      required: ["uploadId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_upload_cancel",
    description: "Cancel an active resumable upload session.",
    inputSchema: { type: "object", properties: { uploadId: { type: "string" } }, required: ["uploadId"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_create_folder",
    description: "Create a folder inside the current Drive location.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, parentId: { type: "string" } },
      required: ["name"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_create_workspace_file",
    description: "Create a new Google Doc, Sheet, or Slides file.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, kind: { type: "string" }, parentId: { type: "string" } },
      required: ["kind"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_rename_file",
    description: "Rename a Drive file or folder.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string" }, name: { type: "string" } },
      required: ["fileId", "name"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_move_file",
    description: "Move one or more Drive files into a destination folder.",
    inputSchema: {
      type: "object",
      properties: { fileIds: { type: "array", items: { type: "string" } }, newParentId: { type: "string" } },
      required: ["fileIds", "newParentId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_copy_file",
    description: "Copy a Drive file.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string" }, name: { type: "string" } },
      required: ["fileId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_toggle_star",
    description: "Star or unstar a Drive item.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string" }, starred: { type: "boolean" } },
      required: ["fileId", "starred"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_trash_file",
    description: "Move one or more Drive items to Trash.",
    inputSchema: { type: "object", properties: { fileIds: { type: "array", items: { type: "string" } } }, required: ["fileIds"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_restore_file",
    description: "Restore one or more Drive items from Trash.",
    inputSchema: { type: "object", properties: { fileIds: { type: "array", items: { type: "string" } } }, required: ["fileIds"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_delete_forever",
    description: "Permanently delete a Drive item.",
    inputSchema: { type: "object", properties: { fileId: { type: "string" } }, required: ["fileId"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_empty_trash",
    description: "Permanently empty all items in Google Drive Trash.",
    inputSchema: { type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_share_add",
    description: "Grant access to a Drive item (user email or anyone link).",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string" },
        type: { type: "string" },
        email: { type: "string" },
        role: { type: "string" },
      },
      required: ["fileId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_share_remove",
    description: "Remove a permission from a Drive item.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string" }, permissionId: { type: "string" } },
      required: ["fileId", "permissionId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_comment_add",
    description: "Add a comment to a Drive file.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string" }, content: { type: "string" } },
      required: ["fileId", "content"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_comment_resolve",
    description: "Resolve a comment thread on a Drive file.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string" }, commentId: { type: "string" } },
      required: ["fileId", "commentId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_get_context_payload",
    description: "Prepare a file metadata + text excerpt payload to attach to Larry Agent conversation context.",
    inputSchema: { type: "object", properties: { fileId: { type: "string" } }, required: ["fileId"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_import_credentials",
    description: "Import a Google Cloud Desktop OAuth credentials.json string.",
    inputSchema: { type: "object", properties: { jsonText: { type: "string" } }, required: ["jsonText"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_start_oauth",
    description: "Start Desktop OAuth 2.0 PKCE Loopback login and return the Google authorization URL.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        clientSecret: { type: "string" },
        scopeMode: { type: "string" },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_poll_oauth",
    description: "Poll the status of the pending Desktop OAuth 2.0 Loopback sign-in.",
    inputSchema: { type: "object", properties: {} },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_cancel_oauth",
    description: "Cancel the pending Desktop OAuth 2.0 Loopback listener.",
    inputSchema: { type: "object", properties: {} },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_sign_in_token",
    description: "Sign in directly with a Google OAuth Access Token (validated via userinfo before saving).",
    inputSchema: { type: "object", properties: { token: { type: "string" } }, required: ["token"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_switch_account",
    description: "Switch the active signed-in Google account.",
    inputSchema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_sign_out",
    description: "Sign out the active Google account (or specified email).",
    inputSchema: { type: "object", properties: { email: { type: "string" } } },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_set_download_dir",
    description: "Update the local directory where downloaded Drive files are saved.",
    inputSchema: { type: "object", properties: { dir: { type: "string" } }, required: ["dir"] },
    _meta: APP_ONLY_META,
  },
];

export const ALL_TOOLS = [...MODEL_TOOLS, ...PANEL_TOOLS];

export function createToolHandlers({ auth, client, store, panel, logger }) {
  return {
    /* ---------- Model-visible ---------- */

    async gdrive_get_status() {
      try {
        const status = auth.getStatus();
        if (!status.signedIn) return jsonResult({ signedIn: false, downloadDir: status.downloadDir });
        const about = await client.getAbout();
        return jsonResult({
          signedIn: true,
          account: status.account,
          accounts: status.accounts.map((a) => a.email),
          quota: about.quota,
          downloadDir: status.downloadDir,
        });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_list_files(args = {}) {
      try {
        requireAuth(auth);
        const res = await client.listFiles({
          view: args.view || "mydrive",
          folderId: args.folderId || "root",
          driveId: args.driveId || "",
          mimeKind: args.mimeKind || "all",
          pageSize: Number(args.limit) || 50,
          pageToken: args.pageToken || "",
        });
        return jsonResult({ total: res.files.length, files: res.files, nextPageToken: res.nextPageToken });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_search(args = {}) {
      try {
        requireAuth(auth);
        const res = await client.searchFiles({
          nameContains: args.nameContains || "",
          contentContains: args.contentContains || "",
          mimeKind: args.mimeKind || "all",
          parentId: args.parentId || "",
          modifiedAfter: args.modifiedAfter || "",
          includeTrashed: Boolean(args.includeTrashed),
          pageSize: Number(args.limit) || 30,
        });
        return jsonResult({ total: res.files.length, files: res.files, nextPageToken: res.nextPageToken });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_get_file_info(args = {}) {
      try {
        requireAuth(auth);
        const detail = await panel.getFileDetail(args.fileId);
        return jsonResult(detail);
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_read_file(args = {}) {
      try {
        requireAuth(auth);
        const res = await client.readTextContent(args.fileId, Number(args.maxBytes) || 65536);
        return jsonResult(res);
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_download(args = {}) {
      try {
        requireAuth(auth);
        const res = await client.downloadFile(args.fileId, {
          destDir: store.getDownloadDir(),
          outputPath: args.outputPath || "",
          format: args.format || "",
        });
        return jsonResult(res);
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_upload(args = {}) {
      try {
        requireAuth(auth);
        const file = await client.uploadLocalFile(args.localPath, {
          parentId: args.parentId || "",
          name: args.name || "",
          mimeType: args.mimeType || "",
        });
        return jsonResult({ ok: true, file });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_mkdir(args = {}) {
      try {
        requireAuth(auth);
        const folder = await client.createFolder(args.name, args.parentId || "");
        return jsonResult({ ok: true, folder });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_rename(args = {}) {
      try {
        requireAuth(auth);
        const file = await client.renameFile(args.fileId, args.name);
        return jsonResult({ ok: true, file });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_move(args = {}) {
      try {
        requireAuth(auth);
        const file = await client.moveFile(args.fileId, args.newParentId);
        return jsonResult({ ok: true, file });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_copy(args = {}) {
      try {
        requireAuth(auth);
        const file = await client.copyFile(args.fileId, args.name || "", args.parentId || "");
        return jsonResult({ ok: true, file });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_share(args = {}) {
      try {
        requireAuth(auth);
        const action = args.action || "list";
        if (action === "add") {
          const perm = await client.addPermission(args.fileId, {
            type: args.type || "user",
            emailAddress: args.email || "",
            role: args.role || "reader",
            sendNotificationEmail: Boolean(args.notify),
          });
          return jsonResult({ ok: true, permission: perm });
        }
        if (action === "remove") {
          const res = await client.removePermission(args.fileId, args.permissionId);
          return jsonResult({ ok: true, ...res });
        }
        const permissions = await client.listPermissions(args.fileId);
        return jsonResult({ permissions });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_trash(args = {}) {
      try {
        requireAuth(auth);
        const file = await client.setTrashed(args.fileId, !args.restore);
        return jsonResult({ ok: true, file });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async gdrive_comment(args = {}) {
      try {
        requireAuth(auth);
        const action = args.action || "list";
        if (action === "add") {
          const comment = await client.addComment(args.fileId, args.content);
          return jsonResult({ ok: true, comment });
        }
        if (action === "resolve") {
          const reply = await client.resolveComment(args.fileId, args.commentId, args.content || "Resolved.");
          return jsonResult({ ok: true, reply });
        }
        const comments = await client.listComments(args.fileId);
        return jsonResult({ comments });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    /* ---------- App-only Third Pane ---------- */

    async panel_get_state(args = {}) {
      try {
        const state = await panel.getState(args);
        return jsonResult(state);
      } catch (err) {
        logger?.warn?.("panel.get_state_failed", { error: toError(err) });
        return jsonResult({
          mode: "error",
          auth: auth.getStatus(),
          error: toError(err),
          files: [],
          breadcrumbs: [],
          nextPageToken: "",
        });
      }
    },

    async panel_get_file_detail(args = {}) {
      try {
        requireAuth(auth);
        const detail = await panel.getFileDetail(args.fileId);
        return jsonResult(detail);
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_get_folders(args = {}) {
      try {
        requireAuth(auth);
        const [folders, sourceShared] = await Promise.all([
          panel.getMoveTargets(),
          panel.isParentShared(args.sourceParentId),
        ]);
        return jsonResult({ folders, sourceShared });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_download_file(args = {}) {
      try {
        requireAuth(auth);
        const res = await client.downloadFile(args.fileId, {
          destDir: store.getDownloadDir(),
          format: args.format || "",
        });
        return jsonResult({ ok: true, ...res });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_stream_promise_file(args = {}) {
      try {
        requireAuth(auth);
        const res = await client.streamFileToUrl(args.fileId, {
          uploadUrl: args.uploadUrl,
          uploadToken: args.uploadToken,
          format: args.format || "",
        });
        return jsonResult(res);
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_upload_begin(args = {}) {
      try {
        requireAuth(auth);
        const res = await client.beginResumableUpload({
          name: args.name,
          mimeType: args.mimeType || "",
          size: Number(args.size) || 0,
          parentId: args.parentId || "",
        });
        return jsonResult({ ok: true, ...res });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_upload_chunk(args = {}) {
      try {
        requireAuth(auth);
        const res = await client.appendUploadChunk(args.uploadId, {
          offset: Number(args.offset) || 0,
          totalSize: args.totalSize != null ? Number(args.totalSize) : undefined,
          dataBase64: args.dataBase64 || "",
          isLast: Boolean(args.isLast),
        });
        return jsonResult({ ok: true, ...res });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_upload_cancel(args = {}) {
      client.cancelUpload(args.uploadId);
      return jsonResult({ ok: true });
    },

    async panel_create_folder(args = {}) {
      try {
        requireAuth(auth);
        const folder = await client.createFolder(args.name, args.parentId || "");
        return jsonResult({ ok: true, file: folder });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_create_workspace_file(args = {}) {
      try {
        requireAuth(auth);
        const file = await client.createWorkspaceFile(args.name || "", args.kind, args.parentId || "");
        return jsonResult({ ok: true, file });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_rename_file(args = {}) {
      try {
        requireAuth(auth);
        const file = await client.renameFile(args.fileId, args.name);
        return jsonResult({ ok: true, file });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_move_file(args = {}) {
      try {
        requireAuth(auth);
        const ids = Array.isArray(args.fileIds) ? args.fileIds : [];
        const moved = [];
        for (const id of ids) {
          moved.push(await client.moveFile(id, args.newParentId));
        }
        return jsonResult({ ok: true, moved });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_copy_file(args = {}) {
      try {
        requireAuth(auth);
        const file = await client.copyFile(args.fileId, args.name || "");
        return jsonResult({ ok: true, file });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_toggle_star(args = {}) {
      try {
        requireAuth(auth);
        const file = await client.setStarred(args.fileId, Boolean(args.starred));
        return jsonResult({ ok: true, file });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_trash_file(args = {}) {
      try {
        requireAuth(auth);
        const ids = Array.isArray(args.fileIds) ? args.fileIds : [];
        for (const id of ids) await client.setTrashed(id, true);
        return jsonResult({ ok: true, count: ids.length });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_restore_file(args = {}) {
      try {
        requireAuth(auth);
        const ids = Array.isArray(args.fileIds) ? args.fileIds : [];
        for (const id of ids) await client.setTrashed(id, false);
        return jsonResult({ ok: true, count: ids.length });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_delete_forever(args = {}) {
      try {
        requireAuth(auth);
        const res = await client.deleteFileForever(args.fileId);
        return jsonResult({ ok: true, ...res });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_empty_trash(args = {}) {
      try {
        requireAuth(auth);
        if (args.confirm !== true) throw new Error("Explicit confirmation is required to empty Trash.");
        const res = await client.emptyTrash();
        return jsonResult({ ok: true, ...res });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_share_add(args = {}) {
      try {
        requireAuth(auth);
        const permission = await client.addPermission(args.fileId, {
          type: args.type || "user",
          emailAddress: args.email || "",
          role: args.role || "reader",
          sendNotificationEmail: false,
        });
        const permissions = await client.listPermissions(args.fileId);
        return jsonResult({ ok: true, permission, permissions });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_share_remove(args = {}) {
      try {
        requireAuth(auth);
        await client.removePermission(args.fileId, args.permissionId);
        const permissions = await client.listPermissions(args.fileId);
        return jsonResult({ ok: true, permissions });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_comment_add(args = {}) {
      try {
        requireAuth(auth);
        const comment = await client.addComment(args.fileId, args.content);
        return jsonResult({ ok: true, comment });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_comment_resolve(args = {}) {
      try {
        requireAuth(auth);
        await client.resolveComment(args.fileId, args.commentId);
        return jsonResult({ ok: true });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_get_context_payload(args = {}) {
      try {
        requireAuth(auth);
        const payload = await panel.buildContextPayload(args.fileId);
        return jsonResult({ ok: true, ...payload });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_import_credentials(args = {}) {
      try {
        const authStatus = await auth.importCredentialsJson(args.jsonText);
        return jsonResult({ ok: true, auth: authStatus });
      } catch (err) {
        return jsonResult({ ok: false, error: toError(err) }, true);
      }
    },

    async panel_start_oauth(args = {}) {
      try {
        const pendingOAuth = await auth.startLoopbackOAuth({
          clientId: args.clientId,
          clientSecret: args.clientSecret,
          scopeMode: args.scopeMode,
        });
        return jsonResult({ ok: true, pendingOAuth, auth: auth.getStatus() });
      } catch (err) {
        return jsonResult({ ok: false, error: toError(err) }, true);
      }
    },

    async panel_poll_oauth() {
      const res = auth.pollLoopbackStatus();
      return jsonResult({ ok: true, ...res });
    },

    async panel_cancel_oauth() {
      auth.cancelLoopbackOAuth();
      return jsonResult({ ok: true });
    },

    async panel_sign_in_token(args = {}) {
      try {
        const account = await auth.signInWithAccessToken(args.token);
        return jsonResult({ ok: true, account, auth: auth.getStatus() });
      } catch (err) {
        return jsonResult({ ok: false, error: toError(err) }, true);
      }
    },

    async panel_switch_account(args = {}) {
      try {
        const account = await auth.switchAccount(args.email);
        return jsonResult({ ok: true, account, auth: auth.getStatus() });
      } catch (err) {
        return jsonResult({ ok: false, error: toError(err) }, true);
      }
    },

    async panel_sign_out(args = {}) {
      await auth.signOut(args.email);
      return jsonResult({ ok: true, auth: auth.getStatus() });
    },

    async panel_set_download_dir(args = {}) {
      try {
        const dir = await store.setDownloadDir(args.dir);
        return jsonResult({ ok: true, downloadDir: dir });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },
  };
}
