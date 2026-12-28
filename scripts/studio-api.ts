/**
 * Local-only HTTP API for the Content Authoring & Coverage Studio.
 * Mounted exclusively in scripts/dev.ts (bound to 127.0.0.1) and never built
 * into dist/.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYAML } from "yaml";
import { compileContent, ContentError } from "./compile.ts";
import type { Compiled } from "./compile.ts";
import { insertSoftHyphens, SOFT_HYPHEN } from "./hyphenate.ts";
import { sourceText } from "../src/collection.ts";

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FRONT_MATTER = /^---\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)([\s\S]*)$/;
const MAX_BODY_BYTES = 1024 * 1024;
const JSON_TYPE = "application/json; charset=utf-8";

export interface StudioManifest {
  site: string;
  tags: Record<string, string>;
}

export interface StudioSourceRecord {
  id: string;
  tags: string[];
  title: string | null;
  group: string | null;
  note: string | null;
  body: string;
  raw: string;
  file: string;
  chars: number;
}

export interface StudioState {
  manifest: StudioManifest;
  siteCopy: Record<string, string>;
  sources: StudioSourceRecord[];
  compiled: Compiled;
}

interface SavePayload {
  id?: unknown;
  tags?: unknown;
  title?: unknown;
  group?: unknown;
  note?: unknown;
  body?: unknown;
}

interface HyphenatePayload {
  text?: unknown;
  singleLine?: unknown;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJSON(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": JSON_TYPE,
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJSONBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk as Buffer;
    total += buffer.length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, "Request body exceeds 1 MB limit.");
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) throw new HttpError(400, "Request body must be valid JSON.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
  if (!isRecord(parsed)) throw new HttpError(400, "Request body must be a JSON object.");
  return parsed;
}

function stripDestinationsMarkup(text: string): string {
  return text.replace(/\[([^[\]]*)\]\{#[\w-]+\}/g, "$1");
}

function readRawSources(root: string, compiled: Compiled): StudioSourceRecord[] {
  const dir = join(root, "content", "sources");
  const compiledById = new Map(compiled.sources.map(source => [source.id, source]));
  const names = readdirSync(dir).filter(name => name.endsWith(".md")).sort();
  return names.map(name => {
    const id = name.slice(0, -3);
    const raw = readFileSync(join(dir, name), "utf8");
    const normalized = raw.replace(/\r\n/g, "\n");
    const match = FRONT_MATTER.exec(normalized);
    let data: Record<string, unknown> = {};
    let rawBody = normalized;
    if (match) {
      const parsed = parseYAML(match[1] ?? "");
      if (isRecord(parsed)) data = parsed;
      rawBody = match[2] ?? "";
    }
    const rawTags = typeof data.tags === "string" ? [data.tags] : Array.isArray(data.tags) ? data.tags : [];
    const tags = rawTags.filter((tag): tag is string => typeof tag === "string");
    const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : null;
    const rawGroup = typeof data.group === "string" && data.group.trim() ? data.group.trim() : null;
    const group = rawGroup && rawGroup !== id ? rawGroup : null;
    const note = typeof data.note === "string" && data.note.trim() ? data.note.trim() : null;
    const body = rawBody.trim();
    const compiledSource = compiledById.get(id);
    const visibleText = compiledSource
      ? sourceText(compiledSource).replaceAll(SOFT_HYPHEN, "")
      : stripDestinationsMarkup(body).replaceAll(SOFT_HYPHEN, "");
    return {
      id,
      tags,
      title,
      group,
      note,
      body,
      raw,
      file: `content/sources/${id}.md`,
      chars: visibleText.length,
    };
  });
}

export function readStudioState(root: string): StudioState {
  const manifest = JSON.parse(readFileSync(join(root, "content", "manifest.json"), "utf8")) as StudioManifest;
  const siteCopy = JSON.parse(readFileSync(join(root, "content", manifest.site), "utf8")) as Record<string, string>;
  const compiled = compileContent(root, { demo: false, hyphenate: true, allowIncomplete: true });
  const sources = readRawSources(root, compiled);
  return { manifest, siteCopy, sources, compiled };
}

function formatYamlNote(note: string): string {
  const singleLine = note.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  const isSafePlain = /^[A-Za-z0-9]/.test(singleLine)
    && !/[:#[\]{}&*!|>'"%@`,?]/.test(singleLine)
    && !/\s$/.test(singleLine);
  return isSafePlain ? singleLine : JSON.stringify(singleLine);
}

function formatSourceMarkdown(
  tags: string[],
  title: string | null,
  group: string | null,
  note: string | null,
  body: string,
  listConfig?: Record<string, unknown> | boolean | null,
): string {
  const headerLines = ["---", `tags: [${tags.join(", ")}]`];
  if (title) headerLines.push(`title: ${formatYamlNote(title)}`);
  if (group) headerLines.push(`group: ${group}`);
  if (note) headerLines.push(`note: ${formatYamlNote(note)}`);
  if (listConfig === true) {
    headerLines.push("list: true");
  } else if (listConfig && isRecord(listConfig)) {
    headerLines.push("list:");
    for (const [k, v] of Object.entries(listConfig)) {
      if (v === undefined || v === null) continue;
      headerLines.push(`  ${k}: ${typeof v === "string" ? formatYamlNote(v) : String(v)}`);
    }
  }
  headerLines.push("---");
  return `${headerLines.join("\n")}\n${body.trim()}\n`;
}

function validateId(value: unknown): string {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw new HttpError(400, "Invalid source id: use lowercase letters, digits, and single hyphens (e.g. my-ribbon-text).");
  }
  return value;
}

async function validateCollectionMutation(
  root: string,
  mutate: (tempSourcesDir: string) => Promise<void>,
): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "dr-bronner-studio-validate-"));
  try {
    const tempContent = join(tempRoot, "content");
    const tempSources = join(tempContent, "sources");
    await mkdir(tempContent, { recursive: true });
    await cp(join(root, "content", "manifest.json"), join(tempContent, "manifest.json"));
    const manifest = JSON.parse(readFileSync(join(root, "content", "manifest.json"), "utf8")) as StudioManifest;
    await cp(join(root, "content", manifest.site), join(tempContent, manifest.site));
    await cp(join(root, "content", "sources"), tempSources, { recursive: true });
    await mutate(tempSources);
    compileContent(tempRoot, { demo: false, hyphenate: false, allowIncomplete: true });
  } catch (error) {
    if (error instanceof ContentError) throw new HttpError(400, error.message);
    throw error;
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function handleSave(root: string, payload: SavePayload): Promise<{ ok: true; id: string; file: string; state: StudioState }> {
  const id = validateId(payload.id);
  if (existsSync(join(root, "content", "demo", `${id}.md`))) {
    throw new HttpError(400, `Source id "${id}" conflicts with content/demo/${id}.md; choose another id.`);
  }

  if (!Array.isArray(payload.tags) || payload.tags.length === 0) {
    throw new HttpError(400, "Select at least one tag.");
  }
  const tags = payload.tags.map(tag => {
    if (typeof tag !== "string" || !ID_PATTERN.test(tag)) {
      throw new HttpError(400, `Invalid tag "${String(tag)}": tags must be lowercase names like poem-line.`);
    }
    return tag;
  });
  if (new Set(tags).size !== tags.length) {
    throw new HttpError(400, "Duplicate tags are not allowed.");
  }

  const manifest = JSON.parse(readFileSync(join(root, "content", "manifest.json"), "utf8")) as StudioManifest;
  for (const tag of tags) {
    if (!(tag in manifest.tags)) {
      throw new HttpError(400, `Unknown tag "${tag}"; declare it in content/manifest.json first.`);
    }
  }

  if (typeof payload.body !== "string") {
    throw new HttpError(400, "Body must be a string.");
  }
  // Collapse any line breaks (single or multi-paragraph) into one continuous paragraph.
  const trimmedBody = payload.body
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]*\n+[ \t]*/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  if (!trimmedBody) {
    throw new HttpError(400, "Body text cannot be empty.");
  }

  const title = typeof payload.title === "string" && payload.title.replace(/\r?\n/g, " ").trim()
    ? payload.title.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim()
    : null;
  let group: string | null = null;
  if (typeof payload.group === "string" && payload.group.trim()) {
    const trimmedGroup = payload.group.trim();
    if (!ID_PATTERN.test(trimmedGroup)) {
      throw new HttpError(400, `Invalid version group "${trimmedGroup}": use lowercase letters, digits, and hyphens (e.g. honey-soy-chicken).`);
    }
    if (trimmedGroup !== id) group = trimmedGroup;
  }
  const note = typeof payload.note === "string" && payload.note.trim() ? payload.note.trim() : null;

  // Preserve any existing `list:` front-matter config when editing a list-backed source in Studio.
  let existingList: Record<string, unknown> | boolean | null = null;
  const existingPath = join(root, "content", "sources", `${id}.md`);
  if (existsSync(existingPath)) {
    const existingMatch = FRONT_MATTER.exec(readFileSync(existingPath, "utf8").replace(/\r\n/g, "\n"));
    if (existingMatch) {
      const parsed = parseYAML(existingMatch[1] ?? "");
      if (isRecord(parsed) && ("list" in parsed) && (parsed.list === true || isRecord(parsed.list))) {
        existingList = parsed.list as Record<string, unknown> | boolean;
      }
    }
  }
  const markdown = formatSourceMarkdown(tags, title, group, note, trimmedBody, existingList);

  await validateCollectionMutation(root, async tempSources => {
    await writeFile(join(tempSources, `${id}.md`), markdown, "utf8");
  });

  const file = `content/sources/${id}.md`;
  await writeFile(join(root, file), markdown, "utf8");
  return { ok: true, id, file, state: readStudioState(root) };
}

