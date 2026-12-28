// Executed in the real page by scripts/check-layout.ts, bundled by the dev
// server together with the page so both share one copy of every module.
// Each case is independent: it builds its own fixtures, which the harness
// removes afterwards, and a failing case does not stop the others.
import { materializeLineRange, walkLineRanges } from "@chenglou/pretext";
import { createMeasurer, transformText } from "../src/text-measure.ts";
import type { Measurer, MeasurementStats } from "../src/text-measure.ts";
import { createColumn, createRegion, fitRegion, LINE_ATTRIBUTE, readColumnInput, readFitInput } from "../src/region.ts";
import { fitColumn } from "../src/column-search.ts";
import { applyFit, overflowsRegion, showPassage } from "../src/render.ts";
import { containedSource, fitCandidates } from "../src/fit-search.ts";
import { fitProfiles, justificationRules } from "../src/fit-rules.ts";
import { lineNaturalWidth } from "../src/line-breaks.ts";
import { loadCollection } from "../src/content.ts";
import { regionPool, sourceText } from "../src/collection.ts";
import type { Collection, Source } from "../src/collection.ts";
import type { CompositionReport, FitReport, LabelComposition, RegionReport } from "../src/composition.ts";

export interface FittingReport {
  passed: string[];
  failures: { name: string; error: string }[];
  corpusCases: number;
  breakpointCases: number;
  breakpointReplacements: number;
  /** Largest difference between Pretext's predicted greedy lines and the browser's. */
  maxAcceptedWidthError: number;
  /** Largest difference between the breaker's line widths and Pretext's own greedy lines. */
  maxArithmeticError: number;
  /** Largest difference between a justified line's painted width and its measure on the page. */
  maxJustifiedWidthError: number;
  optimizedLines: number;
  uncachedPreparationMs: number;
  warmMedianMs: number;
  cache: MeasurementStats;
}

type Metrics = Pick<FittingReport, "corpusCases" | "breakpointCases" | "breakpointReplacements"
  | "maxAcceptedWidthError" | "maxArithmeticError" | "maxJustifiedWidthError" | "optimizedLines">;

interface Context {
  composition: LabelComposition;
  collection: Collection;
  /** The fixtures' own measurer, so their measurements never touch the page's cache. */
  measurer: Measurer;
  /** The page's cold and warm compositions at 393px, measured before any case runs. */
  first: CompositionReport;
  warm: CompositionReport;
  metrics: Metrics;
  /** Append an element to the page for this case; the harness removes it afterwards. */
  attach<T extends HTMLElement>(element: T): T;
}

type Case = readonly [name: string, run: (context: Context) => void | Promise<void>];

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const fitted = (report: RegionReport | undefined): report is FitReport => report !== undefined && report.status !== "no-fit";

function naturalLines(element: Element): number[] {
  const range = document.createRange();
  range.selectNodeContents(element);
  const lines: { top: number; left: number; right: number }[] = [];
  for (const rect of range.getClientRects()) {
    if (!rect.width || !rect.height) continue;
    let line = lines.find(line => Math.abs(line.top - rect.top) < 1);
    if (!line) lines.push(line = { top: rect.top, left: rect.left, right: rect.right });
    line.left = Math.min(line.left, rect.left);
    line.right = Math.max(line.right, rect.right);
  }
  return lines.map(line => line.right - line.left);
}

/** A region fixture: a host carrying data-fit and the given style, with one text leaf. */
function regionFixture(context: Context, { name, css, text = "", mode, profile, className }: {
  name: string; css: string; text?: string; mode?: "line"; profile?: string; className?: string;
}, parent?: HTMLElement): { host: HTMLElement; leaf: HTMLElement } {
  const host = document.createElement("div");
  host.dataset.fit = name;
  if (mode) host.dataset.fitMode = mode;
  if (profile) host.dataset.fitProfile = profile;
  if (className) host.className = className;
  host.style.cssText = css;
  const leaf = document.createElement("p");
  leaf.dataset.fitText = "";
  leaf.textContent = text;
  host.append(leaf);
  if (parent) parent.append(host);
  else context.attach(host);
  return { host, leaf };
}

const sourceById = (collection: Collection, id: string): Source => {
  const source = collection.sources.find(candidate => candidate.id === id);
  check(source, `The source ${id} exists`);
  return source;
};

