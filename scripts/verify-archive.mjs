// Verifies the packed archive through Larry Agent's own bundle loader (`manifest.ts`).
// Usage: LARRY_AGENT_REPO=/path/to/LarryAgent node scripts/verify-archive.mjs

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.env.PLUGIN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestJson = JSON.parse(await fsp.readFile(path.join(ROOT, "plugin.json"), "utf8"));
const slug = manifestJson.name || "gdrive";
const version = manifestJson.version;
if (!version) throw new Error("plugin.json missing version");
const ZIP = path.resolve(process.env.PLUGIN_ARCHIVE || path.join(ROOT, "dist", `${slug}-${version}.zip`));
const HOST = process.env.LARRY_AGENT_REPO || path.resolve(ROOT, "..", "LarryAgent");

let bad = 0;
const ok = (c, m) => { console.log(`${c ? "ok  " : "FAIL"}  ${m}`); if (!c) bad++; };
const hostImport = (rel) => import(new URL(`file:///${path.join(HOST, rel).split(path.sep).join("/")}`).href);

const AdmZip = (await hostImport("node_modules/adm-zip/adm-zip.js")).default;
const zip = new AdmZip(ZIP);
const names = zip.getEntries().map((e) => e.entryName);
console.log(`archive entries: ${names.length}`);

const badNames = names.filter((n) => n.includes("\\") || n.startsWith("/") || n.includes("..") || n.includes("/./"));
ok(badNames.length === 0, `all entry names are safe POSIX paths`);
ok(names.every((n) => n.startsWith(`${slug}/`)), `all entries live under single folder ${slug}/`);
ok(names.includes(`${slug}/plugin.json`), `archive contains ${slug}/plugin.json`);
ok(!names.some((n) => n.startsWith(`${slug}/tests/`) || n.startsWith(`${slug}/demos/`) || n.startsWith(`${slug}/scripts/`)), "archive excludes tests/demos/scripts");
ok(!names.some((n) => /(?:^|\/)(?:\.env|auth\.json|\.gitignore)/.test(n)), "archive contains no local state files");

const sizeMiB = fs.statSync(ZIP).size / (1024 * 1024);
ok(sizeMiB < 100, `archive ${(sizeMiB * 1024).toFixed(1)} KiB < 100 MiB`);

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "gdrive-bundle-verify-"));
zip.extractAllTo(tmp, true);
const root = path.join(tmp, slug);

const esbuild = (await hostImport("node_modules/esbuild/lib/main.js")).default;
const outDir = path.join(tmp, "__compiled");
for (const [src, out] of [
  ["src/plugins/manifest.ts", "manifest.mjs"],
  ["src/plugins/jsonc.ts", "jsonc.mjs"],
  ["src/plugins/language.ts", "language.mjs"],
]) {
  await esbuild.build({
    entryPoints: [path.join(HOST, src)],
    outfile: path.join(outDir, out),
    bundle: true,
    format: "esm",
    platform: "node",
    external: ["../i18n/t.js", "../i18n/messages.js", "../i18n/messages.ja.js", "../i18n/messages.zh-TW.js"],
    logLevel: "silent",
  });
}

const i18nStub = `
export function normalizeUiLanguage(x){ const s=String(x||"").toLowerCase(); return s.startsWith("zh")?"zh":"en"; }
export function t(k){ return k; }
export function uiMessages(){ return {}; }
`;
await fsp.writeFile(path.join(outDir, "i18n-stub.mjs"), i18nStub);
for (const f of ["language.mjs", "manifest.mjs"]) {
  let code = await fsp.readFile(path.join(outDir, f), "utf8");
  code = code
    .replaceAll('from "../i18n/t.js"', 'from "./i18n-stub.mjs"')
    .replaceAll('from "./messages.js"', 'from "./i18n-stub.mjs"')
    .replaceAll('from "./messages.ja.js"', 'from "./i18n-stub.mjs"')
    .replaceAll('from "./messages.zh-TW.js"', 'from "./i18n-stub.mjs"');
  await fsp.writeFile(path.join(outDir, f), code);
}

const { loadPluginBundle } = await import(new URL(`file:///${path.join(outDir, "manifest.mjs").split(path.sep).join("/")}`).href);
const bundle = await loadPluginBundle(root);

ok(bundle.manifest.name === slug, `manifest.name = ${bundle.manifest.name}`);
ok(bundle.manifest.version === version, `manifest.version = ${bundle.manifest.version}`);
ok(bundle.manifest.languages?.includes("en") && bundle.manifest.languages?.includes("zh"), `manifest.languages = ${JSON.stringify(bundle.manifest.languages)}`);
ok(bundle.requiredSecrets.length === 0, `requiredSecrets empty`);
ok(bundle.settings.length === 0, `settings empty`);
ok(bundle.extension.activation === "on_demand", `activation = ${bundle.extension.activation}`);
ok((bundle.extension.permissions ?? []).length === 0, `permissions empty`);
ok(bundle.extension.events?.includes("app.environment_changed"), `events includes app.environment_changed`);
ok(bundle.mcpServers.length === 1 && bundle.mcpServers[0].key === "main", `mcp server key = main`);
ok(bundle.mcpServers[0].transport?.type === "stdio", "mcp transport is stdio");
ok(!!bundle.logoDataUri && bundle.logoDataUri.startsWith("data:image/svg+xml"), "logo resolved to SVG data URI");
ok(!!bundle.dockIcon?.color && !!bundle.dockIcon?.glass?.dark && !!bundle.dockIcon?.glass?.light, "dockIcon resolved (glass dark/light + color)");

const diskFiles = [];
async function walk(dir, rel) {
  for (const e of await fsp.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(dir, r); else diskFiles.push(`${slug}/${r}`);
  }
}
await walk(root, "");
ok(JSON.stringify(diskFiles.sort()) === JSON.stringify([...names].sort()), "zip entries match extracted files exactly");

await fsp.rm(tmp, { recursive: true, force: true });
console.log(`\n${bad ? bad + " FAILURE(S)" : "archive verified"}`);
process.exit(bad ? 1 : 0);
