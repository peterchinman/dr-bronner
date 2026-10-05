// Browser regression checks using an isolated installed Chrome and Node.
// No browser automation package or downloaded browser is needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { compileContent, ROOT, sourcesJSON } from "./compile.ts";
import type { CompositionReport } from "../src/composition.ts";
import type { FittingReport } from "../tests/browser-fit.ts";

interface CDPMessage {
  id?: number;
  method?: string;
  params?: { exceptionDetails?: unknown };
  result?: unknown;
  error?: unknown;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface EvaluateResult {
  exceptionDetails?: unknown;
  result: { value?: unknown };
}

interface ViewportReport {
  width: number;
  scrollWidth: number;
  scrollX: number;
  idsUnique: boolean;
  anchors: boolean;
  /** Elements extending past the viewport's right edge, for overflow diagnosis. */
  wide: string[];
  report: CompositionReport;
}

const root = ROOT;
const demo = !process.argv.includes("--sources");
const profile = await mkdtemp(join(tmpdir(), "label-pretext-"));
const chromePath = process.env.CHROME_PATH || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const pending = new Map<number, PendingCall>();
const exceptions: unknown[] = [];
let socket: WebSocket | undefined;
let sequence = 0;
let server: ReturnType<typeof spawn> | undefined;
let chrome: ReturnType<typeof spawn> | undefined;
const reports: ({ viewport: [number, number]; mobile: boolean } & ViewportReport)[] = [];
let integration: FittingReport | undefined;
const reportPath = join(tmpdir(), "label-pretext-report.json");

try {
  server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/dev.ts", "--port", "0", ...(demo ? [] : ["--no-demo"])], { cwd: root, stdio: ["ignore", "pipe", "ignore"] });
  assert.ok(server.stdout, "Server output is piped");
  const [output] = await once(server.stdout, "data") as [Buffer];
  const url = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(url, "Local test server started");
  chrome = spawn(chromePath, ["--headless", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  let launchError: Error | undefined;
  chrome.on("error", error => { launchError = error; });
  let port: string | undefined;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (launchError) throw launchError;
    try { port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]; break; } catch {}
    await pause(100);
  }
  assert.ok(port, "Chrome started; set CHROME_PATH if it is installed elsewhere");
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const page = tabs.find(tab => tab.type === "page");
  assert.ok(page, "Chrome exposes a page target");
  const connection = new WebSocket(page.webSocketDebuggerUrl);
  socket = connection;
  await once(connection, "open");
  connection.onmessage = event => {
    const message = JSON.parse(String(event.data)) as CDPMessage;
    if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params?.exceptionDetails);
    if (message.id === undefined) return;
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    clearTimeout(task.timer);
    if (message.error) task.reject(new Error(JSON.stringify(message.error)));
    else task.resolve(message.result);
  };
  const call = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 15000);
    pending.set(id, { resolve, reject, timer });
    connection.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async <T = unknown>(expression: string): Promise<T> => {
    const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }) as EvaluateResult;
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value as T;
  };
  const resize = async (width: number, height = 852, mobile = true): Promise<void> => {
    await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  };
  await call("Runtime.enable");
  await call("Network.enable");
  await call("Network.setCacheDisabled", { cacheDisabled: true });
  await resize(393);
  await call("Page.navigate", { url });
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await evaluate<boolean>("Boolean(window.labelComposition)")) { ready = true; break; }
    await pause(100);
  }
  assert.ok(ready, "Composition initialized");
  const compiledCollection = JSON.parse(sourcesJSON(compileContent(root, { demo })));
  assert.deepEqual(await (await fetch(`${url}/content/sources.json`)).json(), compiledCollection, "Dev serves only the selected content mode");
  const allowedIds = new Set<string>(compiledCollection.sources.map((source: { id: string }) => source.id));
  const siteCopy = JSON.parse(await readFile(join(root, "content/site.json"), "utf8")) as { title: string };
  assert.equal(await evaluate("document.title"), siteCopy.title, "Page title comes from the content file");
  assert.equal(await evaluate('[...document.fonts].some(font => font.family === "Oswald" && font.status === "loaded")'), true, "Tests must measure the real Oswald font");
  for (const mobile of [true, false]) {
    for (const [width, height] of [[320, 640], [375, 667], [390, 844], [393, 852], [414, 896], [430, 932], [639, 832], [640, 832], [641, 832], [700, 852], [1024, 900], [1440, 900], [1920, 1080], [393, 852]] as [number, number][]) {
      await resize(width, height, mobile);
      const report = await evaluate<ViewportReport>(`(() => {
        const report = labelComposition.refit();
        const ids = [...document.querySelectorAll('[id]')].map(node => node.id);
        const root = document.documentElement;
        const wide = [...document.querySelectorAll('body *')]
          .filter(node => node.getBoundingClientRect().right > root.clientWidth + 0.5)
          .slice(0, 6)
          .map(node => node.tagName.toLowerCase() + (node.dataset.fit ? '[' + node.dataset.fit + ']' : '') + (node.className ? '.' + String(node.className).split(' ')[0] : '') + ':' + Math.round(node.getBoundingClientRect().right));
        window.scrollTo(10000, 0);
        const result = { width: root.clientWidth, scrollWidth: root.scrollWidth, scrollX,
          idsUnique: new Set(ids).size === ids.length,
          anchors: [...document.querySelectorAll('.work-links a')].every(a => document.querySelector(a.hash)), wide, report };
        window.scrollTo(0, 0);
        return result;
      })()`);
      reports.push({ viewport: [width, height], mobile, ...report });
      const displayedSources = await evaluate<string[]>("[...document.querySelectorAll('[data-fit]')].map(node => node.dataset.fitSource)");
      assert.ok(displayedSources.every(id => allowedIds.has(id)), "Every rendered source stays in the selected collection after resize");
      const detail = `at ${width}x${height} (mobile=${mobile}, ${report.report.mode}): ${report.report.reason ?? "no reason"}; regions ${report.report.regions.map(region => `${region.region}=${region.status}${region.status === "no-fit" ? `(${region.available.inline}x${region.available.block}, ${region.candidates} candidates)` : ""}`).join(" ")}`;
      assert.equal(report.scrollWidth, report.width, `No horizontal overflow ${detail}; wide: ${report.wide.join(", ") || "none"}`);
      assert.equal(report.scrollX, 0, `Page not scrolled sideways ${detail}`);
      assert.ok(report.idsUnique && report.anchors, `Navigation destinations survive source selection ${detail}`);
      assert.equal(report.report.mode, "canvas", `Composition mode ${detail}`);
      assert.equal(report.report.complete, true, `Source coverage ${detail}`);
      assert.equal(report.report.reason, null, `No source coverage errors ${detail}`);
      assert.equal(report.report.layout, width < 640 ? "mobile" : "spread", `CSS chooses the recipe ${detail}`);
      assert.equal(report.report.regions.length, width < 640 ? 8 : 12, `Only visible regions are fitted ${detail}`);
      assert.deepEqual(report.report.overflowRegions, [], `Overflowing regions ${detail}`);
      for (const region of report.report.regions) {
        if (region.status === "no-fit" || !region.lineBounds) continue;
        assert.ok(region.lines <= region.lineBounds[1], `${region.region} keeps its ${region.lineBounds.join("-")} line bound with ${region.lines} lines ${detail}`);
      }
      if (width >= 640) {
        const notes = report.report.regions.filter(region => region.region.startsWith("note-"));
        assert.ok(notes.every(region => region.status !== "no-fit" && region.measurement === "pretext" && region.spacing && region.prediction?.actualLines === 6), `Sideways notes use verified optimal Pretext breaks ${detail}`);
        const geometry = await evaluate<boolean>(`(() => {
          const box = area => document.querySelector('[data-area="' + area + '"]').getBoundingClientRect();
          const close = (a, b) => Math.abs(a - b) < 0.5;
          const panel = box('panel'), left = box('l-panel'), right = box('r-panel');
          // A note column follows its six fitted lines, at the fitted line-height of its text.
          const noteWidth = area => {
            const note = getComputedStyle(document.querySelector('[data-area="' + area + '"]'));
            const text = getComputedStyle(document.querySelector('[data-area="' + area + '"] [data-fit-text]'));
            return 6 * parseFloat(text.lineHeight) + parseFloat(note.paddingLeft) + parseFloat(note.paddingRight);
          };
          return close(document.querySelector('.label').getBoundingClientRect().width, document.documentElement.clientWidth)
            && ['note-left', 'note-right'].every(name => document.querySelector('[data-fit="' + name + '"] [data-fit-text]').querySelectorAll('[data-fit-line]').length === 6)
            && close(left.width, noteWidth('l-panel')) && close(right.width, noteWidth('r-panel'))
            && close(box('l-shout').top, panel.top) && close(box('r-shout').top, panel.top)
            && close(box('l-shout').bottom, left.top) && close(box('r-shout').bottom, right.top)
            && close(left.bottom, panel.bottom) && close(right.bottom, panel.bottom)
            && close(left.right, box('l-line').left) && close(box('l-line').right, panel.left)
            && close(panel.right, box('r-line').left) && close(box('r-line').right, right.left);
        })()`);
        assert.ok(geometry, `Spread regions share the expected edges ${detail}`);
      }
      if ([640, 1440].includes(width) && !mobile) {
        const spread = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }) as { data: string };
        await writeFile(join(tmpdir(), `label-pretext-${width}.png`), Buffer.from(spread.data, "base64"));
      }
    }
  }
  await resize(393);
  if (!process.argv.includes("--layout-only")) {
    // Measurement integration starts from its own visit, independent of the
    // source preferences accumulated while crossing layout breakpoints.
    await call("Page.navigate", { url });
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await evaluate<boolean>("Boolean(window.labelComposition)")) break;
      await pause(100);
    }
    integration = await evaluate<FittingReport>("import('/tests/browser-fit.js').then(module => module.checkFitting())");
    console.log(JSON.stringify({ integration }, null, 2));
  }
  const screenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }) as { data: string };
  await writeFile(join(tmpdir(), "label-pretext-393.png"), Buffer.from(screenshot.data, "base64"));

  await resize(700, 852, false);
  const selected = await evaluate<string>(`(() => {
    const target = document.querySelector('.label__story [data-fit-text]');
    const range = document.createRange(); range.selectNodeContents(target);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    return getSelection().toString();
  })()`);
  await resize(393, 852, false);
  // The browser path keeps soft hyphens in the DOM; compare the visible text.
  const visible = (text: string): string => text.replace(/\u00AD/g, "");
  assert.equal(visible(await evaluate("getSelection().toString()")), visible(selected), "Resizing preserves selected text");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true);
  await evaluate("getSelection().removeAllRanges()");
  for (const width of [393, 640]) {
    await resize(width, 852, false);
    const enlarged = await evaluate<{ mode: string; complete: boolean; reason: string | null; fits: boolean; verticalNotes: boolean }>(`(() => {
      document.documentElement.style.setProperty('--font-size-md', '32px');
      const report = labelComposition.refit();
      return { mode: report.mode, complete: report.complete, reason: report.reason,
        fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        verticalNotes: [...document.querySelectorAll('.label__note')].every(node => getComputedStyle(node).writingMode === 'vertical-rl') };
    })()`);
    const missing = await evaluate("labelComposition.report().regions.filter(region => region.status === 'no-fit')");
    assert.deepEqual(enlarged, { mode: "canvas", complete: true, reason: null, fits: true, verticalNotes: width >= 640 }, `Source coverage supports enlarged type at ${width}px; ${JSON.stringify(missing)}`);
    await evaluate("document.documentElement.style.removeProperty('--font-size-md'); labelComposition.refit()");
  }

  // Deliberately create an uncovered box: a failure reports its dimensions
  // while preserving the recipe, successful text fits and vertical notes.
  await resize(640, 852, false);
  const uncovered = await evaluate(`(() => {
    const story = document.querySelector('[data-fit="story"]');
    const panel = document.querySelector('[data-area="panel"]');
    const before = panel.getBoundingClientRect();
    story.style.height = '1px';
    const report = labelComposition.refit();
    const after = panel.getBoundingClientRect();
    story.style.removeProperty('height');
    labelComposition.refit();
    return { mode: report.mode, complete: report.complete,
      missing: report.regions.some(region => region.region === 'story' && region.status === 'no-fit' && region.available.block === 0),
      reason: report.reason?.includes('story'),
      geometry: Math.abs(after.width - before.width) < 0.5 && Math.abs(after.height - before.height) < 0.5,
      vertical: getComputedStyle(document.querySelector('[data-fit="note-left"]')).writingMode === 'vertical-rl' };
  })()`);
  assert.deepEqual(uncovered, { mode: "canvas", complete: false, missing: true, reason: true, geometry: true, vertical: true }, "Missing coverage is reported without changing the layout");
  await call("Emulation.setScriptExecutionDisabled", { value: true });
  await call("Page.navigate", { url });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate<boolean>("document.readyState === 'complete'")) break;
    await pause(100);
  }
  assert.equal(await evaluate("document.querySelector('.label').hasAttribute('data-composition')"), false);
  assert.equal(await evaluate("[...document.querySelectorAll('[data-fit-text]')].every(node => node.textContent.trim() && !node.textContent.includes('{{'))"), true, "Every original passage is readable without JavaScript");
  assert.equal(await evaluate("[...document.querySelectorAll('.work-links a')].every(node => node.textContent.trim() && document.querySelector(node.hash))"), true, "Navigation works without JavaScript");
  for (const width of [393, 640]) {
    // Disabled scripts cannot resolve resize()'s requestAnimationFrame promise.
    await call("Emulation.setDeviceMetricsOverride", { width, height: 852, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true, `No-JS layout stays within ${width}px`);
    assert.equal(await evaluate("[...document.querySelectorAll('.label__note')].every(node => getComputedStyle(node).writingMode === 'horizontal-tb')"), true, "Unfitted notes use readable horizontal text");
  }
  assert.deepEqual(exceptions, [], "No uncaught browser exceptions");
  console.log(`Passed viewport, selection, navigation, large-type and no-JS checks.\nArtifacts: ${reportPath}, label-pretext-393.png and label-pretext-640.png`);
} finally {
  // Write whatever was gathered, so a failed run still leaves its evidence.
  if (reports.length) await writeFile(reportPath, JSON.stringify({ reports, integration: integration ?? null }, null, 2));
  for (const task of pending.values()) clearTimeout(task.timer);
  socket?.close();
  if (chrome && chrome.exitCode === null && chrome.pid) {
    const closed = once(chrome, "exit");
    chrome.kill("SIGTERM");
    await closed;
  }
  server?.kill("SIGTERM");
  await rm(profile, { recursive: true, force: true });
}
