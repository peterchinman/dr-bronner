/**
 * Compile the Markdown source collection and render the copy-free HTML template.
 *
 * content/sources/*.md holds one source text per file; the file name is its ID.
 * Front matter declares tags. content/manifest.json declares the tag vocabulary
 * and the tags each region accepts. A source is eligible for a region when it
 * carries any of that region's tags. The first eligible source by ID that is not
 * already another region's default becomes the region's default (regular texts
 * before compact variants): the passage
 * the server and static build render for readers without JavaScript.
 *
 * content/demo holds Lorem Ipsum test texts. Demo mode uses only those texts,
 * plus the authored name. Source mode uses only content/sources. HTML defaults
 * and the browser's candidate collection always use the same selected mode.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as parseYAML } from "yaml";
import { insertSoftHyphens } from "./hyphenate.ts";
import { renderStructure } from "./page.ts";
import { singleLineRegions } from "../src/regions.ts";
import { sourceParts } from "../src/collection.ts";
import type { Collection, Part, Region, Source } from "../src/collection.ts";

export const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SLOT = /{{\s*(site|region)\.([\w-]+)\s*}}/g;
const FRONT_MATTER = /^---\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)([\s\S]*)$/;
// [text]{#id} marks an in-page destination; {{ id }} includes another source.
const MARKUP = /\[([^[\]]*)\]\{#([\w-]+)\}|{{\s*([\w-]+)\s*}}/g;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class ContentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentError";
  }
}

export interface Compiled extends Collection {
  site: Record<string, string>;
}

export interface CompileOptions {
  /** Use only content/demo plus the authored name. False uses only actual sources. */
  demo?: boolean;
  /** Insert soft hyphens into every text; see scripts/hyphenate.ts. On by default. */
  hyphenate?: boolean;
}

interface RawSource {
  id: string;
  tags: string[];
  body: string;
  where: string;
  demo: boolean;
}

interface Manifest {
  site: string;
  tags: Record<string, string>;
  regions: Record<string, { tags: string[] }>;
}

