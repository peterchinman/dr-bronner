/**
 * Local CLI coverage audit across all declarative viewports in src/site.ts.
 * Spins up scripts/dev.ts (--no-demo --port 0), drives headless Chrome via CDP
 * with real Oswald + Pretext measurement, captures RegionGeometrySnapshot[] for
 * every viewport in auditViewportsForSpec(site), runs runSiteAudit(), and prints
 * either a human-readable audit table or --json output.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ROOT } from "./compile.ts";
import { auditViewportsForSpec, describeSiteCatalog } from "../src/layout-spec.ts";
import { site } from "../src/site.ts";
import type { FlowGeometrySnapshot, LengthBucket, PoolAudit, RegionGeometrySnapshot, SiteAuditReport } from "../src/audit.ts";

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

const { values } = parseArgs({
  options: {
    json: { type: "boolean", default: false },
    demo: { type: "boolean", default: false },
  },
});

const chromePath = process.env.CHROME_PATH || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  : "google-chrome");

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function padRight(text: string, width: number): string {
  return text.length >= width ? text : `${text}${" ".repeat(width - text.length)}`;
}

function padLeft(text: string, width: number): string {
  return text.length >= width ? text : `${" ".repeat(width - text.length)}${text}`;
}

function formatPercent(covered: number, total: number): string {
  if (total === 0) return "100%";
  return `${Math.round((covered / total) * 100)}%`;
}

function formatBucketTarget(bucket: LengthBucket): string {
  if (bucket.flexibleWidth) {
    return `up to ~${bucket.maxChars} chars (flexible single line)`;
  }
  const chars = bucket.minChars === bucket.maxChars
    ? `~${bucket.minChars} chars`
    : `~${bucket.minChars}–${bucket.maxChars} chars`;
  if (!bucket.targetLines) return `${chars} (single line)`;
  const [minL, maxL] = bucket.targetLines;
  const lines = minL === maxL ? `${minL} line${minL === 1 ? "" : "s"}` : `${minL}–${maxL} lines`;
  return `${chars} (${lines})`;
}

function formatHumanReport(report: SiteAuditReport): string {
  const catalog = describeSiteCatalog(site);
  const regionByName = new Map(catalog.regions.map(entry => [entry.name, entry]));
  const outstandingBuckets = report.pools.flatMap(pool =>
    pool.buckets.filter(bucket => bucket.outstandingCount > 0).map(bucket => ({ pool, bucket })),
  );
  const totalOutstandingTexts = outstandingBuckets.reduce((sum, item) => sum + item.bucket.outstandingCount, 0);

  const lines: string[] = [];
  lines.push(`Dr. Bronner Content Coverage Audit (${values.demo ? "demo copy" : "actual sources"})`);
  lines.push(`Viewports scanned: ${report.viewports.length}  |  Slot coverage: ${report.coveredSlots}/${report.totalSlots} (${formatPercent(report.coveredSlots, report.totalSlots)})  |  Outstanding texts needed: ${totalOutstandingTexts}`);
  lines.push("");

  // 1. Section & Pool Coverage Table
  interface TableRow {
    section: string;
    tag: string;
    sources: string;
    simultaneous: string;
    coverage: string;
    needed: string;
  }

  const rows: TableRow[] = report.pools.map((pool: PoolAudit) => {
    const labels = pool.regions.map(name => regionByName.get(name)?.label ?? name);
    const sectionText = labels.length <= 2
      ? labels.join(" / ")
      : `${labels[0]} (+${labels.length - 1} more)`;
    const neededCount = pool.buckets.reduce((sum, bucket) => sum + bucket.outstandingCount, 0);
    return {
      section: sectionText,
      tag: pool.flexibleWidth ? `${pool.tag} [flex]` : pool.tag,
      sources: String(pool.existingSources.length),
      simultaneous: `max ${pool.maxSimultaneous}`,
      coverage: `${pool.coveredSlots}/${pool.totalSlots} (${formatPercent(pool.coveredSlots, pool.totalSlots)})`,
      needed: neededCount > 0 ? `+${neededCount}` : "OK",
    };
  });

  const headers: TableRow = {
    section: "Section(s)",
    tag: "Tag Pool",
    sources: "Sources",
    simultaneous: "Distinct",
    coverage: "Coverage",
    needed: "Needed",
  };

  const widths = {
    section: Math.max(headers.section.length, ...rows.map(r => r.section.length)),
    tag: Math.max(headers.tag.length, ...rows.map(r => r.tag.length)),
    sources: Math.max(headers.sources.length, ...rows.map(r => r.sources.length)),
    simultaneous: Math.max(headers.simultaneous.length, ...rows.map(r => r.simultaneous.length)),
    coverage: Math.max(headers.coverage.length, ...rows.map(r => r.coverage.length)),
    needed: Math.max(headers.needed.length, ...rows.map(r => r.needed.length)),
  };

  const renderRow = (row: TableRow): string => [
    padRight(row.section, widths.section),
    padRight(row.tag, widths.tag),
    padLeft(row.sources, widths.sources),
    padLeft(row.simultaneous, widths.simultaneous),
    padLeft(row.coverage, widths.coverage),
    padLeft(row.needed, widths.needed),
  ].join("  ");

  lines.push("SECTION & POOL COVERAGE");
  lines.push(renderRow(headers));
  lines.push("-".repeat(renderRow(headers).length));
  for (const row of rows) lines.push(renderRow(row));

  // 2. Paired Title + Body Modules
  if (report.pairs.length > 0) {
    lines.push("");
    lines.push("PAIRED MODULES (TITLE + BODY)");
    for (const pair of report.pairs) {
      const heading = regionByName.get(pair.heading);
      const body = regionByName.get(pair.body);
      const headingLabel = heading ? `${heading.label} (${heading.tags.join(", ")}${heading.flexibleWidth ? ", flexible width" : ""})` : pair.heading;
      const bodyLabel = body ? `${body.label} (${body.tags.join(", ")})` : pair.body;
      lines.push(`- [${pair.containerArea}] ${headingLabel}  +  ${bodyLabel}`);
    }
  }

  // 3. Outstanding Text Length Buckets
  lines.push("");
  if (outstandingBuckets.length === 0) {
    lines.push("OUTSTANDING TEXTS NEEDED: None — every audited slot is covered cleanly.");
  } else {
    lines.push(`OUTSTANDING TEXTS NEEDED (${totalOutstandingTexts} text${totalOutstandingTexts === 1 ? "" : "s"} across ${outstandingBuckets.length} bucket${outstandingBuckets.length === 1 ? "" : "s"})`);
    for (const { pool, bucket } of outstandingBuckets) {
      const sectionNames = bucket.regionNames.map(name => regionByName.get(name)?.label ?? name).join(", ");
      const samples = bucket.sampleSlots
        .slice(0, 4)
        .map(slot => `${slot.recipe} ${slot.viewport[0]}×${slot.viewport[1]} (${slot.status})`)
        .join(", ");
      const extra = bucket.sampleSlots.length > 4 ? `, +${bucket.sampleSlots.length - 4} more` : "";
      lines.push(`- [${pool.tag}] Need ${bucket.outstandingCount} more (${bucket.coveredCount}/${bucket.neededCount} covered) — ${formatBucketTarget(bucket)}`);
      lines.push(`    Sections:  ${sectionNames}`);
      lines.push(`    Viewports: ${samples}${extra}`);
    }
  }

  return lines.join("\n");
}

async function runAuditCLI(): Promise<void> {
  const profile = await mkdtemp(join(tmpdir(), "dr-bronner-audit-"));
  const pending = new Map<number, PendingCall>();
  const exceptions: unknown[] = [];
  let socket: WebSocket | undefined;
  let sequence = 0;
  let server: ReturnType<typeof spawn> | undefined;
  let chrome: ReturnType<typeof spawn> | undefined;

  try {
    const devArgs = ["--disable-warning=ExperimentalWarning", "scripts/dev.ts", "--port", "0", ...(values.demo ? [] : ["--no-demo"])];
    server = spawn(process.execPath, devArgs, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    assert.ok(server.stdout, "Dev server stdout is piped");
    const [output] = await once(server.stdout, "data") as [Buffer];
    const url = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url, "Local dev server started");

    chrome = spawn(
      chromePath,
      ["--headless", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
      { stdio: "ignore" },
    );
    let launchError: Error | undefined;
    chrome.on("error", error => { launchError = error; });
    let port: string | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (launchError) throw launchError;
      try {
        port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0];
        break;
      } catch {}
      await pause(100);
    }
    assert.ok(port, "Chrome started; set CHROME_PATH if installed elsewhere");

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
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out: ${method} ${String(params.expression ?? "").slice(0, 180)}`));
      }, 20000);
      pending.set(id, { resolve, reject, timer });
      connection.send(JSON.stringify({ id, method, params }));
    });

    const evaluate = async <T = unknown>(expression: string): Promise<T> => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }) as EvaluateResult;
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value as T;
    };

    const resize = async (width: number, height: number, mobile: boolean): Promise<void> => {
      await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
      await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    };

    await call("Runtime.enable");
    await call("Network.enable");
    await call("Network.setCacheDisabled", { cacheDisabled: true });

    const viewports = auditViewportsForSpec(site);
    assert.ok(viewports.length > 0, "Site defines audit viewports");
    await resize(viewports[0]!.width, viewports[0]!.height, viewports[0]!.width < 640);
    await call("Page.navigate", { url });

    let ready = false;
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await evaluate<boolean>("Boolean(window.labelComposition)")) {
        ready = true;
        break;
      }
      await pause(100);
    }
    assert.ok(ready, "Composition initialized");
    const fontLoaded = await evaluate<boolean>('[...document.fonts].some(font => font.family === "Oswald" && font.status === "loaded")');
    assert.equal(fontLoaded, true, "Oswald font must be loaded before auditing");

    await evaluate(`(async () => {
      const [auditMod, siteMod, regionMod, collectionMod, geomMod, rulesMod, collection] = await Promise.all([
        import('/js/audit.js'),
        import('/js/site.js'),
        import('/js/region.js'),
        import('/js/collection.js'),
        import('/js/fit-geometry.js'),
        import('/js/fit-rules.js'),
        fetch('/content/sources.json').then(r => r.json()),
      ]);
      window.__auditContext = { auditMod, siteMod, regionMod, collectionMod, geomMod, rulesMod, collection };
    })()`);

    const allSnapshots: RegionGeometrySnapshot[] = [];
    const allFlowSnapshots: FlowGeometrySnapshot[] = [];
    for (const vp of viewports) {
      await resize(vp.width, vp.height, vp.width < 640);
      const { snapshots: viewportSnapshots, flowSnapshots: viewportFlowSnapshots } = await evaluate<{
        snapshots: RegionGeometrySnapshot[];
        flowSnapshots: FlowGeometrySnapshot[];
      }>(`(() => {
        const { auditMod, siteMod, regionMod, collectionMod, geomMod, rulesMod, collection } = window.__auditContext;
        const compReport = window.labelComposition.refit();
        const activeRecipe = siteMod.site.recipes.find(r => r.name === compReport.layout) ?? null;
        const nodes = [...document.querySelectorAll('[data-fit]')].filter(el => el.getClientRects().length > 0);
        const snapshots = [];
        for (const el of nodes) {
          const name = el.dataset.fit;
          const def = siteMod.site.regions[name];
          if (!def) continue;
          const region = regionMod.createRegion(el, collectionMod.regionPool(collection, name), def.ribbon ?? null);
          const input = regionMod.readFitInput(region, {
            override: activeRecipe?.overrides?.[name],
            textScale: compReport.textScale,
          });
          let ribbon;
          if (def.mode === 'ribbon') {
            const svg = el.querySelector('[data-fit-ribbon]');
            const vb = (svg?.getAttribute('viewBox') || '').trim().split(/\\s+/).map(Number);
            const viewBoxWidth = Number.isFinite(vb[2]) && vb[2] > 0 ? vb[2] : (def.ribbon?.width ?? 627);
            const insetAttr = parseFloat(el.dataset.fitRibbonInset || '');
            const inset = Number.isFinite(insetAttr) ? insetAttr : (def.ribbon?.inset ?? 20);
            ribbon = { viewBoxWidth, inset };
          }
          snapshots.push(auditMod.extractSnapshotFromRegion(region, input, {
            spec: siteMod.site,
            recipe: compReport.layout,
            viewport: [${vp.width}, ${vp.height}],
            ribbon,
          }));
        }
        const flowSnapshots = [];
        for (const flowEl of [...document.querySelectorAll('[data-fit-flow]')].filter(el => el.getClientRects().length > 0)) {
          const flowName = flowEl.dataset.fitFlow;
          const flowDef = siteMod.site.flows?.[flowName];
          if (!flowDef) continue;
          const cStyle = getComputedStyle(flowEl);
          const space = geomMod.contentSize(cStyle);
          const hEl = flowEl.querySelector('[data-fit-flow-heading]');
          const bEl = flowEl.querySelector('[data-fit-flow-body]');
          if (!hEl || !bEl || space.inline <= 1 || space.block <= 1) continue;
          const hStyle = getComputedStyle(hEl);
          const bStyle = getComputedStyle(bEl);
          const hSize = parseFloat(hStyle.fontSize) || 12;
          const hLH = parseFloat(hStyle.lineHeight) || hSize;
          const bSize = parseFloat(bStyle.fontSize) || 10;
          const bLH = parseFloat(bStyle.lineHeight) || bSize * 1.15;
          const divEl = flowEl.querySelector('.wing-divider');
          const lang = flowEl.closest('[lang]')?.lang || document.documentElement.lang || 'en';
          flowSnapshots.push({
            recipe: compReport.layout,
            viewport: [${vp.width}, ${vp.height}],
            flow: flowName,
            area: flowDef.area,
            tags: [...flowDef.tags],
            inline: space.inline,
            block: space.block,
            gap: parseFloat(cStyle.rowGap) || 0,
            dividerHeight: divEl ? Math.max(1, divEl.getBoundingClientRect().height) : 1,
            heading: {
              style: { fontStyle: hStyle.fontStyle, fontWeight: hStyle.fontWeight, fontFamily: hStyle.fontFamily, textTransform: hStyle.textTransform },
              size: hSize,
              baseTracking: parseFloat(hStyle.letterSpacing) || 0,
              baseLeading: hLH / hSize,
              profile: rulesMod.fitProfiles[flowDef.headingProfile ?? 'label'],
              language: lang,
              outerHeight: geomMod.outerBlockSize(hStyle, hLH),
            },
            body: {
              style: { fontStyle: bStyle.fontStyle, fontWeight: bStyle.fontWeight, fontFamily: bStyle.fontFamily, textTransform: bStyle.textTransform },
              size: bSize,
              baseTracking: parseFloat(bStyle.letterSpacing) || 0,
              baseLeading: bLH / bSize,
              profile: rulesMod.fitProfiles[flowDef.bodyProfile ?? 'note'],
              optimizeBreaks: bStyle.textAlign === 'justify',
              language: lang,
              outerEdges: geomMod.outerBlockSize(bStyle, 0),
            },
            minItems: flowDef.minItems ?? 1,
            maxItems: flowDef.maxItems ?? 5,
            ...(flowDef.itemCounts ? { itemCounts: flowDef.itemCounts } : {}),
          });
        }
        return { snapshots, flowSnapshots };
      })()`);
      allSnapshots.push(...viewportSnapshots);
      allFlowSnapshots.push(...viewportFlowSnapshots);
    }

    const report = await evaluate<SiteAuditReport>(`(() => {
      const { auditMod, siteMod, collection } = window.__auditContext;
      const snapshots = ${JSON.stringify(allSnapshots)};
      const flowSnapshots = ${JSON.stringify(allFlowSnapshots)};
      return auditMod.runSiteAudit(siteMod.site, snapshots, collection, window.labelComposition.measurer, flowSnapshots);
    })()`);

    assert.deepEqual(exceptions, [], `Uncaught browser exceptions: ${JSON.stringify(exceptions)}`);

    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatHumanReport(report));
    }
  } finally {
    for (const task of pending.values()) clearTimeout(task.timer);
    socket?.close();
    if (chrome && chrome.exitCode === null && chrome.pid) {
      const closed = once(chrome, "exit");
      chrome.kill("SIGTERM");
      await closed;
    }
    server?.kill("SIGTERM");
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

await runAuditCLI();