const cases: Case[] = [
  ["warm refits reuse prepared text and layouts and repeat the same composition", ({ first, warm }) => {
    check(first.cache.misses > 0 && warm.cache.misses === first.cache.misses, "Warm refits reuse prepared text");
    check(warm.cache.hits > first.cache.hits, "Prepared cache is used");
    check(warm.cache.layoutHits > first.cache.layoutHits, "A refit at unchanged geometry reuses its paragraph searches");
    check(JSON.stringify(first.regions) === JSON.stringify(warm.regions), "Repeated fitting is stable");
  }],

  ["the page's paragraphs and single lines take optimal breaks", ({ warm }) => {
    const paragraphs = warm.regions.filter(region => ["intro", "topics", "features", "story"].includes(region.region));
    check(paragraphs.length === 4 && paragraphs.every(region => fitted(region) && region.spacing !== null), "All four justified paragraphs use optimal Pretext breaks");
    const singleLines = warm.regions.filter(region => ["name", "footer", "poetry-left", "poetry-right"].includes(region.region));
    check(singleLines.length === 4 && singleLines.every(region => fitted(region) && region.lines === 1), "Horizontal and vertical single lines use Pretext");
    const justifiedLines = singleLines.filter(region => region.region !== "name");
    check(justifiedLines.every(region => fitted(region) && region.status === "filled" && region.fill >= 0.999 && region.spacing !== null), "Rails and footer use bounded Pretext justification");
    check(warm.regions.every(region => !fitted(region) || Math.abs(Object.values(region.terms).reduce((sum, value) => sum + value, 0) - region.score) < 0.05),
      "Each report's penalty terms add up to its score");
  }],

  ["the page paints exactly the chosen lines, and copying yields the plain passage", ({ warm, collection, metrics }) => {
    for (const report of warm.regions.filter(region => ["intro", "topics", "features", "story"].includes(region.region))) {
      check(fitted(report) && report.spacing, `${report.region} has optimal breaks`);
      const target = document.querySelector<HTMLElement>(`[data-fit="${report.region}"] [data-fit-text]`);
      check(target, `${report.region} is on the page`);
      const spans = [...target.querySelectorAll<HTMLElement>(`[${LINE_ATTRIBUTE}]`)];
      check(spans.length === report.lines, `${report.region} renders ${report.lines} line spans`);
      const tops = new Set(spans.map(span => Math.round(span.getBoundingClientRect().top)));
      check(tops.size === spans.length, `${report.region} puts each line span on its own line`);
      for (const span of spans) {
        const [width] = naturalLines(span);
        const measure = span.getBoundingClientRect().width;
        if (span.getAttribute(LINE_ATTRIBUTE) === "justify") metrics.maxJustifiedWidthError = Math.max(metrics.maxJustifiedWidthError, Math.abs((width ?? 0) - measure));
        check((width ?? 0) <= measure + 0.1, `${report.region} line stays inside its measure`);
        metrics.optimizedLines++;
      }
      check(spans.slice(-1).every(span => span.getAttribute(LINE_ATTRIBUTE) === "justify" || !span.textContent?.includes(" ")), `${report.region} justifies its last line`);
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = getSelection();
      check(selection, "The page has a selection object");
      selection.removeAllRanges();
      selection.addRange(range);
      const copied = selection.toString();
      selection.removeAllRanges();
      // Chrome copies text as transformed by CSS, so an uppercase region copies in capitals.
      const expected = transformText(sourceText(sourceById(collection, report.source)).replace(/­/g, ""), getComputedStyle(target).textTransform, "en");
      check(copied === expected, `Copying ${report.region} yields the passage without line breaks, hyphens or soft hyphens (${JSON.stringify(copied.slice(0, 60))})`);
    }
    check(metrics.maxJustifiedWidthError <= 0.5, `Justified lines reach the measure (worst error ${metrics.maxJustifiedWidthError}px)`);
  }],

  ["Pretext predicts the browser's greedy lines, and the breaker reproduces Pretext's arithmetic", context => {
    // An independent DOM comparison exercises punctuation, transforms, tracking,
    // long-word wrapping and fractional boxes rather than only the chosen copy.
    const { measurer, metrics } = context;
    const { host, leaf } = regionFixture(context, { name: "corpus",
      css: 'position:fixed;top:0;left:0;visibility:hidden;contain:layout style paint;font:400 16px/20px "Oswald";font-synthesis:none;white-space:normal;text-align:start;text-wrap:wrap;overflow-wrap:break-word;' });
    for (const text of [
      "He’d sit with a sign: “ASK ME FOR A POEM”. More than 10,000 people.",
      "Language, body, cities, strangers, desire, physics, light, love.",
      "dis­tance dis­tance dis­tance dis­tance",
      "SupercalifragilisticexpialidociousAndAnotherLongWord",
      "officiis affinity difficult office efficient fifty flowers ffi ff fi fl ffl",
      "AVATAR To Wa Yo — punctuation and curly quotes: “affinity”.",
    ]) {
      for (const width of [111.375, 313, 373]) {
        for (const tracking of [-0.32, 0, 0.192]) {
          for (const size of [15.2, 16, 16.4, 16.8, 32]) {
            host.style.fontSize = `${size}px`;
            leaf.textContent = text;
            host.style.width = `${width}px`;
            host.style.letterSpacing = `${tracking}px`;
            host.style.textTransform = text.startsWith("Language") ? "uppercase" : "none";
            const style = getComputedStyle(host);
            const request = { text, style, size, tracking, width, language: "en" };
            const predicted = measurer.measureText(request);
            // The breaker's width arithmetic must reproduce Pretext's own lines,
            // including tracking after the last grapheme and discretionary hyphens.
            const prepared = measurer.prepared(request);
            walkLineRanges(prepared, width, line => {
              if (line.start.graphemeIndex || line.end.graphemeIndex) return;
              const skipped = (index: number): boolean => ["space", "soft-hyphen", "zero-width-break"].includes(prepared.kinds[index] ?? "");
              let start = line.start.segmentIndex;
              while (start < line.end.segmentIndex && skipped(start)) start++;
              let end = line.end.segmentIndex;
              const hyphenated = end > 0 && end < prepared.kinds.length && prepared.kinds[end - 1] === "soft-hyphen";
              while (end > start && skipped(end - 1)) end--;
              metrics.maxArithmeticError = Math.max(metrics.maxArithmeticError, Math.abs(lineNaturalWidth({ ...prepared, widthCorrection: undefined }, start, end, hyphenated) - line.width));
            });
            const actual = naturalLines(leaf);
            const maxWidthError = Math.max(...actual) - predicted.inline;
            const lastWidthError = (actual.at(-1) ?? 0) - predicted.lastLineWidth;
            const differs = predicted.lines !== actual.length || Math.abs(maxWidthError) > 0.5 || Math.abs(lastWidthError) > 0.5;
            if (differs) {
              const ranges: { text: string; width: number }[] = [];
              walkLineRanges(prepared, width, line => ranges.push(materializeLineRange(prepared, line)));
              throw new Error(`Pretext geometry differs at ${width}px/${tracking}/${size}px: ${text}; predicted ${JSON.stringify(predicted)}, actual ${JSON.stringify(actual)}, ranges ${JSON.stringify(ranges)}`);
            }
            metrics.maxAcceptedWidthError = Math.max(metrics.maxAcceptedWidthError, Math.abs(maxWidthError));
            metrics.corpusCases++;
          }
        }
      }
    }
    check(metrics.maxArithmeticError < 1e-6, `Breaker widths match Pretext's lines (worst difference ${metrics.maxArithmeticError}px)`);
  }],

  ["a difficult width is covered by another passage at the same font size", context => {
    // Exercise fractional measures and boxes taller than the copy.
    const { collection, measurer, metrics } = context;
    for (const [id, minWidth, maxWidth, height] of [
      ["lorem-bio-260", 714.375, 784.375, 66],
      ["lorem-features-300", 403.375, 449.375, 130],
      ["lorem-excerpt-1200", 734.375, 750.375, 1800],
    ] as const) {
      const source = sourceById(collection, id);
      const { host, leaf } = regionFixture(context, { name: "breakpoint-regression", text: sourceText(source),
        css: `position:fixed;left:-2000px;top:0;height:${height}px;font:400 16px/1.4 "Oswald";text-align:justify;` });
      const pool = collection.sources.filter(candidate => candidate.tags.some(tag => source.tags.includes(tag)));
      const others = new Set(pool.filter(candidate => candidate.id !== id).map(candidate => candidate.id));
      const region = createRegion(host, { sources: pool, defaultId: id });
      for (let width = minWidth; width <= maxWidth; width += 0.5) {
        host.style.width = `${width}px`;
        let fit = fitRegion(region, measurer, { exclude: others });
        if (!fit) { fit = fitRegion(region, measurer); metrics.breakpointReplacements++; }
        check(fit?.layout, `${id} fits at ${width}px`);
        check(fit.size === 16, `${id}: a difficult width cannot change the font size`);
        applyFit(region, fit);
        check(!overflowsRegion(region), `${id} renders inside ${width}px`);
        const spans = [...leaf.querySelectorAll<HTMLElement>(`[${LINE_ATTRIBUTE}]`)];
        check(spans.length === fit.lines, `${id} preserves the planned line count`);
        for (const span of spans) {
          const lines = naturalLines(span);
          check(lines.length === 1, `${id}: a planned line must never wrap again`);
          check(span.textContent?.includes(" ") || lines[0]! >= width * justificationRules.minLineFill, `${id}: no isolated word creates a spare line`);
        }
        check(fit.layout.spacing.maxGap <= justificationRules.maxGap, `${id}: every gap, including the last line, stays bounded`);
        metrics.breakpointCases++;
      }
      host.remove();
    }
  }],

  ["an overwide single line fails instead of shrinking", context => {
    const { measurer } = context;
    const { host, leaf } = regionFixture(context, { name: "fixed-size", mode: "line", text: "Lorem ipsum dolor sit amet.",
      css: 'position:fixed;left:-2000px;height:30px;font:400 16px/20px "Oswald";' });
    const minimum = measurer.measureSingleLine({ text: leaf.textContent ?? "", style: getComputedStyle(host), size: 16,
      tracking: fitProfiles.body.tracking[0] * 16, width: Infinity, language: "en" }).inline;
    const region = createRegion(host);
    host.style.width = `${minimum * 0.98}px`;
    check(fitRegion(region, measurer) === null, "An overwide line cannot shrink its font to fit");
    host.style.width = `${minimum + 1}px`;
    const fit = fitRegion(region, measurer);
    check(fit?.size === 16, "The wider line uses exactly the authored font size");
    applyFit(region, fit);
    check(getComputedStyle(leaf).fontSize === "16px" && !leaf.style.getPropertyValue("--fit-font-size"), "Rendering never writes a per-block size override");
  }],

  ["justified single lines use one whole passage along either axis", context => {
    // They reject insufficient copy instead of leaving it centered or over-spaced.
    const { collection, measurer } = context;
    const canvas = context.attach(document.createElement("div"));
    canvas.className = "label";
    canvas.dataset.composition = "canvas";
    canvas.style.cssText = "position:fixed;left:-2000px;display:block;";
    const railPool = regionPool(collection, "poetry-left");
    const { host, leaf } = regionFixture(context, { name: "justified-line", mode: "line", profile: "rail", className: "text-justify",
      text: sourceText(sourceById(collection, railPool.defaultId)),
      css: 'font:600 13px/13px "Oswald";letter-spacing:1.56px;text-transform:uppercase;text-orientation:sideways;' }, canvas);
    const region = createRegion(host, railPool);
    for (const vertical of [false, true]) {
      host.style.writingMode = vertical ? "vertical-rl" : "horizontal-tb";
      host.style.width = vertical ? "34px" : "415px";
      host.style.height = vertical ? "415px" : "34px";
      host.style.padding = vertical ? "6px 0" : "0 6px";
      const used = new Set<string>();
      for (let side = 0; side < 2; side++) {
        const fit = fitRegion(region, measurer, { exclude: used });
        check(fit?.layout && fit.lines === 1 && fit.fill >= 0.999, "A whole passage fills one justified line");
        check(fit.layout.lines[0]?.justified && fit.layout.spacing.maxGap <= justificationRules.maxGap, "Single-line gaps obey the paragraph spacing bounds");
        applyFit(region, fit);
        check(!overflowsRegion(region), "Justified single-line text stays inside its logical measure");
        const range = document.createRange();
        range.selectNodeContents(leaf.querySelector(`[${LINE_ATTRIBUTE}]`)!);
        const painted = range.getBoundingClientRect();
        check(Math.abs((vertical ? painted.height : painted.width) - 403) <= 0.5, "Painted single-line text reaches both ends of its measure");
        check(getComputedStyle(leaf).fontSize === "13px" && !leaf.style.fontSize, "Justification preserves the inherited font size");
        used.add(fit.sourceId);
      }
      check(used.size === 2, "Two symmetrical lines find distinct source texts");
      for (const text of ["Lorem ipsum.", "Lorem ipsum dolor sit amet. ".repeat(20)]) {
        const missing = createRegion(host, { defaultId: "missing", sources: [{ id: "missing", tags: ["poem-line"], text }] });
        check(fitRegion(missing, measurer) === null, "Short or oversized sources report missing justified-line coverage");
      }
      const word = "Loremipsum".repeat(4);
      const width = measurer.measureSingleLine({ text: word, style: getComputedStyle(host), size: 13, tracking: 1.56, width: Infinity, language: "en" }).inline;
      host.style.setProperty(vertical ? "height" : "width", `${width / 0.9 + 12}px`);
      const loneWord = createRegion(host, { defaultId: "word", sources: [{ id: "word", tags: ["poem-line"], text: word }] });
      check(fitRegion(loneWord, measurer) === null, "A lone word occupying 90% of the rail cannot bypass full-height justification");
    }
  }],

  ["an uncovered region shows a contained passage at natural spacing, inside its box", context => {
    const { measurer } = context;
    const canvas = context.attach(document.createElement("div"));
    canvas.className = "label";
    canvas.dataset.composition = "canvas";
    canvas.style.cssText = "position:fixed;left:-2000px;display:block;width:300px;";
    const { host, leaf } = regionFixture(context, { name: "uncovered-line", mode: "line", profile: "footer", className: "text-justify",
      css: 'width:300px;height:24px;font:600 16px/20px "Oswald";' }, canvas);
    const region = createRegion(host, { defaultId: "long", sources: [
      { id: "long", tags: ["footer"], text: "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor." },
      { id: "short", tags: ["footer"], text: "Lorem ipsum" },
      { id: "medium", tags: ["footer"], text: "Lorem ipsum dolor" },
    ] });
    const input = readFitInput(region);
    check(fitCandidates(input, measurer) === null, "No passage meets the spacing rules");
    const shown = containedSource(input, measurer);
    check(shown === "medium", `The fullest contained passage is shown (${shown})`);
    showPassage(region, shown, "no-fit", { preserveGeometry: true });
    check(!overflowsRegion(region), "The uncovered passage stays inside its region");
    check(getComputedStyle(leaf).textAlignLast !== "justify", "Its gaps keep their natural width");
    const range = document.createRange();
    range.selectNodeContents(leaf);
    check(range.getBoundingClientRect().width < 299, "The gap reads as unused space");
  }],

  ["a column gives each member its designed share, then composes them to fill it", context => {
    const { collection, measurer } = context;
    const canvas = context.attach(document.createElement("div"));
    canvas.className = "label";
    canvas.dataset.composition = "canvas";
    canvas.style.cssText = "position:fixed;left:-2000px;top:0;display:block;width:313px;";
    const column = document.createElement("div");
    column.dataset.fitColumn = "fixture";
    column.style.cssText = "height:260px;row-gap:8px;--fit-share-tolerance:0.15;";
    canvas.append(column);
    const css = (share: number) => `font:400 16px/1.4 "Oswald";text-align:justify;padding-top:10px;--fit-share:${share};`;
    const upper = regionFixture(context, { name: "column-upper", css: css(0.425) }, column);
    const lower = regionFixture(context, { name: "column-lower", css: css(0.575) }, column);
    const pool = (prefix: string) => collection.sources.filter(source => source.id.startsWith(prefix));
    const bios = pool("lorem-bio-");
    const excerpts = pool("lorem-excerpt-");
    const regions = [createRegion(upper.host, { sources: bios, defaultId: bios[0]!.id }), createRegion(lower.host, { sources: excerpts, defaultId: excerpts[0]!.id })];
    const model = createColumn(column, regions);
    const input = readColumnInput(model, regions.map(region => readFitInput(region)));
    check(Math.abs(input.height - (260 - 8 - 20)) < 0.01, `The column's text height excludes its gap and the members' padding (${input.height}px)`);
    const content = (host: HTMLElement) => host.getBoundingClientRect().height - 10;
    check(Math.abs(content(upper.host) - 0.425 * input.height) < 0.5 && Math.abs(content(lower.host) - 0.575 * input.height) < 0.5,
      `Before composing, each member takes exactly its designed share (${content(upper.host)}px, ${content(lower.host)}px)`);
    const fit = fitColumn(input, measurer);
    check(fit, "The column composes");
    regions.forEach((region, index) => applyFit(region, fit.members[index]!));
    column.dataset.fitColumnStatus = "composed";
    check(regions.every(region => !overflowsRegion(region)), "Composed members stay inside their own boxes");
    const upperText = upper.leaf.getBoundingClientRect();
    const lowerText = lower.leaf.getBoundingClientRect();
    const top = column.getBoundingClientRect().top;
    const bottom = column.getBoundingClientRect().bottom;
    check(Math.abs(bottom - lowerText.bottom) < 0.5, "The last member's text meets the column's foot");
    const aboveUpper = upperText.top - top - 10;
    const aboveLower = lowerText.top - upperText.bottom - 18;
    check(Math.abs(aboveUpper - fit.residual / 2) < 0.5 && Math.abs(aboveLower - fit.residual / 2) < 0.5,
      `The leftover ${fit.residual.toFixed(1)}px is shared equally above each member (${aboveUpper.toFixed(1)}px, ${aboveLower.toFixed(1)}px)`);
    delete column.dataset.fitColumnStatus;
    regions.forEach(region => region.element.style.removeProperty("block-size"));
    check(Math.abs(content(upper.host) - 0.425 * input.height) < 0.5, "Without composition, the designed shares return");
  }],

  ["a paragraph measures and renders in every sideways writing mode", context => {
    // Also exercise left-to-right column progression, beyond the recipe's vertical-rl.
    const { measurer } = context;
    const { host, leaf } = regionFixture(context, { name: "sideways",
      text: "Poems and journals. Ceramic sculptures. A rhyme and meter library. A random word generator. Stories from eight years of writing poems for strangers in public.",
      css: 'position:fixed;top:0;left:-2000px;width:140px;height:313px;font:400 16px/1.4 "Oswald";text-align:justify;text-orientation:sideways;' });
    const region = createRegion(host);
    for (const orientation of ["vertical-rl", "vertical-lr", "sideways-rl", "sideways-lr"]) {
      host.style.writingMode = orientation;
      const fit = fitRegion(region, measurer);
      check(fit?.layout, `${orientation} uses optimal Pretext breaks`);
      applyFit(region, fit);
      check(!overflowsRegion(region), `${orientation} renders within its logical dimensions`);
      check(leaf.querySelectorAll(`[${LINE_ATTRIBUTE}]`).length === fit.lines, `${orientation} renders the chosen lines`);
    }
    host.style.writingMode = "vertical-rl";
    host.style.textOrientation = "upright";
    let rejected = false;
    try { fitRegion(region, measurer); } catch (error) { rejected = String(error).includes("orientation"); }
    check(rejected, "Upright vertical glyphs report an explicit adapter error");
  }],

  ["all eligible sources compete on fit, without a source hierarchy", context => {
    // A wider box can favor the longer passage; a narrower one the shorter from the same pool.
    const { measurer } = context;
    const { host } = regionFixture(context, { name: "source-pool", mode: "line", text: "Lorem ipsum.",
      css: 'position:fixed;left:-2000px;width:313px;height:30px;font:400 16px/20px "Oswald";' });
    const region = createRegion(host, { defaultId: "shorter", sources: [
      { id: "shorter", tags: ["topics"], text: "Lorem ipsum." },
      { id: "longer", tags: ["topics"], text: "Lorem ipsum et dolore." },
    ] });
    check(fitRegion(region, measurer)?.sourceId === "longer", "The fuller fit wins over the rendered default");
    const shorterWidth = measurer.measureSingleLine({ text: "Lorem ipsum.", style: getComputedStyle(host), size: 16, tracking: 0, width: Infinity, language: "en" }).inline;
    host.style.width = `${shorterWidth + 1}px`;
    check(fitRegion(region, measurer)?.sourceId === "shorter", "The same pool chooses its shorter passage when the box narrows");
    const long = "Lorem ipsum dolor sit amet. ".repeat(20);
    const uncovered = createRegion(host, { defaultId: "longer", sources: [{ id: "longer", tags: ["topics"], text: long }] });
    check(fitRegion(uncovered, measurer) === null, "A pool containing only oversized texts exposes the need to compose a shorter source");
  }],

  ["candidate search never reads browser text geometry", context => {
    const { collection, measurer } = context;
    const pool = regionPool(collection, "intro");
    const { host } = regionFixture(context, { name: "geometry-free", text: sourceText(sourceById(collection, pool.defaultId)),
      css: 'position:fixed;visibility:hidden;width:313px;height:100px;font:400 16px/1.4 "Oswald";text-align:justify;' });
    const region = createRegion(host, pool);
    const nativeRects = Range.prototype.getClientRects;
    try {
      Range.prototype.getClientRects = () => { throw new Error("Browser text measurement is forbidden during fitting"); };
      check(fitRegion(region, measurer)?.layout, "Candidate search uses Pretext exclusively");
    } finally {
      Range.prototype.getClientRects = nativeRects;
    }
  }],

  ["re-rendering a paragraph's lines keeps the reader's selection", context => {
    const { collection, measurer } = context;
    const { host, leaf } = regionFixture(context, { name: "selection", text: sourceText(sourceById(collection, "lorem-bio-180")),
      css: 'position:fixed;top:0;left:-2000px;width:313px;height:200px;font:400 16px/1.4 "Oswald";text-align:justify;' });
    const region = createRegion(host);
    const wide = fitRegion(region, measurer);
    check(wide?.layout, "The selection fixture gets optimal breaks");
    applyFit(region, wide);
    const textNode = (needle: string): [Text, number] => {
      const walker = document.createTreeWalker(leaf, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const index = (node as Text).data.indexOf(needle);
        if (index >= 0) return [node as Text, index];
      }
      throw new Error(`Missing ${needle}`);
    };
    const range = document.createRange();
    const [startNode, startIndex] = textNode("dolor");
    const [endNode, endIndex] = textNode("elit");
    range.setStart(startNode, startIndex);
    range.setEnd(endNode, endIndex + "elit".length);
    const selection = getSelection();
    check(selection, "The page has a selection object");
    selection.removeAllRanges();
    selection.addRange(range);
    const before = selection.toString();
    check(before.startsWith("dolor") && before.endsWith("elit"), `The fixture selection reads ${JSON.stringify(before)}`);
    host.style.width = "240px";
    const narrow = fitRegion(region, measurer, { only: region.rendered });
    check(narrow?.layout && JSON.stringify(narrow.layout.lines) !== JSON.stringify(wide.layout.lines), "A narrower measure changes the breaks");
    applyFit(region, narrow);
    check(selection.toString() === before, `Re-rendered lines keep the selection (${JSON.stringify(selection.toString())})`);
  }],

  ["copying unfitted text strips the compiler's soft hyphens", context => {
    const marked = context.attach(document.createElement("p"));
    marked.textContent = "dis­tance and pho­tog­ra­phy";
    marked.style.cssText = "position:fixed;top:0;left:-2000px;";
    const range = document.createRange();
    range.selectNodeContents(marked);
    const selection = getSelection();
    check(selection, "The page has a selection object");
    selection.removeAllRanges();
    selection.addRange(range);
    check(selection.toString().includes("­"), "The selection itself carries the soft hyphens");
    const copy = new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    marked.dispatchEvent(copy);
    check(copy.defaultPrevented && copy.clipboardData?.getData("text/plain") === "distance and photography", "Copied text has no soft hyphens");
  }],

  ["a line-bounded region picks a count in its range and takes that height", context => {
    const { collection, measurer } = context;
    const { host, leaf } = regionFixture(context, { name: "bounded", text: sourceText(sourceById(collection, "lorem-bio-160")),
      css: 'position:fixed;top:0;left:-2000px;width:313px;padding:10px 0 7px;font:400 16px/1.4 "Oswald";text-align:justify;--fit-lines:2 3;' });
    const region = createRegion(host);
    const fit = fitRegion(region, measurer);
    check(fit && fit.lineBounds?.min === 2 && fit.lineBounds.max === 3, "The fixture reads its line bounds from the recipe");
    check(fit.lines >= 2 && fit.lines <= 3 && fit.fill === 1, `A bounded fit uses ${fit.lines} lines and has nothing to fill`);
    applyFit(region, fit);
    const height = leaf.getBoundingClientRect().height;
    check(Math.abs(height - fit.lines * fit.leadingPx) < 0.1 && Math.abs(host.getBoundingClientRect().height - (height + 17)) < 0.1, `The region takes the height of its lines (${height}px)`);
    host.style.setProperty("--fit-lines", "1");
    check(fitRegion(region, measurer) === null, "Text needing more lines than the bound allows is no fit");
    host.style.setProperty("--fit-lines", "5 6");
    const underfilled = fitRegion(region, measurer);
    check(underfilled && underfilled.lines <= 3 && underfilled.status === "underfilled" && underfilled.fill < 0.7, "Text with fewer lines than the bound underfills the region");
    applyFit(region, underfilled);
    check(Math.abs(host.getBoundingClientRect().height - (5 * underfilled.leadingPx + 17)) < 0.1, "The region is still as high as the bound's minimum");
    host.style.setProperty("--fit-lines", "6");
    check(fitRegion(region, measurer) === null, "An exact six-line slot cannot accept a shorter passage");
  }],

  ["the mobile recipe bounds the intro's lines", ({ warm }) => {
    const intro = warm.regions.find(region => region.region === "intro");
    check(fitted(intro) && intro.lineBounds !== null, "The mobile recipe bounds the intro's lines");
    check(intro.lines <= intro.lineBounds[1] && intro.fill === 1, `The intro's ${intro.lines} lines are within its bounds`);
  }],

  ["unsupported typography is an explicit adapter error", ({ composition }) => {
    const intro = document.querySelector<HTMLElement>('[data-fit="intro"]');
    check(intro, "The intro region exists");
    intro.style.wordSpacing = "2px";
    try {
      const report = composition.refit();
      check(!report.complete && report.reason?.includes("word-spacing"), "Unsupported styles report an adapter error without switching engines");
    } finally {
      intro.style.removeProperty("word-spacing");
      composition.refit();
    }
  }],

  ["a font load invalidates the page's prepared measurements", ({ composition }) => {
    // Simulate late font replacement: prepared fallback-font widths must be gone.
    document.fonts.dispatchEvent(new Event("loadingdone"));
    check(composition.measurer.stats().entries === 0, "Font load invalidates prepared measurements");
    composition.refit();
  }],
];

