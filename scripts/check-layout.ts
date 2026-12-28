// Browser regression checks using an isolated installed Chrome and Node.
// No browser automation package or downloaded browser is needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { compileContent, ROOT, sourcesJSON } from "./compile.ts";
import { baseSourceId } from "../src/collection.ts";
import { coverageRules } from "../src/fit-rules.ts";
import { maxFlowLineSpread } from "../src/flow-search.ts";
import { visibleRegions } from "../src/layout-spec.ts";
import { recipeForViewport } from "../src/recipes.ts";
import { site } from "../src/site.ts";
import type { CompositionReport, CoverageReport } from "../src/composition.ts";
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
  typeScaleUniform: boolean;
  footerVisible: boolean;
  footerFullWidth: boolean;
  railsJustified: boolean;
  /** The label's data-composition attribute: canvas once the composition has run. */
  composition: string;
  /** Each composed column's painted spacing: the gaps above each member's text, and below the last. */
  columns: { name: string; tolerance: number; gapsAbove: number[]; foot: number }[];
  /** Center white panel's vertical rhythm: gaps above topics, above features, and below features. */
  panelGaps: { aboveTopics: number; aboveFeatures: number; belowFeatures: number } | null;
  /** Ribbon SVG arc metrics when visible in layout. */
  ribbon: { text: string; painted: number; usable: number; svgWidth: number; svgHeight: number; hostWidth: number } | null;
  coverage: CoverageReport;
  report: CompositionReport;
}

/* Copy the coverage check would have composed: each region or column that
   leaves more height than whole lines force, by recipe, with the line counts
   its pool lacks. Printed after the sweep; it does not fail the check. */
