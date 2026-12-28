// Static & UI-invariant tests for ui/pane.html and icon assets.

import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("ui/pane.html invariants", () => {
  it("parses cleanly, has zh/en parity, brands as Drive, and omits summarize action", async () => {
    const html = await fsp.readFile(path.join(ROOT, "ui", "pane.html"), "utf8");
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(m, "missing script block");
    const js = m[1];
    new vm.Script(js, { filename: "ui/pane.html" });

    const zhSrc = /const STR = \{[\s\S]*?zh:\s*(\{[\s\S]*?\n\s*\}),[\s\S]*?\n\s*\};/.exec(js);
    const enSrc = /const STR = \{[\s\S]*?en:\s*(\{[\s\S]*?\n\s*\})\s*\n\s*\};/.exec(js);
    assert.ok(zhSrc && enSrc, "STR dictionaries present");
    const zh = new Function(`return (${zhSrc[1]});`)();
    const en = new Function(`return (${enSrc[1]});`)();

    assert.equal(zh.brand, "Drive");
    assert.equal(en.brand, "Drive");
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());

    assert.equal(/ask larry to summarize/i.test(html), false, "must not contain Ask Larry to summarize");
    assert.equal(/让\s*Larry\s*总结/.test(html), false, "must not contain 让 Larry 总结");
    assert.equal(/<(?:script|link|img)[^>]*(?:src|href)=["']https?:/i.test(html), false, "no external CDN/img URLs");
    assert.ok(html.includes('draggable="true"'), "rows/cards should be draggable");
    assert.ok(html.includes("ui/start-promise-drag"), "supports OS lazy file-promise drag");
    assert.ok(html.includes("ui/register-drag-context"), "supports drag-to-composer context");
    assert.ok(html.includes("@container gd-list"), "uses container queries for responsive list columns");
    assert.ok(html.includes("function fmtDateTime("), "formats full date and time for modified column");
    assert.ok(html.includes('class="col-muted col-modified"'), "modified column has dedicated responsive class");
  });

  it("ships frameless Google Drive 2026 SVG assets", async () => {
    for (const rel of [
      "assets/logo.svg",
      "assets/dock-icon-color.svg",
      "assets/dock-icon-glass-dark.svg",
      "assets/dock-icon-glass-light.svg",
    ]) {
      const svg = await fsp.readFile(path.join(ROOT, rel), "utf8");
      assert.equal(/\brx=/.test(svg), false, `${rel} must be frameless`);
    }
    const logo = await fsp.readFile(path.join(ROOT, "assets/logo.svg"), "utf8");
    assert.ok(logo.includes("#0ebc5f") && logo.includes("#3186ff") && logo.includes("#ffe921"), "uses 2026 official gradients");
  });
});
