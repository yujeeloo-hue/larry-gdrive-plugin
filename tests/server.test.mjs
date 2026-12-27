// Integration tests for the stdio JSON-RPC 2.0 MCP server (`src/server.mjs`).

import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createGDrivePluginServer } from "../src/server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("createGDrivePluginServer MCP RPC", () => {
  it("handles initialize, tools/list, resources/read, and signed-out panel_get_state", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "gdrive-srv-"));
    const sent = [];
    const srv = await createGDrivePluginServer({
      dataDir: dir,
      send: (msg) => sent.push(msg),
      env: {},
    });

    try {
      await srv.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "test" } } });
      const init = sent.pop().result;
      const manifest = JSON.parse(await fsp.readFile(path.join(ROOT, "plugin.json"), "utf8"));
      assert.equal(init.serverInfo.name, "gdrive");
      assert.equal(init.serverInfo.version, manifest.version);
      const ep = init.capabilities.extensions["online.larryagent/ui"].entrypoints[0];
      assert.equal(ep.surface, "aux_pane");
      assert.equal(ep.title, "Drive");
      assert.equal(ep.resourceUri, "ui://gdrive/pane.html");

      await srv.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const tools = sent.pop().result.tools;
      const modelTools = tools.filter((t) => !t._meta?.ui?.visibility);
      const appTools = tools.filter((t) => t._meta?.ui?.visibility?.includes("app"));
      assert.ok(modelTools.some((t) => t.name === "gdrive_list_files"));
      assert.ok(modelTools.some((t) => t.name === "gdrive_download"));
      assert.ok(modelTools.some((t) => t.name === "gdrive_upload"));
      assert.ok(appTools.some((t) => t.name === "panel_get_state"));
      assert.ok(appTools.some((t) => t.name === "panel_upload_begin"));

      await srv.handleMessage({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "ui://gdrive/pane.html" } });
      const res = sent.pop().result.contents[0];
      assert.equal(res.mimeType, "text/html;profile=mcp-app");
      assert.ok(res.text.includes("<!doctype html>"));
      assert.deepEqual(res._meta.ui.csp.resourceDomains, ["https://lh3.googleusercontent.com"]);

      await srv.handleMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "panel_get_state", arguments: {} } });
      const state = JSON.parse(sent.pop().result.content[0].text);
      assert.equal(state.mode, "signed_out");
      assert.equal(state.auth.signedIn, false);
    } finally {
      srv.dispose();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
