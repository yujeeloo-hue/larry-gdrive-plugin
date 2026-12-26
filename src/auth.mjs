// Google OAuth 2.0 Desktop PKCE Loopback authentication manager.
// Supports:
//   1. Desktop OAuth 2.0 + PKCE (S256) with ephemeral 127.0.0.1 loopback callback
//   2. Importing Google Cloud credentials.json (installed / web client config)
//   3. Direct Access Token sign-in (validated against Google userinfo)
//   4. Automatic access_token refresh via refresh_token + multi-account switching
// No OAuth client credentials or user tokens are bundled in this plugin.

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const AUTH_BASE = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
const LOOPBACK_TTL_MS = 10 * 60 * 1000; // 10 minutes

const SCOPE_MAP = {
  drive: [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
  ],
  "drive.file": [
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
  ],
};

function base64Url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function createPkcePair() {
  const verifier = base64Url(randomBytes(32));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function parseGoogleCredentialsJson(raw) {
  const text = String(raw || "").trim();
  if (!text) throw new Error("Credentials JSON is empty.");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON format. Paste the contents of Google Cloud credentials.json.");
  }
  const block = parsed?.installed || parsed?.web || parsed;
  const clientId = String(block?.client_id || block?.clientId || "").trim();
  const clientSecret = String(block?.client_secret || block?.clientSecret || "").trim();
  if (!clientId) {
    throw new Error("Missing client_id in credentials JSON.");
  }
  return { clientId, clientSecret };
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  }[c]));
}

