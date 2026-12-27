// Verifies manifests, icon assets, ui/pane.html invariants, zero-dependency src modules, and absence of secret literals.
// Usage: node scripts/check-bundle.mjs

import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = process.env.PLUGIN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = async (rel) => JSON.parse(await readFile(path.join(ROOT, rel), "utf8"));

const errors = [];
const manifest = await readJson("plugin.json");
const pkg = await readJson("package.json");
const la = await readJson("la-plugin.json");
const mcp = await readJson("mcp_config.json");

/* ---------- manifests ---------- */
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version || "")) {
  errors.push(`plugin.json invalid semver version: ${manifest.version}`);
}
if (pkg.version !== manifest.version) {
  errors.push(`package.json version (${pkg.version}) does not match plugin.json version (${manifest.version})`);
}
const nodeRange = /^>=\s*(\d+)(?:\.\d+){0,2}$/.exec(String(pkg.engines?.node || "").trim());
if (!nodeRange || Number(nodeRange[1]) < 22) {
  errors.push(`package.json engines.node must require Node >=22.0.0 (got ${pkg.engines?.node})`);
}
if (!manifest.description?.trim()) errors.push("plugin.json description is empty");
if (!/^[a-z0-9_-]+$/.test(manifest.name || "")) errors.push("plugin.json name must be a slug");
if (Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length > 3) {
  errors.push("plugin.json suggestedPrompts exceeds max 3");
}
const langs = Array.isArray(manifest.languages) ? manifest.languages : [];
if (!langs.includes("en") || !langs.includes("zh")) {
  errors.push("plugin.json must declare languages en + zh");
}
for (const lang of ["en", "zh"]) {
  const entry = manifest.i18n?.[lang];
  if (!entry?.description?.trim()) errors.push(`plugin.json i18n.${lang}.description is missing`);
  const prompts = entry?.suggestedPrompts;
  if (!Array.isArray(prompts) || prompts.length === 0 || prompts.length > 3) {
    errors.push(`plugin.json i18n.${lang}.suggestedPrompts must have 1..3 entries`);
  }
}

const VALID_MODES = new Set(["resident", "on_workspace", "on_demand", "on_event", "manual"]);
if (!VALID_MODES.has(la.activation)) errors.push(`la-plugin.json invalid activation: ${la.activation}`);
if (!Array.isArray(la.permissions) || la.permissions.length > 0) {
  errors.push("la-plugin.json must not request optional permissions");
}
if (!Array.isArray(la.events) || !la.events.includes("app.environment_changed")) {
  errors.push("la-plugin.json must subscribe to app.environment_changed");
}
if (Array.isArray(la.secrets) && la.secrets.length > 0) errors.push("la-plugin.json must not declare secrets");
if (Array.isArray(la.settings) && la.settings.length > 0) errors.push("la-plugin.json must not declare settings");

/* ---------- mcp server ---------- */
const mainSrv = mcp.mcpServers?.main;
if (!mainSrv || mainSrv.command !== "node" || !String(mainSrv.args?.[0] || "").includes("src/server.mjs")) {
  errors.push("mcp_config.json main server must invoke node ${PLUGIN_ROOT}/src/server.mjs");
}
const placeholders = new Set(
  [...JSON.stringify(mcp).matchAll(/\$\{([A-Z_][A-Z0-9_]*)\}/g)].map((m) => m[1]),
);
for (const name of placeholders) {
  if (name !== "PLUGIN_ROOT" && name !== "PLUGIN_DATA") {
    errors.push(`mcp_config.json references unexpected placeholder \${${name}}`);
  }
}

/* ---------- required files ---------- */
const requiredFiles = [
  "plugin.json",
  "la-plugin.json",
  "mcp_config.json",
  "package.json",
  "src/server.mjs",
  "src/host.mjs",
  "src/logger.mjs",
  "src/store.mjs",
  "src/auth.mjs",
  "src/driveClient.mjs",
  "src/panelService.mjs",
  "src/tools.mjs",
  "ui/pane.html",
  "assets/logo.svg",
  "assets/dock-icon-color.svg",
  "assets/dock-icon-glass-dark.svg",
  "assets/dock-icon-glass-light.svg",
];
for (const rel of requiredFiles) {
  try {
    const s = await stat(path.join(ROOT, rel));
    if (!s.size) errors.push(`${rel} is empty`);
  } catch {
    errors.push(`missing required file: ${rel}`);
  }
}

/* ---------- icons ---------- */
const logoSvg = await readFile(path.join(ROOT, "assets/logo.svg"), "utf8");
if (Buffer.byteLength(logoSvg, "utf8") > 512 * 1024) errors.push("assets/logo.svg exceeds 512 KiB");
if (!/viewBox="0 0 (?:192 192|256 256)"/.test(logoSvg)) errors.push("assets/logo.svg must have square viewBox");
if (/\brx=/.test(logoSvg)) errors.push("assets/logo.svg must not have rounded-box frame (rx=)");

