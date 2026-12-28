/**
 * Compile the Markdown source collection and render the copy-free HTML template.
 *
 * content/sources/*.md holds one source text per file; the file name is its ID.
 * Front matter declares tags. content/manifest.json declares the tag vocabulary;
 * src/regions.ts declares the tags each region accepts. A source is eligible for
 * a region when it carries any of that region's tags. The first eligible source
 * by ID that is not already another region's default becomes the region's
 * default: the passage the server and static build render for readers without
 * JavaScript.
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
import { flowTags, regionTags, singleLineRegions } from "../src/regions.ts";
import { buildListParts, sourceDestinations, sourceGroup, sourceParts } from "../src/collection.ts";
import type { Collection, ListConfig, ListItem, Part, Region, Source } from "../src/collection.ts";

export const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SLOT = /{{\s*(site|region|flow)\.([\w-]+)(?:\.(title|body))?\s*}}/g;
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

/** The tags a region accepts (or the partner region whose source title it renders). */
export type RegionPools = Record<string, { tags: readonly string[]; titleOf?: string }>;

export interface CompileOptions {
  /** Use only content/demo plus the authored name. False uses only actual sources. */
  demo?: boolean;
  /** Insert soft hyphens into every text; see scripts/hyphenate.ts. On by default. */
  hyphenate?: boolean;
  /**
   * Allow regions with zero eligible sources or shared defaults (used by the
   * local dev server and Content Studio while authoring copy). Production builds
   * keep this false so incomplete pools are caught before shipping.
   */
  allowIncomplete?: boolean;
  regions?: RegionPools;
  flows?: Record<string, { tags: readonly string[] }>;
}

interface RawSource {
  id: string;
  tags: string[];
  title?: string;
  group?: string;
  list?: Omit<ListConfig, "items">;
  body: string;
  where: string;
  demo: boolean;
}