export async function checkFitting(): Promise<FittingReport> {
  const composition = window.labelComposition;
  const collection = await loadCollection();
  composition.measurer.reset();
  const first = composition.refit();
  const warm = composition.refit();
  const metrics: Metrics = { corpusCases: 0, breakpointCases: 0, breakpointReplacements: 0,
    maxAcceptedWidthError: 0, maxArithmeticError: 0, maxJustifiedWidthError: 0, optimizedLines: 0 };
  const passed: string[] = [];
  const failures: FittingReport["failures"] = [];
  const measurer = createMeasurer();
  for (const [name, run] of cases) {
    const attached: HTMLElement[] = [];
    const attach = <T extends HTMLElement>(element: T): T => {
      document.body.append(element);
      attached.push(element);
      return element;
    };
    try {
      await run({ composition, collection, measurer, first, warm, metrics, attach });
      passed.push(name);
    } catch (error) {
      failures.push({ name, error: error instanceof Error ? error.message : String(error) });
    } finally {
      for (const element of attached) element.remove();
      getSelection()?.removeAllRanges();
    }
  }
  composition.refit();
  const timings: number[] = [];
  for (let i = 0; i < 15; i++) timings.push(composition.refit().durationMs);
  const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
  return { passed, failures, ...metrics, uncachedPreparationMs: first.durationMs, warmMedianMs: median(timings), cache: composition.measurer.stats() };
}
