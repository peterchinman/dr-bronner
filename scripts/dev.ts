/**
 * Local preview without stale output between edits. The page, the compiled
 * source collection and the browser bundle are built from source on every
 * request, so editing a Markdown source or a module only needs a refresh.
 * The default uses only Lorem Ipsum from content/demo, plus the authored name.
 * Pass --no-demo (or use npm run dev:sources) to preview actual sources only.
 * Pass ?mode=sources (or ?mode=demo) on / or /content/sources.json to override
 * the default mode per request. Local Studio lives at /studio and /api/studio/*.
 */
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { compileContent, ContentError, renderPage, ROOT, sourcesJSON } from "./compile.ts";
import { createDevBundler } from "./bundle.ts";
import { renderRegionsCSS } from "./regions-css.ts";
import { handleStudioApi } from "./studio-api.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const STUDIO_ROOT = resolve(ROOT, "studio");

const { values } = parseArgs({
  options: { port: { type: "string", default: "8000" }, demo: { type: "boolean", default: true }, hyphenate: { type: "boolean", default: true } },
  allowNegative: true,
});

// Cache compiled content independently for demo and sources modes by file mtimes
// so GET / and GET /content/sources.json share one compilation pass and ?mode=sources
// never interferes with default demo-mode requests or tests.
const compileCache = new Map<boolean, { signature: string; compiled: ReturnType<typeof compileContent> }>();
function contentSignature(useDemo: boolean): string {
  const parts: string[] = [];
  for (const rel of ["content/manifest.json", "content/site.json"]) {
    const st = statSync(join(ROOT, rel));
    parts.push(`${rel}:${st.mtimeMs}:${st.size}`);
  }
  const dirs = useDemo ? ["sources", "demo"] : ["sources"];
  for (const dir of dirs) {
    const full = join(ROOT, "content", dir);
    for (const name of readdirSync(full).sort()) {
      const st = statSync(join(full, name));
      parts.push(`${dir}/${name}:${st.mtimeMs}:${st.size}`);
    }
  }
  return parts.join("|");
}
function compile(useDemo: boolean): ReturnType<typeof compileContent> {
  const sig = contentSignature(useDemo);
  const cached = compileCache.get(useDemo);
  if (cached && cached.signature === sig) return cached.compiled;
  const compiled = compileContent(ROOT, { demo: useDemo, hyphenate: values.hyphenate, allowIncomplete: !useDemo });
  compileCache.set(useDemo, { signature: sig, compiled });
  return compiled;
}

function parseModeParam(url: URL): boolean | null {
  const mode = url.searchParams.get("mode");
  if (mode === "sources") return false;
  if (mode === "demo") return true;
  return null;
}

function resolveDemoMode(request: IncomingMessage, url: URL, checkReferer: boolean): boolean {
  const direct = parseModeParam(url);
  if (direct !== null) return direct;
  if (checkReferer && request.headers.referer) {
    try {
      const fromReferer = parseModeParam(new URL(request.headers.referer));
      if (fromReferer !== null) return fromReferer;
    } catch {}
  }
  return values.demo;
}

const bundler = await createDevBundler();

function send(response: ServerResponse, status: number, type: string, body: string | Buffer): void {
  response.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
  response.end(body);
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (await handleStudioApi(request, response, ROOT)) return;

  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const path = decodeURIComponent(url.pathname);
  try {
    if (path === "/" || path === "/index.html") {
      return send(response, 200, TYPES[".html"]!, renderPage(ROOT, compile(resolveDemoMode(request, url, false))));
    }
    if (path === "/regions.css") return send(response, 200, TYPES[".css"]!, renderRegionsCSS());
    if (path === "/content/sources.json") {
      return send(response, 200, TYPES[".json"]!, sourcesJSON(compile(resolveDemoMode(request, url, true))));
    }
    if (path === "/studio" || path === "/studio/") {
      const body = await readFile(join(STUDIO_ROOT, "index.html"));
      return send(response, 200, TYPES[".html"]!, body);
    }
    if (path.startsWith("/studio/")) {
      const relative = path.slice("/studio/".length);
      const file = resolve(STUDIO_ROOT, normalize(relative));
      if (!file.startsWith(`${STUDIO_ROOT}${sep}`)) return send(response, 404, TYPES[".txt"]!, "Not found");
      const body = await readFile(file);
      return send(response, 200, TYPES[extname(file)] ?? "application/octet-stream", body);
    }
    if (path.startsWith("/js/") || path.startsWith("/tests/")) {
      const bundled = (await bundler.build()).get(path);
      if (bundled !== undefined) return send(response, 200, TYPES[".js"]!, bundled);
    }
    const file = resolve(ROOT, `.${normalize(path)}`);
    if (!file.startsWith(ROOT)) return send(response, 404, TYPES[".txt"]!, "Not found");
    const body = await readFile(file);
    return send(response, 200, TYPES[extname(file)] ?? "application/octet-stream", body);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR") return send(response, 404, TYPES[".txt"]!, "Not found");
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof ContentError) console.error(`Content error: ${message}`);
    return send(response, 500, TYPES[".txt"]!, `${error instanceof ContentError ? "Content error" : "Build error"}: ${message}`);
  }
}

const server = createServer((request, response) => {
  handle(request, response).catch((error: unknown) => {
    send(response, 500, TYPES[".txt"]!, error instanceof Error ? error.message : String(error));
  });
});

server.listen(Number(values.port), "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : values.port;
  console.log(`Preview: http://127.0.0.1:${port} (${values.demo ? "Lorem Ipsum" : "actual sources"})\nStudio:  http://127.0.0.1:${port}/studio`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    void bundler.dispose().finally(() => process.exit(0));
  });
}