async function handleDelete(root: string, rawId: string): Promise<{ ok: true; id: string; state: StudioState }> {
  const id = validateId(rawId);
  const targetPath = join(root, "content", "sources", `${id}.md`);
  if (!existsSync(targetPath)) {
    throw new HttpError(404, `Source "${id}" does not exist.`);
  }

  await validateCollectionMutation(root, async tempSources => {
    await unlink(join(tempSources, `${id}.md`));
  });

  await unlink(targetPath);
  return { ok: true, id, state: readStudioState(root) };
}

export async function handleStudioApi(
  request: IncomingMessage,
  response: ServerResponse,
  root: string,
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const path = decodeURIComponent(url.pathname);
  if (path !== "/api/studio" && !path.startsWith("/api/studio/")) return false;

  const method = (request.method ?? "GET").toUpperCase();
  try {
    if (path === "/api/studio/state") {
      if (method !== "GET") throw new HttpError(405, "Method not allowed; use GET.");
      sendJSON(response, 200, readStudioState(root));
      return true;
    }

    if (path === "/api/studio/hyphenate") {
      if (method !== "POST") throw new HttpError(405, "Method not allowed; use POST.");
      const payload = await readJSONBody(request) as HyphenatePayload;
      if (typeof payload.text !== "string") throw new HttpError(400, "Field 'text' must be a string.");
      const singleLine = Boolean(payload.singleLine);
      const hyphenated = singleLine ? payload.text : insertSoftHyphens(payload.text);
      const chars = payload.text.replaceAll(SOFT_HYPHEN, "").length;
      sendJSON(response, 200, { text: payload.text, hyphenated, chars });
      return true;
    }

    if (path === "/api/studio/save") {
      if (method !== "POST") throw new HttpError(405, "Method not allowed; use POST.");
      const payload = await readJSONBody(request) as SavePayload;
      const result = await handleSave(root, payload);
      sendJSON(response, 200, result);
      return true;
    }

    if (path.startsWith("/api/studio/source/")) {
      if (method !== "DELETE") throw new HttpError(405, "Method not allowed; use DELETE.");
      const rawId = path.slice("/api/studio/source/".length);
      const result = await handleDelete(root, rawId);
      sendJSON(response, 200, result);
      return true;
    }

    throw new HttpError(404, `Unknown studio API route: ${path}`);
  } catch (error) {
    if (error instanceof HttpError) {
      sendJSON(response, error.status, { error: error.message });
      return true;
    }
    const message = error instanceof Error ? error.message : String(error);
    sendJSON(response, 500, { error: message });
    return true;
  }
}