function readJSON(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// --- Sources ----------------------------------------------------------------

function parseFrontMatter(text: string, where: string): { data: Record<string, unknown>; body: string } {
  const match = FRONT_MATTER.exec(text.replace(/\r\n/g, "\n"));
  if (!match) throw new ContentError(`${where}: start with a front matter block between two --- lines.`);
  const [, header = "", body = ""] = match;
  let data: unknown;
  try {
    data = parseYAML(header);
  } catch (error) {
    throw new ContentError(`${where}: front matter is not valid YAML (${(error as Error).message.split("\n")[0]}).`);
  }
  if (data === null || data === undefined) data = {};
  if (!isRecord(data)) throw new ContentError(`${where}: front matter must be key: value pairs.`);
  return { data, body };
}

function normalizeBody(body: string, where: string): string {
  const trimmed = body.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
  if (!trimmed) throw new ContentError(`${where}: the text after the front matter is empty.`);
  if (/\n[ \t]*\n/.test(trimmed)) throw new ContentError(`${where}: a source is one paragraph; remove the blank line.`);
  // Markdown soft wrapping: a line break inside the paragraph is a space.
  return trimmed.replace(/[ \t]*\n[ \t]*/g, " ");
}

function readSourceDirectory(root: string, folder: string, demo: boolean): RawSource[] {
  const directory = join(root, "content", folder);
  let names: string[];
  try {
    names = readdirSync(directory).filter(name => name.endsWith(".md"));
  } catch {
    if (demo) return [];
    throw new ContentError(`content/${folder} is missing.`);
  }
  return names.map(name => name.slice(0, -3)).sort().map(stem => {
    const where = `content/${folder}/${stem}.md`;
    if (!NAME.test(stem)) throw new ContentError(`${where}: name source files with lowercase letters, digits and hyphens.`);
    const { data, body } = parseFrontMatter(readFileSync(join(directory, `${stem}.md`), "utf8"), where);
    if ("id" in data) throw new ContentError(`${where}: the file name is the source ID; remove the id field.`);
    if (!("tags" in data)) throw new ContentError(`${where}: add tags to the front matter, for example tags: [bio].`);
    const tags = typeof data.tags === "string" ? [data.tags] : data.tags;
    if (!Array.isArray(tags) || !tags.length || !tags.every(tag => typeof tag === "string" && NAME.test(tag))) {
      throw new ContentError(`${where}: tags are lowercase names like poem-line.`);
    }
    if (new Set(tags).size !== tags.length) throw new ContentError(`${where}: repeated tag.`);
    return { id: stem, tags: tags as string[], body: normalizeBody(body, where), where, demo };
  });
}

/* Both modes keep the authored name. Otherwise candidates come exclusively
   from the selected directory; missing demo copy never falls back to real copy.
   The directories share an ID space, so demo files cannot shadow real files. */
function readSources(root: string, demo: boolean): Map<string, RawSource> {
  const real = readSourceDirectory(root, "sources", false);
  if (!real.length) throw new ContentError("content/sources has no .md files.");
  const all = [...real, ...(demo ? readSourceDirectory(root, "demo", true) : [])];
  const sources = new Map<string, RawSource>();
  for (const source of all.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const existing = sources.get(source.id);
    if (existing) throw new ContentError(`${source.where}: a source named ${source.id} already exists in ${existing.where}.`);
    sources.set(source.id, source);
  }
  return new Map([...sources].filter(([, source]) => source.tags.includes("name")
    ? !source.demo
    : source.demo === demo));
}

/** Split a body into text and destination parts, including referenced sources. */
function resolveParts(source: RawSource, sources: Map<string, RawSource>, resolved: Map<string, Part[]>, stack: string[] = []): Part[] {
  const done = resolved.get(source.id);
  if (done) return done;
  const { where } = source;
  if (stack.includes(source.id)) throw new ContentError(`${where}: includes itself through ${[...stack, source.id].join(" -> ")}.`);
  const { body } = source;
  const parts: Part[] = [];
  let position = 0;
  for (const match of body.matchAll(MARKUP)) {
    const [whole, destinationText, destinationId, reference] = match;
    if (match.index > position) parts.push({ text: body.slice(position, match.index) });
    if (reference !== undefined) {
      const target = sources.get(reference);
      if (!target) throw new ContentError(`${where}: {{ ${reference} }} does not name a file in content/sources.`);
      if (target.demo && !source.demo) throw new ContentError(`${where}: {{ ${reference} }} is a demo source; real sources may only include real sources.`);
      parts.push(...resolveParts(target, sources, resolved, [...stack, source.id]));
    } else {
      if (!destinationText?.trim()) throw new ContentError(`${where}: destination #${destinationId} has no text.`);
      parts.push({ id: destinationId, text: destinationText });
    }
    position = match.index + whole.length;
  }
  if (position < body.length) parts.push({ text: body.slice(position) });
  const merged: Part[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (part.id === undefined && last && last.id === undefined) merged[merged.length - 1] = { text: last.text + part.text };
    else merged.push({ ...part });
  }
  for (const part of merged) {
    if (["{{", "}}", "]{#"].some(token => part.text.includes(token))) {
      throw new ContentError(`${where}: unresolved markup near ${JSON.stringify(part.text.slice(0, 40))}; `
        + "write {{ id }} to include a source and [text]{#id} for a destination.");
    }
  }
  const destinations = merged.flatMap(part => part.id === undefined ? [] : [part.id]);
  if (destinations.length !== new Set(destinations).size) throw new ContentError(`${where}: repeated in-page destination.`);
  if (!merged.map(part => part.text).join("").trim()) throw new ContentError(`${where}: empty text.`);
  resolved.set(source.id, merged);
  return merged;
}

function destinationIds(source: Source): string[] {
  return sourceParts(source).flatMap(part => part.id === undefined ? [] : [part.id]).sort();
}

// --- Collection ---------------------------------------------------------------

function readManifest(root: string): Manifest {
  const manifest = readJSON(join(root, "content", "manifest.json"));
  if (!isRecord(manifest) || typeof manifest.site !== "string") throw new ContentError("content/manifest.json: name the site file under site.");
  if (!isRecord(manifest.tags) || !Object.keys(manifest.tags).length) throw new ContentError("content/manifest.json: declare the tag vocabulary under tags.");
  if (!isRecord(manifest.regions)) throw new ContentError("content/manifest.json: list the regions under regions.");
  return manifest as unknown as Manifest;
}

/** Single-line behavior belongs to the region definitions, independent of HTML. */
export function lineModeRegions(): Set<string> {
  return new Set(singleLineRegions);
}

export function compileContent(root: string = ROOT, { demo = false, hyphenate = true }: CompileOptions = {}): Compiled {
  const manifest = readManifest(root);
  const site = readJSON(join(root, "content", manifest.site));
  if (!isRecord(site) || !Object.values(site).every(value => typeof value === "string")) {
    throw new ContentError(`content/${manifest.site}: every value must be a string.`);
  }
  const vocabulary = manifest.tags;
  const raw = readSources(root, demo);
  for (const source of raw.values()) {
    for (const tag of source.tags) {
      if (!(tag in vocabulary)) {
        throw new ContentError(`${source.where}: unknown tag '${tag}'; declare it in content/manifest.json or fix the spelling.`);
      }
    }
  }
  // Only text that can wrap is hyphenated: a source is left alone when every
  // region accepting one of its tags is set as a single line.
  const lineRegions = lineModeRegions();
  const wrappingTags = new Set(Object.entries(manifest.regions).flatMap(([name, region]) =>
    lineRegions.has(name) || !isRecord(region) || !Array.isArray(region.tags) ? [] : region.tags as string[]));
  const resolved = new Map<string, Part[]>();
  const sources: Source[] = [];
  for (const source of raw.values()) {
    // Hyphenate the final text of each source, after includes are resolved.
    const wraps = hyphenate && source.tags.some(tag => wrappingTags.has(tag));
    const parts = resolveParts(source, raw, resolved).map(part => wraps ? { ...part, text: insertSoftHyphens(part.text) } : part);
    sources.push(parts.some(part => part.id !== undefined)
      ? { id: source.id, tags: source.tags, parts }
      : { id: source.id, tags: source.tags, text: parts.map(part => part.text).join("") });
  }

  const regions: Record<string, Region> = {};
  const defaults = new Set<string>();
  const owners = new Map<string, string>();
  for (const [name, region] of Object.entries(manifest.regions)) {
    const tags = isRecord(region) ? region.tags : undefined;
    if (!Array.isArray(tags) || !tags.length || !tags.every(tag => typeof tag === "string" && tag in vocabulary)) {
      throw new ContentError(`content/manifest.json: region ${name} needs a list of declared tags.`);
    }
    const eligible = sources.filter(source => source.tags.some(tag => tags.includes(tag)));
    if (!eligible.length) throw new ContentError(`content/manifest.json: no source is tagged ${tags.join(" or ")} for region ${name}.`);
    const fallback = eligible.find(source => !defaults.has(source.id) && !source.tags.includes("compact"))
      ?? eligible.find(source => !defaults.has(source.id));
    if (!fallback) throw new ContentError(`content/manifest.json: region ${name} needs an eligible source that is not already another region's default.`);
    defaults.add(fallback.id);
    const variants = eligible.map(source => [source.id, destinationIds(source)] as const);
    if (new Set(variants.map(([, ids]) => ids.join("|"))).size > 1) {
      const listing = variants.map(([id, ids]) => `${id}: ${ids.join(", ") || "none"}`).join("; ");
      throw new ContentError(`Every source eligible for region ${name} must carry the same in-page destinations (${listing}).`);
    }
    for (const destination of destinationIds(fallback)) {
      const owner = owners.get(destination);
      if (owner) throw new ContentError(`In-page destination #${destination} belongs to both ${owner} and ${name}.`);
      owners.set(destination, name);
    }
    regions[name] = { tags, default: fallback.id };
  }
  return { site: site as Record<string, string>, regions, sources };
}

// --- Output ------------------------------------------------------------------

export function escapeHTML(text: string): string {
  return text.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

export function renderParts(parts: Part[]): string {
  return parts.map(part => part.id === undefined
    ? escapeHTML(part.text)
    : `<span id="${escapeHTML(part.id)}">${escapeHTML(part.text)}</span>`).join("");
}

/** The compiled collection the browser loads: regions with their defaults, and all sources. */
export function sourcesJSON(compiled: Compiled): string {
  return JSON.stringify({ regions: compiled.regions, sources: compiled.sources });
}

export function renderPage(root: string = ROOT, compiled: Compiled = compileContent(root)): string {
  const byId = new Map(compiled.sources.map(source => [source.id, source]));
  const shell = readFileSync(join(root, "index.html"), "utf8");
  if (!shell.includes("{{ page.layout }}")) throw new ContentError("index.html: add {{ page.layout }} for the generated component tree.");
  const template = shell.replace("{{ page.layout }}", renderStructure());
  return template.replace(SLOT, (_match, kind: string, key: string) => {
    if (kind === "site") {
      const value = compiled.site[key];
      if (value === undefined) throw new ContentError(`Unknown content slot: site.${key}`);
      return escapeHTML(value);
    }
    const region = compiled.regions[key];
    if (!region) throw new ContentError(`Unknown content slot: region.${key}; add the region to content/manifest.json.`);
    const source = byId.get(region.default);
    if (!source) throw new ContentError(`Region ${key} defaults to an unknown source ${region.default}.`);
    return renderParts(sourceParts(source));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const compiled = compileContent(ROOT, { demo: process.argv.includes("--demo"), hyphenate: !process.argv.includes("--no-hyphenate") });
  process.stdout.write(process.argv.includes("--sources") ? sourcesJSON(compiled) : renderPage(ROOT, compiled));
}