interface Manifest {
  site: string;
  tags: Record<string, string>;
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
  // Markdown soft wrapping & HTML whitespace normalization: line breaks and runs
  // of horizontal ASCII whitespace collapse to a single space (matching Pretext).
  return trimmed.replace(/[ \t]*\n[ \t]*/g, " ").replace(/[ \t]{2,}/g, " ");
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
    let title: string | undefined;
    if ("title" in data && data.title !== undefined && data.title !== null) {
      if (typeof data.title !== "string") {
        throw new ContentError(`${where}: title must be a single-line string.`);
      }
      const trimmedTitle = data.title.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
      if (!trimmedTitle) {
        throw new ContentError(`${where}: title cannot be empty (omit it if the snippet has no heading).`);
      }
      title = trimmedTitle;
    }
    let group: string | undefined;
    if ("group" in data && data.group !== undefined && data.group !== null) {
      if (typeof data.group !== "string" || !NAME.test(data.group.trim())) {
        throw new ContentError(`${where}: group must be a lowercase slug like honey-soy-chicken.`);
      }
      const trimmedGroup = data.group.trim();
      if (trimmedGroup !== stem) group = trimmedGroup;
    }
    let list: Omit<ListConfig, "items"> | undefined;
    if ("list" in data && data.list !== undefined && data.list !== null && data.list !== false) {
      if (data.list === true) {
        list = {};
      } else if (isRecord(data.list)) {
        const prefix = data.list.prefix === undefined ? undefined : String(data.list.prefix).trim();
        const separator = data.list.separator === undefined ? undefined : String(data.list.separator);
        const suffix = data.list.suffix === undefined ? undefined : String(data.list.suffix);
        const minItems = data.list.minItems === undefined ? undefined : Number(data.list.minItems);
        const shuffles = data.list.shuffles === undefined ? undefined : Number(data.list.shuffles);
        const linkPattern = data.list.linkPattern === undefined ? undefined : String(data.list.linkPattern).trim();
        if (minItems !== undefined && (!Number.isInteger(minItems) || minItems < 1)) {
          throw new ContentError(`${where}: list.minItems must be an integer >= 1.`);
        }
        if (shuffles !== undefined && (!Number.isInteger(shuffles) || shuffles < 1)) {
          throw new ContentError(`${where}: list.shuffles must be an integer >= 1.`);
        }
        list = {
          ...(prefix ? { prefix } : {}),
          ...(separator !== undefined ? { separator } : {}),
          ...(suffix !== undefined ? { suffix } : {}),
          ...(minItems !== undefined ? { minItems } : {}),
          ...(shuffles !== undefined ? { shuffles } : {}),
          ...(linkPattern ? { linkPattern } : {}),
        };
      } else {
        throw new ContentError(`${where}: list must be true or an object with prefix/separator/suffix/minItems/shuffles.`);
      }
    }
    return {
      id: stem,
      tags: tags as string[],
      ...(title ? { title } : {}),
      ...(group ? { group } : {}),
      ...(list ? { list } : {}),
      body: normalizeBody(body, where),
      where,
      demo,
    };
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

// --- Collection ---------------------------------------------------------------

function readManifest(root: string): Manifest {
  const manifest = readJSON(join(root, "content", "manifest.json"));
  if (!isRecord(manifest) || typeof manifest.site !== "string") throw new ContentError("content/manifest.json: name the site file under site.");
  if (!isRecord(manifest.tags) || !Object.keys(manifest.tags).length) throw new ContentError("content/manifest.json: declare the tag vocabulary under tags.");
  return manifest as unknown as Manifest;
}

export function compileContent(
  root: string = ROOT,
  { demo = false, hyphenate = true, allowIncomplete = false, regions: customRegions, flows: customFlows }: CompileOptions = {},
): Compiled {
  const pools = customRegions ?? regionTags();
  const flowPools = customFlows ?? (customRegions ? {} : flowTags());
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
  const wrappingTags = new Set([
    ...Object.entries(pools).flatMap(([name, region]) => singleLineRegions.has(name) ? [] : region.tags),
    ...Object.values(flowPools).flatMap(flow => flow.tags),
  ]);
  const resolved = new Map<string, Part[]>();
  const sources: Source[] = [];
  for (const source of raw.values()) {
    // Hyphenate the final text of each source, after includes are resolved.
    const wraps = hyphenate && source.tags.some(tag => wrappingTags.has(tag));
    const metaFields = {
      ...(source.title ? { title: source.title } : {}),
      ...(source.group ? { group: source.group } : {}),
    };
    if (source.list) {
      const separator = source.list.separator ?? ", ";
      const suffix = source.list.suffix ?? "";
      const delim = separator.trim();
      const splitPattern = delim === "."
        ? /(?:\.(?=\s|$)|\n)+/
        : delim === ";"
          ? /[;\n]+/
          : /[,\n]+/;
      const seenItems = new Set<string>();
      const rawItems: { text: string; href?: string }[] = [];
      for (const rawEntry of source.body.split(splitPattern)) {
        const trimmed = rawEntry.trim();
        if (!trimmed) continue;
        // Optional per-item Markdown link override: `[Label](/custom-url)`
        const mdLink = /^\[([^[\]]+)\]\(([^()\s]+)\)$/.exec(trimmed);
        const text = (mdLink ? mdLink[1]! : trimmed).trim();
        const href = mdLink ? mdLink[2]!.trim() : undefined;
        if (!text) continue;
        const key = text.toLowerCase();
        if (seenItems.has(key)) continue;
        seenItems.add(key);
        rawItems.push(href ? { text, href } : { text });
      }
      if (!rawItems.length) throw new ContentError(`${source.where}: list source has no items.`);
      const items: (string | ListItem)[] = rawItems.map(item => {
        const displayText = wraps ? insertSoftHyphens(item.text) : item.text;
        return item.href ? { text: displayText, href: item.href } : displayText;
      });
      const prefix = source.list.prefix
        ? (wraps ? insertSoftHyphens(source.list.prefix) : source.list.prefix)
        : undefined;
      const listConfig: ListConfig = {
        ...(prefix ? { prefix } : {}),
        ...(source.list.separator !== undefined ? { separator } : {}),
        ...(source.list.suffix !== undefined ? { suffix } : {}),
        ...(source.list.minItems !== undefined ? { minItems: source.list.minItems } : {}),
        ...(source.list.shuffles !== undefined ? { shuffles: source.list.shuffles } : {}),
        ...(source.list.linkPattern ? { linkPattern: source.list.linkPattern } : {}),
        items,
      };
      const defaultParts = buildListParts(items, listConfig);
      if (defaultParts) {
        sources.push({ id: source.id, tags: source.tags, ...metaFields, list: listConfig, parts: defaultParts });
      } else {
        const defaultText = `${prefix ? `${prefix} ` : ""}${items.map(i => typeof i === "string" ? i : i.text).join(separator)}${suffix}`;
        sources.push({ id: source.id, tags: source.tags, ...metaFields, list: listConfig, text: defaultText });
      }
      continue;
    }
    const parts = resolveParts(source, raw, resolved).map(part => wraps ? { ...part, text: insertSoftHyphens(part.text) } : part);
    sources.push(parts.some(part => part.id !== undefined)
      ? { id: source.id, tags: source.tags, ...metaFields, parts }
      : { id: source.id, tags: source.tags, ...metaFields, text: parts.map(part => part.text).join("") });
  }

  const regions: Record<string, Region> = {};
  const defaultPools = new Map<string, Source[]>();
  const ownerOfGroup = new Map<string, string>();
  const owners = new Map<string, string>();
  const titledBodyRegions = new Set<string>();
  for (const region of Object.values(pools)) {
    if (isRecord(region) && typeof region.titleOf === "string") {
      titledBodyRegions.add(region.titleOf);
    }
  }

  /* Kuhn's augmenting path: tries the first unused group in ID order first
     (preserving deterministic order whenever uncontended), and only reassigns
     an earlier multi-tag region if it stole the last eligible group of a later
     more-constrained region. */
  const assignDefault = (regionName: string, visited: Set<string>): Source | null => {
    const candidates = defaultPools.get(regionName) ?? [];
    for (const candidate of candidates) {
      const group = sourceGroup(candidate);
      if (!ownerOfGroup.has(group)) {
        ownerOfGroup.set(group, regionName);
        regions[regionName]!.default = candidate.id;
        return candidate;
      }
    }
    for (const candidate of candidates) {
      const group = sourceGroup(candidate);
      const holder = ownerOfGroup.get(group);
      if (!holder || visited.has(holder)) continue;
      visited.add(holder);
      if (assignDefault(holder, visited)) {
        ownerOfGroup.set(group, regionName);
        regions[regionName]!.default = candidate.id;
        return candidate;
      }
    }
    return null;
  };

  for (const [name, region] of Object.entries(pools)) {
    if (isRecord(region) && typeof region.titleOf === "string") continue;
    const tags = isRecord(region) ? region.tags : undefined;
    if (!Array.isArray(tags) || !tags.length || !tags.every(tag => typeof tag === "string" && tag in vocabulary)) {
      throw new ContentError(`src/regions.ts: region ${name} needs a list of tags declared in content/manifest.json.`);
    }
    const eligible = sources.filter(source => source.tags.some(tag => tags.includes(tag)));
    if (!eligible.length) {
      if (!allowIncomplete) throw new ContentError(`region ${name}: no source is tagged ${tags.join(" or ")}.`);
      regions[name] = { tags: [...tags], default: "" };
      continue;
    }
    const needsTitle = titledBodyRegions.has(name);
    const defaultPool = needsTitle ? eligible.filter(source => Boolean(source.title)) : eligible;
    if (needsTitle && !defaultPool.length) {
      if (!allowIncomplete) {
        throw new ContentError(`region ${name}: needs a source with a title in front matter (title: ...) for its paired heading.`);
      }
      regions[name] = { tags: [...tags], default: "" };
      continue;
    }
    const variants = eligible.map(source => [source.id, sourceDestinations(source)] as const);
    if (new Set(variants.map(([, ids]) => ids.join("|"))).size > 1) {
      const listing = variants.map(([id, ids]) => `${id}: ${ids.join(", ") || "none"}`).join("; ");
      throw new ContentError(`Every source eligible for region ${name} must carry the same in-page destinations (${listing}).`);
    }
    regions[name] = { tags: [...tags], default: "" };
    defaultPools.set(name, defaultPool);
    const fallback = assignDefault(name, new Set([name])) ?? (allowIncomplete ? defaultPool[0] : undefined);
    if (!fallback) throw new ContentError(`region ${name} needs an eligible source that is not already another region's default.`);
    regions[name]!.default = fallback.id;
    for (const destination of sourceDestinations(fallback)) {
      const owner = owners.get(destination);
      if (owner) throw new ContentError(`In-page destination #${destination} belongs to both ${owner} and ${name}.`);
      owners.set(destination, name);
    }
  }

  const flows: Record<string, Region> = {};
  for (const [name, flow] of Object.entries(flowPools)) {
    const tags = isRecord(flow) ? flow.tags : undefined;
    if (!Array.isArray(tags) || !tags.length || !tags.every(tag => typeof tag === "string" && tag in vocabulary)) {
      throw new ContentError(`src/site.ts: flow ${name} needs a list of tags declared in content/manifest.json.`);
    }
    const eligible = sources.filter(source => Boolean(source.title) && source.tags.some(tag => tags.includes(tag)));
    if (!eligible.length) {
      if (!allowIncomplete) {
        throw new ContentError(`flow ${name}: needs a titled source tagged ${tags.join(" or ")}.`);
      }
      flows[name] = { tags: [...tags], default: "" };
      continue;
    }
    const flowSlotKey = `__flow__:${name}`;
    regions[flowSlotKey] = { tags: [...tags], default: "" };
    defaultPools.set(flowSlotKey, eligible);
    const fallback = assignDefault(flowSlotKey, new Set([flowSlotKey])) ?? (allowIncomplete ? eligible[0] : undefined);
    delete regions[flowSlotKey];
    if (!fallback) throw new ContentError(`flow ${name} needs an eligible titled source that is not already another region's default.`);
    flows[name] = { tags: [...tags], default: fallback.id };
  }

  for (const [name, region] of Object.entries(pools)) {
    if (!isRecord(region) || typeof region.titleOf !== "string") continue;
    const partner = regions[region.titleOf];
    if (!partner) {
      throw new ContentError(`src/regions.ts: region ${name} has titleOf "${region.titleOf}", which is not a declared region.`);
    }
    regions[name] = { tags: [], titleOf: region.titleOf, default: partner.default };
  }
  return { site: site as Record<string, string>, regions, ...(Object.keys(flows).length ? { flows } : {}), sources };
}

// --- Output ------------------------------------------------------------------

export function escapeHTML(text: string): string {
  return text.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

export function renderParts(parts: Part[]): string {
  return parts.map(part => {
    const escaped = escapeHTML(part.text);
    if (part.href !== undefined) {
      const idAttr = part.id !== undefined ? ` id="${escapeHTML(part.id)}"` : "";
      return `<a class="fit-link"${idAttr} href="${escapeHTML(part.href)}">${escaped}</a>`;
    }
    if (part.id !== undefined) return `<span id="${escapeHTML(part.id)}">${escaped}</span>`;
    return escaped;
  }).join("");
}

/** The compiled collection the browser loads: regions & flows with their defaults, and all sources. */
export function sourcesJSON(compiled: Compiled): string {
  return JSON.stringify({
    regions: compiled.regions,
    ...(compiled.flows ? { flows: compiled.flows } : {}),
    sources: compiled.sources,
  });
}

export function renderPage(root: string = ROOT, compiled: Compiled = compileContent(root)): string {
  const byId = new Map(compiled.sources.map(source => [source.id, source]));
  const shell = readFileSync(join(root, "index.html"), "utf8");
  if (!shell.includes("{{ page.layout }}")) throw new ContentError("index.html: add {{ page.layout }} for the generated component tree.");
  const template = shell.replace("{{ page.layout }}", renderStructure());
  return template.replace(SLOT, (_match, kind: string, key: string, field?: string) => {
    if (kind === "site") {
      const value = compiled.site[key];
      if (value === undefined) throw new ContentError(`Unknown content slot: site.${key}`);
      return escapeHTML(value);
    }
    if (kind === "flow") {
      const flow = compiled.flows?.[key];
      if (!flow) throw new ContentError(`Unknown content slot: flow.${key}; add the flow to src/site.ts.`);
      if (flow.default === "") return "";
      const source = byId.get(flow.default);
      if (!source) throw new ContentError(`Flow ${key} defaults to an unknown source ${flow.default}.`);
      return field === "title" ? escapeHTML(source.title ?? "") : renderParts(sourceParts(source));
    }
    const region = compiled.regions[key];
    if (!region) throw new ContentError(`Unknown content slot: region.${key}; add the region to src/regions.ts.`);
    if (region.default === "") return "";
    const source = byId.get(region.default);
    if (!source) throw new ContentError(`Region ${key} defaults to an unknown source ${region.default}.`);
    if (region.titleOf) return escapeHTML(source.title ?? "");
    return renderParts(sourceParts(source));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const compiled = compileContent(ROOT, { demo: process.argv.includes("--demo"), hyphenate: !process.argv.includes("--no-hyphenate") });
  process.stdout.write(process.argv.includes("--sources") ? sourcesJSON(compiled) : renderPage(ROOT, compiled));
}