interface CoverageEntry {
  viewports: string[];
  /** Unused height beyond what whole lines force, per viewport. */
  unused: number[];
  /** Per member region, the line counts and lengths its pool lacks. */
  wanted: Map<string, Set<string>>;
}
const coverageGaps = new Map<string, CoverageEntry>();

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
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method} ${String(params.expression ?? "").slice(0, 180)}`)); }, 15000);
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
  await resize(375, 667, true);
  await call("Page.navigate", { url });
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await evaluate<boolean>("Boolean(window.labelComposition)")) { ready = true; break; }
    await pause(100);
  }
  assert.ok(ready, "Composition initialized");
  const initialMobile = await evaluate<{ textScale: number; complete: boolean; overflowRegions: string[] }>(
    "(() => { const r = window.labelComposition.report(); return { textScale: r.textScale, complete: r.complete, overflowRegions: r.overflowRegions }; })()",
  );
  assert.equal(initialMobile.textScale, 0.9, `Initial mobile 375x667 load must compute textScale=0.9 (got ${initialMobile.textScale})`);
  assert.equal(initialMobile.complete, true, "Initial mobile 375x667 load completes cleanly without manual refit");
  assert.deepEqual(initialMobile.overflowRegions, [], "Initial mobile 375x667 load has zero overflowing regions");
  const compiledCollection = JSON.parse(sourcesJSON(compileContent(root, { demo })));
  assert.deepEqual(await (await fetch(`${url}/content/sources.json`)).json(), compiledCollection, "Dev serves only the selected content mode");
  const allowedIds = new Set<string>(compiledCollection.sources.map((source: { id: string }) => source.id));
  const siteCopy = JSON.parse(await readFile(join(root, "content/site.json"), "utf8")) as { title: string };
  assert.equal(await evaluate("document.title"), siteCopy.title, "Page title comes from the content file");
  assert.equal(await evaluate('[...document.fonts].some(font => font.family === "Oswald" && font.status === "loaded")'), true, "Tests must measure the real Oswald font");
  const viewportCases: [number, number][] = [
    [757, 808], [320, 640], [361, 767], [375, 667], [390, 844], [393, 852], [414, 896], [430, 932], [440, 956], [430, 1040], [460, 832],
    [639, 832], [640, 832], [641, 832], [700, 852], [850, 1272], [899, 832],
    [900, 832], [900, 900], [1024, 768], [1024, 900], [1179, 832],
    [1180, 832], [1280, 720], [1280, 832], [1440, 900], [1920, 1080],
    ...Array.from({ length: 35 }, (_, index): [number, number] => [740 + index, 808]),
    [807, 763], [814, 763], [821, 763], [814, 756], [814, 770],
    [375, 640], [375, 694], [640, 640], [640, 667], [757, 667],
    [757, 1600], [393, 852],
  ];
  for (const mobile of [true, false]) {
    for (const [width, height] of viewportCases) {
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
        const roles = { 'text-display': '--font-size-xl', 'text-billboard': '--font-size-2xl', 'text-lead': '--font-size-lead',
          'text-title': '--font-size-lg', 'text-label': '--font-size-md', 'text-body': '--font-size-md',
          'text-caption': '--font-size-sm', 'text-shout': '--font-size-sm', 'text-note': '--font-size-xs',
          'text-wing': '--font-size-2xs' };
        const typed = [...document.querySelectorAll('.label ' + Object.keys(roles).map(role => '.' + role).join(', .label '))];
        const typeScaleUniform = typed.every(node => {
          const style = getComputedStyle(node);
          const role = Object.keys(roles).find(role => node.classList.contains(role));
          const px = parseFloat(style.fontSize);
          return px >= 11 - 0.001 && Math.abs(px - parseFloat(style.getPropertyValue(roles[role])) * report.textScale) < 0.0001;
        }) && [...document.querySelectorAll('[data-fit]:not([data-fit-mode="ribbon"]) [data-fit-text]')].every(node =>
          getComputedStyle(node).fontSize === getComputedStyle(node.parentElement).fontSize
          && !node.style.fontSize && !node.style.getPropertyValue('--fit-font-size'));
        const footer = document.querySelector('[data-fit="footer"]').getBoundingClientRect();
        const footerVisible = footer.height > 0 && footer.top >= -0.5 && footer.bottom <= innerHeight + 0.5;
        const railsJustified = [...document.querySelectorAll('.label__side')].every(node => {
          const style = getComputedStyle(node);
          const available = node.getBoundingClientRect().height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
          const lines = node.querySelectorAll('[data-fit-line]');
          if (lines.length !== 1 || lines[0].getAttribute('data-fit-line') !== 'justify') return false;
          const range = document.createRange();
          range.selectNodeContents(lines[0]);
          return Math.abs(range.getBoundingClientRect().height - available) <= 0.5;
        });
        // The painted leftover above each column member's text (excluding authored row-gap),
        // and the gap from the last block's text to the column's content foot.
        const columns = [...document.querySelectorAll('[data-fit-column][data-fit-column-status="composed"]')].map(column => {
          const style = getComputedStyle(column);
          const box = column.getBoundingClientRect();
          const top = box.top + (parseFloat(style.paddingTop) || 0);
          const bottom = box.bottom - (parseFloat(style.paddingBottom) || 0);
          const rowGap = parseFloat(style.rowGap) || 0;
          const texts = [...column.children].map(member => member.querySelector('[data-fit-text]').getBoundingClientRect());
          return { name: column.dataset.fitColumn, tolerance: parseFloat(style.getPropertyValue('--fit-share-tolerance')),
            gapsAbove: texts.map((rect, index) => rect.top - (index ? texts[index - 1].bottom + rowGap : top)),
            foot: bottom - texts.at(-1).bottom };
        });
        const panelEl = document.querySelector('[data-area="panel"]');
        const navEl = panelEl?.querySelector('.work-links');
        const topicsText = document.querySelector('[data-fit="topics"] [data-fit-text]');
        const featuresText = document.querySelector('[data-fit="features"] [data-fit-text]');
        const panelGaps = panelEl && navEl && topicsText && featuresText ? {
          aboveTopics: topicsText.getBoundingClientRect().top - navEl.getBoundingClientRect().bottom,
          aboveFeatures: featuresText.getBoundingClientRect().top - topicsText.getBoundingClientRect().bottom,
          belowFeatures: panelEl.getBoundingClientRect().bottom - featuresText.getBoundingClientRect().bottom,
        } : null;
        const ribbonHost = document.querySelector('[data-fit="hero-ribbon"]');
        const ribbonVisible = ribbonHost && ribbonHost.getClientRects().length > 0;
        const ribbonSvg = ribbonHost?.querySelector('[data-fit-ribbon]');
        const ribbonPath = ribbonHost?.querySelector('[data-fit-ribbon-path]');
        const ribbonTextPath = ribbonHost?.querySelector('[data-fit-text-path]');
        const ribbonInset = parseFloat(ribbonHost?.dataset.fitRibbonInset || '22');
        const ribbon = ribbonVisible && ribbonSvg && ribbonPath && ribbonTextPath ? {
          text: (ribbonTextPath.textContent || '').trim(),
          painted: ribbonTextPath.getComputedTextLength(),
          usable: ribbonPath.getTotalLength() - 2 * ribbonInset,
          svgWidth: ribbonSvg.getBoundingClientRect().width,
          svgHeight: ribbonSvg.getBoundingClientRect().height,
          hostWidth: ribbonHost.getBoundingClientRect().width,
        } : null;
        const footerFullWidth = Math.abs(footer.width - document.querySelector('.label').getBoundingClientRect().width) < 1;
        const result = { width: root.clientWidth, scrollWidth: root.scrollWidth, scrollX, footerVisible, footerFullWidth, railsJustified,
          composition: document.querySelector('.label').dataset.composition, columns, panelGaps, ribbon, coverage: labelComposition.coverage(),
          idsUnique: new Set(ids).size === ids.length,
          anchors: [...document.querySelectorAll('.work-links a')].length === 3 && [...document.querySelectorAll('.work-links a')].every(el => el.getAttribute('href')?.startsWith('/') && el.textContent.trim().length > 0), wide, typeScaleUniform, report };
        window.scrollTo(0, 0);
        return result;
      })()`);
      reports.push({ viewport: [width, height], mobile, ...report });
      const displayedSources = await evaluate<string[]>("[...document.querySelectorAll('[data-fit]')].map(node => node.dataset.fitSource)");
      assert.ok(displayedSources.every(id => allowedIds.has(baseSourceId(id))), "Every rendered source stays in the selected collection after resize");
      const detail = `at ${width}x${height} (mobile=${mobile}, ${report.composition}): ${report.report.reason ?? "no reason"}; regions ${report.report.regions.map(region => `${region.region}=${region.status}${region.status === "no-fit" ? `(${region.available.inline}x${region.available.block}, ${region.candidates} candidates)` : ""}`).join(" ")}`;
      assert.equal(report.scrollWidth, report.width, `No horizontal overflow ${detail}; wide: ${report.wide.join(", ") || "none"}`);
      assert.equal(report.scrollX, 0, `Page not scrolled sideways ${detail}`);
      assert.ok(report.footerVisible, `The entire footer stays inside the viewport ${detail}`);
      assert.ok(report.footerFullWidth, `The white footer bar spans edge to edge ${detail}`);
      assert.ok(report.railsJustified, `Both rails paint one justified line across their available height ${detail}`);
      const rails = report.report.regions.filter(region => region.region.startsWith("poetry-"));
      assert.ok(rails.every(region => region.status === "filled" && region.lines === 1 && region.fill >= 0.999
        && region.spacing !== null && region.spacing.maxGap <= 0.75), `Both rail sources meet the full-height spacing bounds ${detail}`);
      assert.equal(new Set(rails.map(region => region.status === "no-fit" ? null : region.source)).size, 2,
        `The symmetrical rails use distinct source texts ${detail}`);
      assert.ok(report.idsUnique && report.anchors, `Navigation destinations survive source selection ${detail}`);
      assert.ok(report.typeScaleUniform, `All text shares one scale and each fitted leaf inherits its size ${detail}`);
      assert.equal(report.composition, "canvas", `Composition mode ${detail}`);
      assert.equal(report.report.complete, true, `Source coverage ${detail}`);
      assert.equal(report.report.reason, null, `No source coverage errors ${detail}`);
      const expectedLayout = recipeForViewport(width, height);
      const expectedRegions = visibleRegions(site, expectedLayout).size;
      assert.equal(report.report.layout, expectedLayout, `CSS chooses the recipe ${detail}`);
      assert.equal(report.report.regions.length, expectedRegions, `Only visible regions are fitted ${detail}`);
      assert.deepEqual(report.report.overflowRegions, [], `Overflowing regions ${detail}`);
      if (report.panelGaps) {
        const { aboveTopics, aboveFeatures, belowFeatures } = report.panelGaps;
        assert.ok(aboveTopics >= 4 && aboveTopics <= 14, `Tight uniform gap above topics (${aboveTopics.toFixed(1)}px) ${detail}`);
        assert.ok(aboveFeatures >= 4 && aboveFeatures <= 14, `Tight uniform gap above features (${aboveFeatures.toFixed(1)}px) ${detail}`);
        assert.ok(belowFeatures >= 4 && belowFeatures <= 16, `Tight bottom margin below features (${belowFeatures.toFixed(1)}px) ${detail}`);
      }
      const topicsRegion = report.report.regions.find(region => region.region === "topics");
      const featuresRegion = report.report.regions.find(region => region.region === "features");
      if (topicsRegion && topicsRegion.status !== "no-fit" && featuresRegion && featuresRegion.status !== "no-fit") {
        assert.ok(featuresRegion.lines > topicsRegion.lines,
          `Lower center section (features: ${featuresRegion.lines}L) stays longer than topics (${topicsRegion.lines}L) ${detail}`);
      }
      // The arched ribbon is always present across all recipes and fills 100% of its allotted width.
      assert.ok(report.ribbon && report.ribbon.text.length > 0, `${expectedLayout} renders arched ribbon text ${detail}`);
      assert.ok(Math.abs(report.ribbon.svgWidth - report.ribbon.hostWidth) < 1, `Ribbon fills 100% of its allotted width (${report.ribbon.svgWidth.toFixed(1)} vs ${report.ribbon.hostWidth.toFixed(1)}) ${detail}`);
      assert.ok(report.ribbon.painted <= report.ribbon.usable + 1.5, `Ribbon text fits its curve (${report.ribbon.painted.toFixed(1)} <= ${report.ribbon.usable.toFixed(1)}) ${detail}`);
      assert.ok(report.ribbon.painted >= report.ribbon.usable * 0.6, `Ribbon text fills the arch (${report.ribbon.painted.toFixed(1)} / ${report.ribbon.usable.toFixed(1)}) ${detail}`);
      const bannerCheck = await evaluate<{ clippedX: boolean; gapAbove: number; gapBelow: number }>(`(() => {
        const svg = document.querySelector('[data-fit-ribbon]').getBoundingClientRect();
        const nameEl = document.querySelector('[data-fit="name"]');
        const nameBox = nameEl.getBoundingClientRect();
        const textBox = nameEl.querySelector('[data-fit-text]').getBoundingClientRect();
        const panel = document.querySelector('[data-area="panel"]').getBoundingClientRect();
        const archCenterBottom = svg.top + svg.height * (38 / 86.2193);
        return {
          clippedX: textBox.width > nameBox.width + 0.5,
          gapAbove: textBox.top - archCenterBottom,
          gapBelow: panel.top - textBox.bottom,
        };
      })()`);
      assert.equal(bannerCheck.clippedX, false, `Site title is never clipped horizontally ${detail}`);
      assert.ok(bannerCheck.gapAbove >= 8, `Site title keeps comfortable clearance below the ribbon arch (${bannerCheck.gapAbove.toFixed(1)}px) ${detail}`);
      assert.ok(bannerCheck.gapBelow >= 8, `Site title keeps comfortable clearance above the white panel (${bannerCheck.gapBelow.toFixed(1)}px) ${detail}`);
      if (width < 640) {
        const ribbonAligned = await evaluate<boolean>(`(() => {
          const intro = document.querySelector('[data-fit="intro"] [data-fit-text]').getBoundingClientRect();
          const svg = document.querySelector('[data-fit-ribbon]').getBoundingClientRect();
          return Math.abs(svg.left - intro.left) < 1 && Math.abs(svg.right - intro.right) < 1;
        })()`);
        assert.ok(ribbonAligned, `Mobile ribbon shares the same left/right inset as the text blocks ${detail}`);
      }
      if (expectedLayout.endsWith("-tall")) {
        const billboard = report.report.regions.find(region => region.region === "billboard");
        const billboardSub = report.report.regions.find(region => region.region === "billboard-sub");
        const storyLead = report.report.regions.find(region => region.region === "story-lead");
        assert.ok(billboard && billboard.status !== "no-fit", `Tall recipe fits BIG LETTER billboard ${detail}`);
        assert.ok(billboardSub && billboardSub.status !== "no-fit" && billboardSub.lines === 1, `Tall recipe fits single-line billboard-sub beneath billboard ${detail}`);
        assert.ok(storyLead && storyLead.status !== "no-fit", `Tall recipe fits larger uppercase story-lead above story ${detail}`);
        const tallGeometry = await evaluate<{ sameWidth: boolean; leadAboveStory: boolean; leadLarger: boolean; subBelowBillboard: boolean; billboardMatchesSubWidth: boolean; bbTextW: number; subTextW: number }>(`(() => {
          const lead = document.querySelector('[data-fit="story-lead"]');
          const story = document.querySelector('[data-fit="story"]');
          const bb = document.querySelector('[data-fit="billboard"]');
          const sub = document.querySelector('[data-fit="billboard-sub"]');
          const bbText = bb?.querySelector('[data-fit-text]');
          const subText = sub?.querySelector('[data-fit-text]');
          const lr = lead.getBoundingClientRect(), sr = story.getBoundingClientRect();
          const bbr = bb.getBoundingClientRect(), subr = sub.getBoundingClientRect();
          const bbTextW = bbText ? bbText.getBoundingClientRect().width : 0;
          const subTextW = subText ? subText.getBoundingClientRect().width : 0;
          return {
            sameWidth: Math.abs(lr.width - sr.width) < 1,
            leadAboveStory: lr.bottom <= sr.top + 1,
            leadLarger: parseFloat(getComputedStyle(lead).fontSize) > parseFloat(getComputedStyle(story).fontSize),
            subBelowBillboard: subr.top >= bbr.bottom - 1 && subr.height > 0,
            billboardMatchesSubWidth: Math.abs(bbTextW - subTextW) <= 3,
            bbTextW,
            subTextW,
          };
        })()`);
        assert.ok(tallGeometry.sameWidth, `story-lead matches story width ${detail}`);
        assert.ok(tallGeometry.leadAboveStory, `story-lead sits directly above story ${detail}`);
        assert.ok(tallGeometry.leadLarger, `story-lead uses a larger font size than story ${detail}`);
        assert.ok(tallGeometry.subBelowBillboard, `billboard-sub sits directly beneath billboard ${detail}`);
        assert.ok(tallGeometry.billboardMatchesSubWidth, `billboard fills full width matching billboard-sub (${tallGeometry.bbTextW.toFixed(1)} vs ${tallGeometry.subTextW.toFixed(1)}) ${detail}`);
      }
      if (expectedLayout.startsWith("wide") || expectedLayout.startsWith("poster")) {
        const wingTops = report.report.regions.filter(region => region.region.endsWith("-top"));
        const wingHeadings = report.report.regions.filter(region => region.region.includes("-heading"));
        const wingBodies = report.report.regions.filter(region => region.region.startsWith("wing-") && region.region.includes("-body"));
        assert.equal(wingTops.length, 2, `Both stacked wing top slots are fitted in ${expectedLayout} ${detail}`);
        assert.equal(wingHeadings.length, 3, `All 3 inner modular wing headings are fitted in ${expectedLayout} ${detail}`);
        assert.equal(wingBodies.length, 3, `Left lower body + two right modular body slots are fitted in ${expectedLayout} ${detail}`);
        assert.equal(new Set(wingTops.map(region => region.status === "no-fit" ? null : region.source)).size, 2, `Wing top slots choose distinct sources ${detail}`);
        assert.equal(new Set(wingHeadings.map(region => region.status === "no-fit" ? null : region.source)).size, wingHeadings.length, `All wing headings choose distinct sources ${detail}`);
        assert.equal(new Set(wingBodies.map(region => region.status === "no-fit" ? null : region.source)).size, 3, `Wing body slots choose distinct sources ${detail}`);
        if (expectedLayout.startsWith("poster")) {
          const flows = report.report.flows;
          assert.equal(flows.length, 2, `Both outer broadside columns compose as dynamic flows in ${expectedLayout} ${detail}`);
          assert.ok(flows.every(f => f.status === "composed" && [2, 4, 5].includes(f.items.length)),
            `Outer flows compose 2, 4, or 5 modular title+body items — never 3 (${flows.map(f => `${f.flow}:${f.status}(${f.items.length})`).join(", ")}) ${detail}`);
          for (const f of flows) {
            const counts = f.items.map(i => i.lines);
            const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
            assert.ok(Math.max(...counts) - Math.min(...counts) <= maxFlowLineSpread(mean),
              `Outer flow ${f.flow} splits into roughly equal-sized modules (${counts.join(", ")} lines) ${detail}`);
          }
          const allFlowSources = flows.flatMap(f => f.items.map(i => i.source));
          assert.equal(new Set(allFlowSources).size, allFlowSources.length, `Outer flow modules never repeat a source across left/right columns ${detail}`);
          const innerWingSources = new Set([...wingTops, ...wingBodies].map(r => r.status === "no-fit" ? null : r.source));
          assert.ok(allFlowSources.every(id => !innerWingSources.has(id)), `Outer flow modules stay distinct from inner wing sources ${detail}`);
        }
        const badgeCheck = await evaluate<{ leftFullWidth: boolean; rightHasBadge: boolean; qrFlushWithNote: boolean }>(`(() => {
          const leftWing = document.querySelector('[data-area="l-wing"]');
          const rightWing = document.querySelector('[data-area="r-wing"]');
          const leftNote = document.querySelector('[data-area="l-panel"]');
          const qr = leftWing?.querySelector('.wing-badge__svg');
          const style = leftWing ? getComputedStyle(leftWing) : null;
          const innerWidth = leftWing && style ? leftWing.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) : 0;
          const qrRect = qr?.getBoundingClientRect();
          const noteRect = leftNote?.getBoundingClientRect();
          return {
            leftFullWidth: Boolean(qrRect && Math.abs(qrRect.width - innerWidth) < 1 && Math.abs(qrRect.width - qrRect.height) < 1),
            rightHasBadge: Boolean(rightWing?.querySelector('.wing-badge, svg')),
            qrFlushWithNote: Boolean(qrRect && noteRect && Math.abs(qrRect.bottom - noteRect.bottom) < 0.5),
          };
        })()`);
        assert.ok(badgeCheck.leftFullWidth, `Left wing QR code is square and full width of its column ${detail}`);
        assert.equal(badgeCheck.rightHasBadge, false, `Right wing has no image/badge (pure modular text and titles) ${detail}`);
        assert.ok(badgeCheck.qrFlushWithNote, `Left wing QR code bottom aligns flush with l-panel white box ${detail}`);
      }
      for (const column of report.report.columns.filter(column => column.status === "composed")) {
        const painted = report.columns.find(entry => entry.name === column.column);
        assert.ok(painted, `${column.column} is painted as composed ${detail}`);
        // Every member stays within its allotment, and the others keep room for theirs.
        const members = Object.keys(column.designedShares);
        assert.ok(members.every(member => column.shares[member]! <= column.designedShares[member]! + painted.tolerance + 0.001),
          `${column.column} members stay under their upper share bounds ${JSON.stringify(column.shares)} ${detail}`);
        assert.ok(members.reduce((sum, member) => sum + Math.max(column.shares[member]!, column.designedShares[member]! - painted.tolerance), 0) <= 1.002,
          `${column.column} leaves every member its lower share bound ${detail}`);
        // Whole lines' leftover is shared equally above each member, and the last text meets the foot.
        assert.ok(Math.max(...painted.gapsAbove) - Math.min(...painted.gapsAbove) < 0.5,
          `${column.column} shares its leftover equally between its blocks: ${painted.gapsAbove.map(gap => gap.toFixed(1)).join(", ")} ${detail}`);
        assert.ok(Math.abs(painted.foot) < 0.5, `${column.column}'s last text meets the column's foot (${painted.foot.toFixed(2)}px) ${detail}`);
      }
      for (const gap of report.coverage.gaps) {
        const key = `${gap.name} in ${report.report.layout}`;
        const entry: CoverageEntry = coverageGaps.get(key) ?? { viewports: [], unused: [], wanted: new Map() };
        entry.viewports.push(`${width}x${height}`);
        entry.unused.push(gap.unused - gap.unavoidable);
        for (const member of gap.members) {
          const wanted = entry.wanted.get(member.region) ?? new Set<string>();
          for (const want of member.wanted) wanted.add(`${want.lines} lines at ${Math.round(member.measure)}px (about ${want.characters} characters)`);
          entry.wanted.set(member.region, wanted);
        }
        coverageGaps.set(key, entry);
      }
      if (demo && width === 814 && height === 763) {
        const intro = report.report.regions.find(region => region.region === "intro");
        const story = report.report.regions.find(region => region.region === "story");
        assert.ok(intro && intro.status !== "no-fit" && intro.lines >= 2 && intro.lines <= 3 && intro.fill >= 0.89,
          `The bio fills its bounded lines above the ribbon at its fixed font size ${detail}`);
        assert.ok(story && story.status === "filled" && story.fill >= 0.99,
          `The larger excerpt pool fills its available height ${detail}`);
      }
      for (const region of report.report.regions) {
        if (region.status === "no-fit" || !region.lineBounds) continue;
        assert.ok(region.lines <= region.lineBounds[1], `${region.region} keeps its ${region.lineBounds.join("-")} line bound with ${region.lines} lines ${detail}`);
      }
      if (width >= 640) {
        const notes = report.report.regions.filter(region => region.region.startsWith("note-"));
        assert.ok(notes.every(region => region.status !== "no-fit" && region.spacing && region.lines === 6), `Sideways notes use verified optimal Pretext breaks ${detail}`);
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
            && close(panel.right, box('r-line').left) && close(box('r-line').right, right.left)
            && Math.abs(document.querySelector('[data-fit="shout-left"] [data-fit-text]').getBoundingClientRect().width - left.width) <= 3
            && Math.abs(document.querySelector('[data-fit="shout-right"] [data-fit-text]').getBoundingClientRect().width - right.width) <= 3;
        })()`);
        assert.ok(geometry, `Spread regions share the expected edges ${detail}`);
      }
      if (((width === 375 && height === 667) || [430, 640, 757, 900, 1280, 1440, 1920].includes(width) || (width === 814 && height === 763)) && !mobile && height !== 1600) {
        // Full-page capture hides the scrollbar and changes the fitted width.
        // Capture the tested viewport so the artifact matches its report.
        const spread = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }) as { data: string };
        await writeFile(join(tmpdir(), `label-pretext-${width}${width === 375 ? "-667" : ""}.png`), Buffer.from(spread.data, "base64"));
      }
    }
  }
  // Match aspect ratios inside the bounds: every role, including Makes and
  // navigation, must grow by the same factor. Then change only height to
  // exercise automatic refitting without a width change or manual refit.
  const typeSizes = () => evaluate<{ scale: number; sizes: number[] }>(`({ scale: labelComposition.report().textScale,
    sizes: [...document.querySelectorAll('.label .text-display, .label .text-billboard, .label .text-lead, .label .text-title, .label .text-label, .label .text-body, .label .text-caption, .label .text-shout, .label .text-note, .label .text-wing')]
      .map(node => parseFloat(getComputedStyle(node).fontSize)) })`);
  await resize(400, 800, false);
  const smaller = await typeSizes();
  await resize(420, 840, false);
  const larger = await typeSizes();
  assert.ok(Math.abs(larger.scale / smaller.scale - 1.05) < 1e-9, "Proportional viewport resizing scales all text proportionally");
  assert.ok(larger.sizes.every((size, index) => Math.abs(size / smaller.sizes[index]! - 1.05) < 0.00001), "Every type role preserves its ratio during proportional resizing");
  await resize(420, 800, false);
  assert.ok((await typeSizes()).scale < larger.scale, "Height-only resizing automatically updates the shared scale");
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
    assert.deepEqual(integration.failures, [], `Measurement integration cases fail:\n${integration.failures.map(failure => `- ${failure.name}: ${failure.error}`).join("\n")}`);
  }
  const screenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }) as { data: string };
  await writeFile(join(tmpdir(), "label-pretext-393.png"), Buffer.from(screenshot.data, "base64"));

  await resize(700, 852, false);
  const selected = await evaluate<string>(`(() => {
    const target = document.querySelector('.label__story [data-fit-text]');
    const range = document.createRange(); range.selectNodeContents(target);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    return getSelection().toString();
  })()`);
  await resize(393, 852, false);
  // An uncovered selected passage may retain soft hyphens; compare visible text.
  const visible = (text: string): string => text.replace(/\u00AD/g, "");
  assert.equal(visible(await evaluate("getSelection().toString()")), visible(selected), "Resizing preserves selected text");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true);
  await evaluate("getSelection().removeAllRanges()");
  // Doubled body type keeps the spacing rules, so coverage may be missing.
  // The page must still contain every passage: no overflow, every region
  // readable, and uncovered regions at natural spacing rather than stretched.
  for (const width of [393, 640]) {
    await resize(width, 852, false);
    const enlarged = await evaluate<{ composition: string; fits: boolean; overflowRegions: string[]; readable: boolean; naturalGaps: boolean; verticalNotes: boolean; missing: string[] }>(`(() => {
      document.documentElement.style.setProperty('--font-size-md', '32px');
      const report = labelComposition.refit();
      const visible = [...document.querySelectorAll('[data-fit]')].filter(node => node.getClientRects().length);
      return { composition: document.querySelector('.label').dataset.composition,
        fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        overflowRegions: report.overflowRegions,
        readable: visible.every(node => node.querySelector('[data-fit-text]').textContent.trim().length > 0),
        naturalGaps: [...document.querySelectorAll('[data-fit-status="no-fit"] [data-fit-text]')].every(node => getComputedStyle(node).textAlignLast !== 'justify'),
        verticalNotes: [...document.querySelectorAll('.label__note')].every(node => getComputedStyle(node).writingMode === 'vertical-rl'),
        missing: report.regions.filter(region => region.status === 'no-fit').map(region => region.region) };
    })()`);
    const { missing, ...contained } = enlarged;
    assert.deepEqual(contained, { composition: "canvas", fits: true, overflowRegions: [], readable: true, naturalGaps: true, verticalNotes: width >= 640 }, `Enlarged type stays contained and readable at ${width}px`);
    console.log(`Enlarged type at ${width}px: ${missing.length ? `no coverage for ${missing.join(", ")}` : "every region covered"}.`);
    await evaluate("document.documentElement.style.removeProperty('--font-size-md'); labelComposition.refit()");
  }

  // Deliberately create an uncovered box: a failure reports its dimensions
  // while preserving the recipe, successful text fits and vertical notes.
  await resize(640, 852, false);
  const uncovered = await evaluate(`(() => {
    const story = document.querySelector('[data-fit="story"]');
    const panel = document.querySelector('[data-area="panel"]');
    const before = panel.getBoundingClientRect();
    story.style.flex = 'none';
    story.style.height = '0px';
    const report = labelComposition.refit();
    const after = panel.getBoundingClientRect();
    story.style.removeProperty('flex');
    story.style.removeProperty('height');
    labelComposition.refit();
    return { mode: document.querySelector('.label').dataset.composition, complete: report.complete,
      missing: report.regions.some(region => region.region === 'story' && region.status === 'no-fit'
        && region.available.block === 0 && region.fontSize > 0 && region.tags.includes('excerpt')
        && region.sourceLengths[0] > 0 && region.sourceLengths[1] >= region.sourceLengths[0]),
      reason: report.reason?.includes('story') && report.reason.includes('Compose source texts'),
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
  assert.equal(await evaluate("[...document.querySelectorAll('.work-links a')].length === 3 && [...document.querySelectorAll('.work-links a')].every(node => node.getAttribute('href')?.startsWith('/') && node.textContent.trim())"), true, "Work links render as real links without JavaScript");
  for (const width of [393, 640]) {
    // Disabled scripts cannot resolve resize()'s requestAnimationFrame promise.
    await call("Emulation.setDeviceMetricsOverride", { width, height: 852, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true, `No-JS layout stays within ${width}px`);
    assert.equal(await evaluate("[...document.querySelectorAll('.label__note')].every(node => getComputedStyle(node).writingMode === 'horizontal-tb')"), true, "Unfitted notes use readable horizontal text");
  }
  assert.deepEqual(exceptions, [], "No uncaught browser exceptions");
  if (coverageGaps.size) {
    console.log(`\nCoverage: copy that would fill unused height (listed when more than ${coverageRules.unusedLines} lines beyond what whole lines force):`);
    for (const [key, entry] of coverageGaps) {
      const viewports = [...new Set(entry.viewports)];
      console.log(`- ${key}: up to ${Math.max(...entry.unused).toFixed(0)}px at ${viewports.length} viewport${viewports.length === 1 ? "" : "s"} (${viewports.slice(0, 4).join(", ")}${viewports.length > 4 ? ", ..." : ""})`);
      for (const [region, wanted] of entry.wanted) if (wanted.size) console.log(`    ${region} needs ${[...wanted].slice(0, 3).join("; ")}`);
    }
  } else console.log("\nCoverage: every region and column is filled to within whole lines.");
  console.log(`Passed ${reports.length} viewport cases, footer visibility, selection, navigation, large-type and no-JS checks.\nArtifacts: ${reportPath}, label-pretext-375-667.png, label-pretext-{393,640,757,814,1440}.png`);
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
  await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}
