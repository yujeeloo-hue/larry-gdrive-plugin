// Unit tests for AuthStore, GoogleAuthManager (PKCE Loopback, credentials import, token refresh),
// and GoogleDriveClient (list, search, download/export, chunked resumable upload, mutations).

import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { GoogleAuthManager, parseGoogleCredentialsJson } from "../src/auth.mjs";
import { GoogleDriveClient, MIME_DOC, MIME_FOLDER } from "../src/driveClient.mjs";
import { AuthStore } from "../src/store.mjs";

async function makeTempDir(prefix = "gdrive-test-") {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe("parseGoogleCredentialsJson", () => {
  it("parses standard installed Desktop credentials JSON", () => {
    const parsed = parseGoogleCredentialsJson(JSON.stringify({
      installed: {
        client_id: "123456.apps.googleusercontent.com",
        client_secret: "test-secret-value",
      },
    }));
    assert.equal(parsed.clientId, "123456.apps.googleusercontent.com");
    assert.equal(parsed.clientSecret, "test-secret-value");
  });

  it("rejects empty or invalid JSON", () => {
    assert.throws(() => parseGoogleCredentialsJson(""));
    assert.throws(() => parseGoogleCredentialsJson("{bad"));
    assert.throws(() => parseGoogleCredentialsJson(JSON.stringify({ installed: {} })));
  });
});

describe("AuthStore & GoogleAuthManager", () => {
  it("persists accounts atomically and never leaks tokens in toPublic()", async () => {
    const dir = await makeTempDir();
    try {
      const store = await new AuthStore(dir).init();
      await store.upsertAccount({
        email: "alice@example.com",
        name: "Alice",
        accessToken: "secret-access-token",
        refreshToken: "secret-refresh-token",
        expiresAt: Date.now() + 3600_000,
        scopes: ["https://www.googleapis.com/auth/drive"],
      });
      const pub = store.toPublic();
      assert.equal(pub.signedIn, true);
      assert.equal(pub.account.email, "alice@example.com");
      assert.equal(JSON.stringify(pub).includes("secret-access-token"), false);
      assert.equal(JSON.stringify(pub).includes("secret-refresh-token"), false);

      const reloaded = await new AuthStore(dir).init();
      assert.equal(reloaded.isSignedIn(), true);
      assert.equal(reloaded.getAccessToken(), "secret-access-token");
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it("completes Desktop OAuth 2.0 PKCE Loopback callback end-to-end", async () => {
    const dir = await makeTempDir();
    const calls = [];
    const mockFetch = async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || "GET", body: init.body });
      if (String(url).includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({
          access_token: "tok_access_123",
          refresh_token: "tok_refresh_456",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/drive email",
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (String(url).includes("oauth2/v2/userinfo")) {
        return new Response(JSON.stringify({
          email: "demo@example.com",
          name: "Demo User",
          picture: "https://lh3.googleusercontent.com/a/demo",
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("not found", { status: 404 });
    };

    const store = await new AuthStore(dir).init();
    const auth = new GoogleAuthManager({ store, fetchImpl: mockFetch, env: {} });
    try {
      const pending = await auth.startLoopbackOAuth({
        clientId: "test-client.apps.googleusercontent.com",
        clientSecret: "test-secret",
        scopeMode: "drive",
      });
      assert.equal(pending.status, "waiting");
      assert.match(pending.authUrl, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
      const parsedAuth = new URL(pending.authUrl);
      assert.equal(parsedAuth.searchParams.get("code_challenge_method"), "S256");
      const stateParam = parsedAuth.searchParams.get("state");

      // Simulate browser redirect back to loopback server
      const cbRes = await fetch(`${pending.redirectUri}?code=authcode_xyz&state=${encodeURIComponent(stateParam)}`);
      assert.equal(cbRes.status, 200);

      const polled = auth.pollLoopbackStatus();
      assert.equal(polled.status, "completed");
      assert.equal(polled.account.email, "demo@example.com");
      assert.equal(store.isSignedIn(), true);
      assert.equal(store.data.oauthClientId, "test-client.apps.googleusercontent.com");
      assert.equal(calls.some((c) => c.url.includes("oauth2.googleapis.com/token") && String(c.body).includes("code_verifier=")), true);
    } finally {
      auth.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it("refreshes expiring access token automatically", async () => {
    const dir = await makeTempDir();
    const mockFetch = async (url) => {
      if (String(url).includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({
          access_token: "fresh_token_999",
          expires_in: 3600,
        }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };
    const store = await new AuthStore(dir).init();
    await store.setOAuthClient({ clientId: "cid-1", clientSecret: "csec-1" });
    await store.upsertAccount({
      email: "user@example.com",
      accessToken: "stale_token",
      refreshToken: "refresh_tok",
      expiresAt: Date.now() - 1000,
    });
    const auth = new GoogleAuthManager({ store, fetchImpl: mockFetch, env: {} });
    try {
      const tok = await auth.getValidAccessToken();
      assert.equal(tok, "fresh_token_999");
      assert.equal(store.getAccessToken(), "fresh_token_999");
    } finally {
      auth.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("GoogleDriveClient", () => {
  it("lists files, downloads/exports to disk, and performs chunked resumable upload", async () => {
    const dir = await makeTempDir();
    const uploadedParts = [];
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("/drive/v3/files?") && (!init.method || init.method === "GET")) {
        return new Response(JSON.stringify({
          files: [
            { id: "f1", name: "Docs Folder", mimeType: MIME_FOLDER, modifiedTime: "2026-12-26T10:00:00Z" },
            { id: "d1", name: "Roadmap", mimeType: MIME_DOC, modifiedTime: "2026-12-26T12:00:00Z", starred: true },
          ],
        }), { status: 200 });
      }
      if (u.includes("/drive/v3/files/d1?") && !u.includes("alt=media")) {
        return new Response(JSON.stringify({
          id: "d1", name: "Roadmap", mimeType: MIME_DOC, modifiedTime: "2026-12-26T12:00:00Z",
        }), { status: 200 });
      }
      if (u.includes("/drive/v3/files/d1/export")) {
        return new Response("# Roadmap\nHello Drive", { status: 200, headers: { "content-type": "text/markdown" } });
      }
      if (u.includes("/upload/drive/v3/files?uploadType=resumable")) {
        return new Response("", {
          status: 200,
          headers: { location: "https://www.googleapis.com/upload/session/abc" },
        });
      }
      if (u === "https://www.googleapis.com/upload/session/abc") {
        uploadedParts.push({ range: init.headers["content-range"] || init.headers.get?.("content-range"), len: init.body.byteLength });
        return new Response(JSON.stringify({
          id: "up_1", name: "hello.txt", mimeType: "text/plain", size: String(init.body.byteLength),
        }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };

    const store = await new AuthStore(dir).init();
    await store.upsertAccount({ email: "dev@example.com", accessToken: "tok_live", expiresAt: Date.now() + 3600_000 });
    const auth = new GoogleAuthManager({ store, fetchImpl: mockFetch, env: {} });
    const client = new GoogleDriveClient({ auth, fetchImpl: mockFetch });

    try {
      const listed = await client.listFiles({ view: "mydrive", folderId: "root" });
      assert.equal(listed.files.length, 2);
      assert.equal(listed.files[0].isFolder, true);
      assert.equal(listed.files[1].isWorkspace, true);

      const dl = await client.downloadFile("d1", { destDir: path.join(dir, "downloads"), format: "md" });
      assert.equal(dl.fileName, "Roadmap.md");
      const saved = await fsp.readFile(dl.localPath, "utf8");
      assert.equal(saved, "# Roadmap\nHello Drive");

      const sess = await client.beginResumableUpload({ name: "hello.txt", mimeType: "text/plain", size: 5, parentId: "f1" });
      const res = await client.appendUploadChunk(sess.uploadId, {
        offset: 0,
        totalSize: 5,
        dataBase64: Buffer.from("hello").toString("base64"),
        isLast: true,
      });
      assert.equal(res.done, true);
      assert.equal(res.file.id, "up_1");
      assert.equal(uploadedParts.length, 1);

      // Promise drag stream security guard rejects non-loopback URLs
      await assert.rejects(
        () => client.streamFileToUrl("d1", { uploadUrl: "https://evil.example.com/upload/x", uploadToken: "tok" }),
        /127\.0\.0\.1/,
      );
    } finally {
      auth.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it("streams a Drive export to Larry Agent loopback promise endpoint", async () => {
    const dir = await makeTempDir();
    let receivedBody = "";
    let receivedAuth = "";
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("/drive/v3/files/d1?")) {
        return new Response(JSON.stringify({ id: "d1", name: "Spec", mimeType: MIME_DOC }), { status: 200 });
      }
      if (u.includes("/drive/v3/files/d1/export")) {
        return new Response("PDF-STREAM-BYTES", { status: 200, headers: { "content-type": "application/pdf", "content-length": "16" } });
      }
      if (u === "http://127.0.0.1:45678/upload/t1") {
        receivedAuth = init.headers?.authorization || "";
        receivedBody = await new Response(init.body).text();
        return new Response('{"ok":true}', { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };

    const store = await new AuthStore(dir).init();
    await store.upsertAccount({ email: "dev@example.com", accessToken: "tok_live", expiresAt: Date.now() + 3600_000 });
    const auth = new GoogleAuthManager({ store, fetchImpl: mockFetch, env: {} });
    const client = new GoogleDriveClient({ auth, fetchImpl: mockFetch });
    try {
      const res = await client.streamFileToUrl("d1", {
        uploadUrl: "http://127.0.0.1:45678/upload/t1",
        uploadToken: "sec_tok",
        format: "pdf",
      });
      assert.equal(res.ok, true);
      assert.equal(receivedAuth, "Bearer sec_tok");
      assert.equal(receivedBody, "PDF-STREAM-BYTES");
    } finally {
      auth.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