if (
  la.dockIcon?.glass?.dark !== "assets/dock-icon-glass-dark.svg" ||
  la.dockIcon?.glass?.light !== "assets/dock-icon-glass-light.svg" ||
  la.dockIcon?.color !== "assets/dock-icon-color.svg"
) {
  errors.push("la-plugin.json dockIcon must declare glass.dark, glass.light and color paths");
}
for (const dockRel of ["assets/dock-icon-color.svg", "assets/dock-icon-glass-dark.svg", "assets/dock-icon-glass-light.svg"]) {
  const s = await readFile(path.join(ROOT, dockRel), "utf8");
  if (Buffer.byteLength(s, "utf8") > 512 * 1024) errors.push(`${dockRel} exceeds 512 KiB`);
  if (!/viewBox="0 0 24 24"/.test(s)) errors.push(`${dockRel} must use viewBox 0 0 24 24`);
  if (/\brx=/.test(s)) errors.push(`${dockRel} must be frameless (no rx= outer tile)`);
}

/* ---------- zero-dependency src modules ---------- */
const srcFiles = (await readdir(path.join(ROOT, "src"))).filter((f) => f.endsWith(".mjs"));
for (const f of srcFiles) {
  const code = await readFile(path.join(ROOT, "src", f), "utf8");
  for (const m of code.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
    const spec = m[1];
    if (!spec.startsWith("node:") && !spec.startsWith(".")) {
      errors.push(`src/${f} imports non-builtin module: ${spec}`);
    }
  }
}

/* ---------- pane invariants ---------- */
const ui = await readFile(path.join(ROOT, "ui", "pane.html"), "utf8");
if (Buffer.byteLength(ui, "utf8") > 10 * 1024 * 1024) errors.push("ui/pane.html exceeds 10 MiB MCP App limit");
if (/<(?:script|link|img)[^>]*(?:src|href)=["']https?:/i.test(ui)) {
  errors.push("ui/pane.html references an external CDN/HTTP resource");
}

const scriptMatch = ui.match(/<script>([\s\S]*?)<\/script>/);
if (!scriptMatch) {
  errors.push("ui/pane.html missing <script> block");
} else {
  const js = scriptMatch[1];
  try {
    new vm.Script(js, { filename: "ui/pane.html" });
  } catch (err) {
    errors.push(`ui/pane.html JS syntax error: ${err instanceof Error ? err.message : String(err)}`);
  }

  const zhSrc = /const STR = \{[\s\S]*?zh:\s*(\{[\s\S]*?\n\s*\}),[\s\S]*?\n\s*\};/.exec(js);
  const enSrc = /const STR = \{[\s\S]*?en:\s*(\{[\s\S]*?\n\s*\})\s*\n\s*\};/.exec(js);
  if (!zhSrc || !enSrc) {
    errors.push("ui/pane.html missing STR.zh / STR.en dictionaries");
  } else {
    const zhKeys = Object.keys(new Function(`return (${zhSrc[1]});`)());
    const enKeys = Object.keys(new Function(`return (${enSrc[1]});`)());
    for (const k of zhKeys) if (!enKeys.includes(k)) errors.push(`ui/pane.html missing EN key: ${k}`);
    for (const k of enKeys) if (!zhKeys.includes(k)) errors.push(`ui/pane.html missing ZH key: ${k}`);
    for (const m of js.matchAll(/\bt\(\s*'([a-z0-9_.]+)'/g)) {
      const key = m[1];
      if (key.endsWith(".")) continue;
      if (!zhKeys.includes(key) && !enKeys.includes(key)) errors.push(`ui/pane.html missing t() key: ${key}`);
    }
    const strEnd = js.indexOf("};", js.indexOf("const STR = {"));
    const afterDict = js.slice(strEnd + 2);
    if (/[\u4e00-\u9fff]/.test(afterDict)) {
      errors.push("ui/pane.html contains hardcoded CJK outside STR dictionary");
    }
  }
}

/* ---------- secret scan ---------- */
const secretPatterns = [
  /\bGOCSPX-[A-Za-z0-9_-]{12,}\b/,
  /\bya29\.[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\/Users\/[A-Za-z0-9_.-]+\//,
];
const scanList = ["plugin.json", "la-plugin.json", "mcp_config.json", "ui/pane.html", ...srcFiles.map((f) => `src/${f}`)];
for (const rel of scanList) {
  const txt = await readFile(path.join(ROOT, rel), "utf8");
  for (const re of secretPatterns) {
    if (re.test(txt)) errors.push(`possible secret literal in ${rel} (${re})`);
  }
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(
  `bundle check OK (v${manifest.version}, ${srcFiles.length} src modules, ui/pane.html ${(Buffer.byteLength(ui, "utf8") / 1024).toFixed(1)} KiB)`,
);
