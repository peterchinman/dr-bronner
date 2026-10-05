/**
 * Local preview without stale output between edits. The page, the compiled
 * source collection and the browser bundle are built from source on every
 * request, so editing a Markdown source or a module only needs a refresh.
 * The default uses only Lorem Ipsum from content/demo, plus the authored name.
 * Pass --no-demo (or use npm run dev:sources) to preview actual sources only.
 */
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, normalize, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileContent, ContentError, renderPage, ROOT, sourcesJSON } from "./compile.ts";
import { createDevBundler } from "./bundle.ts";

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

const { values } = parseArgs({
  options: { port: { type: "string", default: "8000" }, demo: { type: "boolean", default: true }, hyphenate: { type: "boolean", default: true } },
  allowNegative: true,
});
const compile = () => compileContent(ROOT, { demo: values.demo, hyphenate: values.hyphenate });
const bundler = await createDevBundler();

function send(response: ServerResponse, status: number, type: string, body: string | Buffer): void {
  response.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
  response.end(body);
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
  try {
    if (path === "/" || path === "/index.html") return send(response, 200, TYPES[".html"]!, renderPage(ROOT, compile()));
    if (path === "/content/sources.json") return send(response, 200, TYPES[".json"]!, sourcesJSON(compile()));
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
  console.log(`Preview: http://127.0.0.1:${port} (${values.demo ? "Lorem Ipsum" : "actual sources"})`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    void bundler.dispose().finally(() => process.exit(0));
  });
}
