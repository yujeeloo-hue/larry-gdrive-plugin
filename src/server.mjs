// Larry Agent Google Drive Plugin — Stdio JSON-RPC 2.0 MCP server (zero external deps).
// Exposes:
//   - Third Pane MCP App (`ui://gdrive/pane.html`, `aux_pane`, `online.larryagent/ui`)
//   - Model-visible Google Drive tools (`gdrive_*`)
//   - App-only panel tools (`panel_*`) used by ui/pane.html
// No accounts, tokens, client ids or secrets are bundled; credentials live only under ${PLUGIN_DATA} (0600).

import { readFileSync, realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { GoogleAuthManager } from "./auth.mjs";
import { GoogleDriveClient } from "./driveClient.mjs";
import { HostRpcClient } from "./host.mjs";
import { Logger } from "./logger.mjs";
import { PanelService } from "./panelService.mjs";
import { AuthStore } from "./store.mjs";
import { ALL_TOOLS, createToolHandlers } from "./tools.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(HERE, "..");
const UI_URI = "ui://gdrive/pane.html";
const PLUGIN_VERSION = JSON.parse(readFileSync(path.join(HERE, "..", "plugin.json"), "utf8")).version;
// Pure remote origins allowed for Google profile avatars inside the strict MCP App CSP.
const UI_CSP_RESOURCE_DOMAINS = ["https://lh3.googleusercontent.com"];

function parseLanguage(language, locale) {
  const s = String(language || locale || "").toLowerCase();
  if (s.startsWith("en")) return "en";
  if (s.startsWith("zh")) return "zh";
  return "zh";
}

export async function createGDrivePluginServer({
  pluginRoot = DEFAULT_PLUGIN_ROOT,
  dataDir = process.env.PLUGIN_DATA || path.join(pluginRoot, ".data"),
  uiFile = path.join(pluginRoot, "ui", "pane.html"),
  send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`),
  hostRpc = new HostRpcClient(),
  fetchImpl = globalThis.fetch,
  env = process.env,
} = {}) {
  const logger = new Logger({
    rpc: hostRpc,
    secrets: [env.LARRY_PLUGIN_TOKEN, env.GOOGLE_OAUTH_CLIENT_SECRET],
    mirrorStderr: env.GDRIVE_PLUGIN_LOG_STDERR === "1",
  });

  let lang = parseLanguage(env.LARRY_LANGUAGE, env.LARRY_LOCALE);

  const store = await new AuthStore(dataDir).init();
  for (const s of store.getSecrets()) logger.addSecret(s);

  const auth = new GoogleAuthManager({
    store,
    logger,
    fetchImpl,
    env,
    onAuthChanged: () => {
      for (const s of store.getSecrets()) logger.addSecret(s);
    },
  });

  const client = new GoogleDriveClient({ auth, fetchImpl, logger });
  const panel = new PanelService({ auth, client, store, logger });
  const handlers = createToolHandlers({ auth, client, store, panel, logger });

  let uiCache = null;
  let uiMtime = -1;
  async function readUiHtml() {
    const s = await stat(uiFile);
    if (uiCache === null || s.mtimeMs !== uiMtime) {
      uiCache = await readFile(uiFile, "utf8");
      uiMtime = s.mtimeMs;
    }
    return uiCache;
  }

  function bootstrapAsync() {
    if (hostRpc.isAvailable()) {
      void hostRpc.getEnvironment().then((info) => {
        if (info && (info.language || info.locale)) {
          lang = parseLanguage(info.language, info.locale);
        }
      });
    }
  }

  async function handleNotification(method, params) {
    if (method === "notifications/larry/event") {
      const topic = params?.topic || params?.event || params?.type;
      if (topic === "app.environment_changed") {
        const payload = params?.payload || params?.data || params || {};
        if (payload.language || payload.locale) {
          lang = parseLanguage(payload.language, payload.locale);
        }
        logger.debug("event.env_changed", { lang, theme: payload.theme || null });
      }
    }
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    const { id, method, params = {} } = msg;

    if (id == null) {
      await handleNotification(method, params);
      return;
    }

    const ok = (result) => send({ jsonrpc: "2.0", id, result });
    const fail = (code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

    try {
      switch (method) {
        case "initialize": {
          logger.info("rpc.initialize", { client: params?.clientInfo?.name || null });
          const uiExt = {
            entrypoints: [
              {
                id: "pane",
                title: "Drive",
                surface: "aux_pane",
                toolName: "panel_get_state",
                resourceUri: UI_URI,
                scrollable: false,
                hideFloatingComposer: false,
              },
            ],
          };
          ok({
            protocolVersion: "2025-06-18",
            capabilities: {
              tools: {},
              resources: {},
              extensions: {
                "online.larryagent/ui": uiExt,
                "com.google.antigravity/ui": uiExt,
              },
            },
            serverInfo: { name: "gdrive", version: PLUGIN_VERSION },
          });
          bootstrapAsync();
          return;
        }

        case "ping":
          return ok({});

        case "tools/list":
          return ok({ tools: ALL_TOOLS });

        case "resources/list":
        case "resources/templates/list":
          return ok({
            resources: [
              {
                uri: UI_URI,
                name: "Drive Pane",
                mimeType: "text/html;profile=mcp-app",
                description: "Google Drive Third Pane for browsing, uploading, downloading, and managing Drive files in Larry Agent.",
              },
            ],
          });

        case "resources/read": {
          if (params?.uri !== UI_URI) {
            return fail(-32002, `Unknown resource: ${params?.uri}`);
          }
          const text = await readUiHtml();
          return ok({
            contents: [
              {
                uri: UI_URI,
                mimeType: "text/html;profile=mcp-app",
                text,
                _meta: {
                  ui: {
                    csp: {
                      resourceDomains: UI_CSP_RESOURCE_DOMAINS,
                    },
                  },
                },
              },
            ],
          });
        }

        case "tools/call": {
          const name = String(params?.name || "");
          const handler = handlers[name];
          if (!handler) {
            return fail(-32602, `Unknown tool: ${name}`);
          }
          const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};
          const result = await handler(args);
          return ok(result);
        }

        default:
          return fail(-32601, `Method not found: ${method}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn("rpc.error", { method, error: message });
      if (method === "tools/call") {
        return ok({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: message }) }] });
      }
      return fail(-32603, message);
    }
  }

  function dispose() {
    auth.dispose();
  }

  return { handleMessage, dispose, store, auth, client, panel, logger };
}

function resolveEntry(value) {
  if (!value) return "";
  const abs = path.resolve(value);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

const isMain = Boolean(process.argv[1]) && resolveEntry(process.argv[1]) === resolveEntry(fileURLToPath(import.meta.url));
if (isMain) {
  const srv = await createGDrivePluginServer();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    void srv.handleMessage(msg);
  });

  const shutdown = () => {
    srv.dispose();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  rl.on("close", shutdown);
}