function callbackHtml({ ok, title, detail }) {
  const color = ok ? "#0b57d0" : "#b3261e";
  const badge = ok ? "✓" : "!";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · Larry Agent</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafd;color:#1f1f1f;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  .card{width:400px;max-width:90vw;background:#fff;border:1px solid #e0e3eb;border-radius:18px;padding:28px 24px;text-align:center;box-shadow:0 6px 24px rgba(15,23,42,.08)}
  .dot{width:44px;height:44px;margin:0 auto 14px;border-radius:999px;background:${color};color:#fff;font-size:22px;font-weight:700;display:flex;align-items:center;justify-content:center}
  h1{margin:0 0 8px;font-size:18px}
  p{margin:0;color:#444746;font-size:13px}
</style></head>
<body><div class="card"><div class="dot">${badge}</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></div></body></html>`;
}

export class GoogleAuthManager {
  constructor({
    store,
    logger = null,
    fetchImpl = globalThis.fetch,
    env = process.env,
    onAuthChanged = null,
  }) {
    this.store = store;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.env = env;
    this.onAuthChanged = onAuthChanged;

    this.pending = null; // { status, state, verifier, redirectUri, authUrl, scopeMode, clientId, clientSecret, server, timer, error, account }
    this._refreshPromise = null;
  }

  resolveClientConfig(overrideClientId, overrideClientSecret) {
    const clientId = String(
      overrideClientId ??
      this.store.data.oauthClientId ??
      this.env.GOOGLE_OAUTH_CLIENT_ID ??
      "",
    ).trim();
    const clientSecret = String(
      overrideClientSecret ??
      this.store.data.oauthClientSecret ??
      this.env.GOOGLE_OAUTH_CLIENT_SECRET ??
      "",
    ).trim();
    return { clientId, clientSecret };
  }

  getStatus() {
    const pub = this.store.toPublic();
    const resolved = this.resolveClientConfig();
    return {
      ...pub,
      hasClientId: Boolean(resolved.clientId),
      hasClientSecret: Boolean(resolved.clientSecret),
      envClientConfigured: Boolean(this.env.GOOGLE_OAUTH_CLIENT_ID),
      pendingOAuth: this.getPendingSummary(),
    };
  }

  getPendingSummary() {
    if (!this.pending) return null;
    return {
      status: this.pending.status, // "waiting" | "completed" | "error"
      authUrl: this.pending.authUrl,
      redirectUri: this.pending.redirectUri,
      scopeMode: this.pending.scopeMode,
      error: this.pending.error || null,
      account: this.pending.account || null,
    };
  }

  async importCredentialsJson(rawJson) {
    const { clientId, clientSecret } = parseGoogleCredentialsJson(rawJson);
    await this.store.setOAuthClient({ clientId, clientSecret });
    if (clientSecret) this.logger?.addSecret(clientSecret);
    return this.getStatus();
  }

  async saveOAuthClient({ clientId, clientSecret, scopeMode }) {
    const cleanId = String(clientId || "").trim();
    const cleanSecret = clientSecret !== undefined ? String(clientSecret || "").trim() : undefined;
    if (!cleanId) throw new Error("Google OAuth Client ID is required.");
    await this.store.setOAuthClient({
      clientId: cleanId,
      ...(cleanSecret !== undefined ? { clientSecret: cleanSecret } : {}),
      ...(scopeMode ? { scopeMode } : {}),
    });
    if (cleanSecret) this.logger?.addSecret(cleanSecret);
    return this.getStatus();
  }

  async startLoopbackOAuth({ clientId, clientSecret, scopeMode } = {}) {
    this.cancelLoopbackOAuth();

    const mode = scopeMode === "drive.file" ? "drive.file" : "drive";
    const resolved = this.resolveClientConfig(
      clientId !== undefined && String(clientId).trim() ? clientId : undefined,
      clientSecret !== undefined && String(clientSecret).trim() ? clientSecret : undefined,
    );
    if (!resolved.clientId) {
      throw new Error("NO_CLIENT_ID");
    }
    if (resolved.clientSecret) this.logger?.addSecret(resolved.clientSecret);

    const { verifier, challenge } = createPkcePair();
    const oauthState = randomBytes(24).toString("hex");
    const scopes = SCOPE_MAP[mode] || SCOPE_MAP.drive;

    const server = createServer((req, res) => {
      void this._handleLoopbackRequest(req, res);
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const redirectUri = `http://127.0.0.1:${port}/oauth2/callback`;

    const params = new URLSearchParams({
      client_id: resolved.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes.join(" "),
      state: oauthState,
      code_challenge: challenge,
      code_challenge_method: "S256",
      access_type: "offline",
      include_granted_scopes: "true",
      prompt: "consent select_account",
    });
    const authUrl = `${AUTH_BASE}?${params.toString()}`;

    const timer = setTimeout(() => {
      if (this.pending && this.pending.status === "waiting") {
        this.pending.status = "error";
        this.pending.error = "OAuth login timed out after 10 minutes.";
        this._closeServer(this.pending.server);
        this.pending.server = null;
      }
    }, LOOPBACK_TTL_MS);
    timer.unref?.();

    this.pending = {
      status: "waiting",
      state: oauthState,
      verifier,
      redirectUri,
      authUrl,
      scopeMode: mode,
      clientId: resolved.clientId,
      clientSecret: resolved.clientSecret,
      server,
      timer,
      error: null,
      account: null,
    };

    this.logger?.info("auth.oauth_started", { scopeMode: mode, redirectUri });
    return this.getPendingSummary();
  }

  async _handleLoopbackRequest(req, res) {
    const pending = this.pending;
    if (!pending) {
      res.writeHead(410, { "content-type": "text/plain; charset=utf-8" });
      res.end("OAuth session expired.");
      return;
    }

    let url;
    try {
      url = new URL(req.url || "/", pending.redirectUri);
    } catch {
      res.writeHead(400);
      res.end("Bad request");
      return;
    }

    if (url.pathname !== "/oauth2/callback") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const errParam = url.searchParams.get("error");
    const errDesc = url.searchParams.get("error_description");
    const returnedState = url.searchParams.get("state");
    const code = url.searchParams.get("code");

    const finishHtml = (statusCode, ok, title, detail) => {
      const body = callbackHtml({ ok, title, detail });
      res.writeHead(statusCode, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(body);
    };

    if (errParam) {
      const msg = errDesc ? `${errParam}: ${errDesc}` : errParam;
      pending.status = "error";
      pending.error = msg;
      finishHtml(400, false, "Authorization cancelled", msg);
      this._shutdownPendingServer();
      return;
    }

    if (!returnedState || returnedState !== pending.state || !code) {
      pending.status = "error";
      pending.error = "Invalid OAuth state or missing authorization code.";
      finishHtml(400, false, "Authorization failed", pending.error);
      this._shutdownPendingServer();
      return;
    }

    try {
      const body = new URLSearchParams({
        code,
        client_id: pending.clientId,
        redirect_uri: pending.redirectUri,
        grant_type: "authorization_code",
        code_verifier: pending.verifier,
      });
      if (pending.clientSecret) {
        body.set("client_secret", pending.clientSecret);
      }

      const tokenRes = await this.fetchImpl(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      const tokenJson = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenJson.access_token) {
        const msg = tokenJson.error_description || tokenJson.error || `Token exchange failed (HTTP ${tokenRes.status})`;
        throw new Error(msg);
      }

      this.logger?.addSecret(tokenJson.access_token);
      if (tokenJson.refresh_token) this.logger?.addSecret(tokenJson.refresh_token);

      const profile = await this.fetchUserProfile(tokenJson.access_token);
      const scopes = String(tokenJson.scope || "").split(/\s+/).filter(Boolean);
      const expiresAt = tokenJson.expires_in ? Date.now() + Number(tokenJson.expires_in) * 1000 : 0;

      // Persist OAuth client config only after Google accepted it.
      await this.store.setOAuthClient({
        clientId: pending.clientId,
        clientSecret: pending.clientSecret,
        scopeMode: pending.scopeMode,
      });

      const account = await this.store.upsertAccount({
        email: profile.email,
        name: profile.name,
        picture: profile.picture,
        method: "oauth_pkce",
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token || "",
        expiresAt,
        scopes,
      });

      pending.status = "completed";
      pending.account = account;
      this.onAuthChanged?.();
      this.logger?.info("auth.oauth_completed", { email: account.email });

      finishHtml(
        200,
        true,
        "Connected to Google Drive",
        `Signed in as ${account.email}. You can close this tab and return to Larry Agent.`,
      );
      this._shutdownPendingServer();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pending.status = "error";
      pending.error = msg;
      this.logger?.warn("auth.oauth_failed", { error: msg });
      finishHtml(500, false, "Authorization failed", msg);
      this._shutdownPendingServer();
    }
  }

  _closeServer(server) {
    if (!server) return;
    try {
      server.close();
      server.closeAllConnections?.();
    } catch {
      // ignore close errors
    }
  }

  _shutdownPendingServer() {
    if (!this.pending) return;
    if (this.pending.timer) {
      clearTimeout(this.pending.timer);
      this.pending.timer = null;
    }
    this._closeServer(this.pending.server);
    this.pending.server = null;
  }

  cancelLoopbackOAuth() {
    this._shutdownPendingServer();
    this.pending = null;
  }

  pollLoopbackStatus() {
    const summary = this.getPendingSummary();
    if (!summary) return { status: "idle", signedIn: this.store.isSignedIn(), account: this.store.toPublic().account };
    if (summary.status === "completed") {
      const account = summary.account;
      this.pending = null;
      return { status: "completed", signedIn: true, account };
    }
    if (summary.status === "error") {
      const error = summary.error;
      this.pending = null;
      return { status: "error", signedIn: this.store.isSignedIn(), error };
    }
    return { status: "waiting", signedIn: this.store.isSignedIn(), pendingOAuth: summary };
  }

  async fetchUserProfile(accessToken) {
    const res = await this.fetchImpl(USERINFO_URL, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.email) {
      const msg = json?.error?.message || `Failed to verify Google account (HTTP ${res.status})`;
      throw new Error(msg);
    }
    return {
      email: String(json.email).trim().toLowerCase(),
      name: String(json.name || json.email.split("@")[0]),
      picture: String(json.picture || ""),
    };
  }

  async signInWithAccessToken(rawToken) {
    const token = String(rawToken || "").trim().replace(/^Bearer\s+/i, "");
    if (!token) throw new Error("Access token is required.");
    this.logger?.addSecret(token);
    const profile = await this.fetchUserProfile(token);
    const account = await this.store.upsertAccount({
      email: profile.email,
      name: profile.name,
      picture: profile.picture,
      method: "access_token",
      accessToken: token,
      refreshToken: "",
      expiresAt: Date.now() + 55 * 60 * 1000,
      scopes: [],
    });
    this.onAuthChanged?.();
    this.logger?.info("auth.token_signed_in", { email: account.email });
    return account;
  }

  async getValidAccessToken({ forceRefresh = false } = {}) {
    const acct = this.store.getActiveAccount();
    if (!acct) throw new Error("Not signed in to Google Drive.");
    const soonExpiring = acct.expiresAt > 0 && acct.expiresAt - Date.now() < 120_000;
    if (!forceRefresh && acct.accessToken && !soonExpiring) {
      return acct.accessToken;
    }
    if (!acct.refreshToken) {
      if (!forceRefresh && acct.accessToken) return acct.accessToken;
      throw new Error("Google access token expired and no refresh token is stored. Please sign in again.");
    }
    return this.refreshActiveToken();
  }

  async refreshActiveToken() {
    if (this._refreshPromise) return this._refreshPromise;
    this._refreshPromise = this._doRefresh().finally(() => {
      this._refreshPromise = null;
    });
    return this._refreshPromise;
  }

  async _doRefresh() {
    const acct = this.store.getActiveAccount();
    if (!acct?.refreshToken) throw new Error("No refresh token available.");
    const { clientId, clientSecret } = this.resolveClientConfig();
    if (!clientId) throw new Error("Missing Google OAuth Client ID for token refresh.");

    const body = new URLSearchParams({
      client_id: clientId,
      refresh_token: acct.refreshToken,
      grant_type: "refresh_token",
    });
    if (clientSecret) body.set("client_secret", clientSecret);

    const res = await this.fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) {
      const msg = json.error_description || json.error || `Token refresh failed (HTTP ${res.status})`;
      throw new Error(msg);
    }

    this.logger?.addSecret(json.access_token);
    const expiresAt = json.expires_in ? Date.now() + Number(json.expires_in) * 1000 : Date.now() + 3500_000;
    const scopes = json.scope ? String(json.scope).split(/\s+/).filter(Boolean) : undefined;
    await this.store.updateActiveTokens({
      accessToken: json.access_token,
      refreshToken: json.refresh_token || undefined,
      expiresAt,
      scopes,
    });
    this.onAuthChanged?.();
    return json.access_token;
  }

  async switchAccount(email) {
    const acct = await this.store.switchAccount(email);
    this.onAuthChanged?.();
    return acct;
  }

  async signOut(email) {
    this.cancelLoopbackOAuth();
    if (email) await this.store.removeAccount(email);
    else await this.store.removeAccount();
    this.onAuthChanged?.();
  }

  dispose() {
    this.cancelLoopbackOAuth();
  }
}
