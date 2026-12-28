/**
 * Produce a static site using the same content compiler and bundler as the dev
 * server. Actual sources are used by default; --demo makes a Lorem-only test
 * deployment, preserving the authored name and navigation labels.
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compileContent, renderPage, ROOT, sourcesJSON } from "./compile.ts";
import { writeBrowserBundle, writeStylesBundle } from "./bundle.ts";
import { renderRegionsCSS } from "./regions-css.ts";

const pretextLicense = join(ROOT, "node_modules/@chenglou/pretext/LICENSE");
if (!existsSync(pretextLicense)) throw new Error("Run npm install to prepare Pretext before building.");
const { values } = parseArgs({ options: { demo: { type: "boolean", default: false } } });
const compiled = compileContent(ROOT, { demo: values.demo });
const dist = join(ROOT, "dist");
for (const stale of ["js", "content", "vendor", "fonts", "reset.css", "typography.css", "layout.css", "fitting.css", "regions.css"]) {
  rmSync(join(dist, stale), { recursive: true, force: true });
}
mkdirSync(join(dist, "content"), { recursive: true });
writeFileSync(join(dist, "index.html"), renderPage(ROOT, compiled));
cpSync(join(ROOT, "fonts"), join(dist, "fonts"), { recursive: true });
// The browser needs only the compiled collection, not the Markdown files.
writeFileSync(join(dist, "content", "sources.json"), sourcesJSON(compiled));
await Promise.all([
  writeBrowserBundle(dist),
  writeStylesBundle(dist, renderRegionsCSS()),
]);
cpSync(pretextLicense, join(dist, "js", "pretext.LICENSE"));
console.log(`Static site (${values.demo ? "Lorem Ipsum" : "actual sources"}): ${dist}`);
