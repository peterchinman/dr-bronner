// Executed in the real page by scripts/check-layout.ts, bundled by the dev
// server together with the page so both share one copy of every module.
import { walkLineRanges } from "@chenglou/pretext";
import { measureText, measurementStats, preparedText, resetTextMeasurements, transformText } from "../src/text-measure.ts";
import type { MeasurementStats } from "../src/text-measure.ts";
import { applyFit, createProbe, createRegion, fitRegion, LINE_ATTRIBUTE, overflowsRegion } from "../src/text-fit.ts";
import type { Measurement } from "../src/text-fit.ts";
import { fitProfiles } from "../src/fit-rules.ts";
import type { RegionReport } from "../src/composition.ts";

type FittedReport = Extract<RegionReport, { status: "filled" | "underfilled" }>;
import { lineNaturalWidth } from "../src/line-breaks.ts";
import { loadCollection } from "../src/content.ts";
import { sourceText } from "../src/collection.ts";

export interface FittingReport {
  corpusCases: number;
  fallbackCases: number;
  maxAcceptedWidthError: number;
  maxFallbackWidthError: number;
  /** Largest difference between the breaker's line widths and Pretext's own greedy lines. */
  maxArithmeticError: number;
  /** Largest difference between a justified line's painted width and its measure on the page. */
  maxJustifiedWidthError: number;
  optimizedLines: number;
  uncachedPreparationMs: number;
  warmMedianMs: Record<Measurement, number>;
  cache: MeasurementStats;
}

interface CorpusRow {
  width: number;
  tracking: number;
  maxWidthError: number;
  differs: boolean;
  engine: Measurement;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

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

export async function checkFitting(): Promise<FittingReport> {
  const { labelComposition } = window;
  resetTextMeasurements();
  const first = labelComposition.refit();
  const warm = labelComposition.refit();
  check(first.mode === "canvas" && warm.mode === "canvas", "393px composition fits");
  check(first.cache.misses > 0 && warm.cache.misses === first.cache.misses, "Warm refits reuse prepared text");
  check(warm.cache.hits > first.cache.hits, "Prepared cache is used");
  check(JSON.stringify(first.regions) === JSON.stringify(warm.regions), "Repeated fitting is stable");
  const paragraphs = warm.regions.filter(region => ["intro", "topics", "features", "story"].includes(region.region));
  // A randomly picked demo text can mismeasure under Pretext. That must surface
  // as a stated fallback to the browser path, never as a silent DOM measurement.
  check(paragraphs.length === 4 && paragraphs.every(region => region.status !== "no-fit" && (region.measurement === "pretext" || region.measurementFallback !== null)), "All four horizontal paragraphs use Pretext at 393px or fall back with a stated reason");
  const predicted = paragraphs.filter((region): region is FittedReport => region.status !== "no-fit" && region.measurement === "pretext");
  check(predicted.length >= 3, "Pretext predicts at least three of the four horizontal paragraphs at 393px");
  check(predicted.every(region => region.prediction !== null && region.prediction.lines === region.prediction.actualLines), "Predicted line counts match browser line counts");
  const singleLines = warm.regions.filter(region => ["name", "footer", "poetry-left", "poetry-right"].includes(region.region));
  check(singleLines.length === 4 && singleLines.every(region => region.status !== "no-fit" && region.measurement === "pretext" && region.prediction?.lines === 1 && region.prediction.actualLines === 1), "Horizontal and vertical single lines use verified Pretext predictions");
  check(paragraphs.every(region => region.status !== "no-fit" && (region.measurement !== "pretext" || region.spacing !== null)), "Every predicted justified paragraph uses optimal breaks");

  // The page paints exactly the chosen lines: one span per line, justified
  // ones reaching the measure, and copying yields the plain passage.
  let maxJustifiedWidthError = 0;
  let optimizedLines = 0;
  const collection = await loadCollection();
  for (const report of paragraphs.filter(region => region.status !== "no-fit" && region.spacing !== null)) {
    const element = document.querySelector<HTMLElement>(`[data-fit="${report.region}"]`);
    const target = element?.querySelector<HTMLElement>("[data-fit-text]");
    check(element && target && report.status !== "no-fit", `${report.region} is on the page`);
    const spans = [...target.querySelectorAll<HTMLElement>(`[${LINE_ATTRIBUTE}]`)];
    check(spans.length === report.lines, `${report.region} renders ${report.lines} line spans`);
    const tops = new Set(spans.map(span => Math.round(span.getBoundingClientRect().top)));
    check(tops.size === spans.length, `${report.region} puts each line span on its own line`);
    for (const span of spans) {
      const [width] = naturalLines(span);
      const measure = span.getBoundingClientRect().width;
      if (span.getAttribute(LINE_ATTRIBUTE) === "justify") maxJustifiedWidthError = Math.max(maxJustifiedWidthError, Math.abs((width ?? 0) - measure));
      check((width ?? 0) <= measure + 0.1, `${report.region} line stays inside its measure`);
      optimizedLines++;
    }
    check(spans.slice(-1).every(span => span.getAttribute(LINE_ATTRIBUTE) === "justify" || !span.textContent?.includes(" ")), `${report.region} justifies its last line`);
    const source = collection.sources.find(candidate => candidate.id === report.source);
    check(source, `${report.region} shows a compiled source`);
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = getSelection();
    check(selection, "The page has a selection object");
    selection.removeAllRanges();
    selection.addRange(range);
    const copied = selection.toString();
    selection.removeAllRanges();
    // Chrome copies text as transformed by CSS, so an uppercase region copies in capitals.
    const expected = transformText(sourceText(source).replace(/\u00AD/g, ""), getComputedStyle(target).textTransform, "en");
    check(copied === expected, `Copying ${report.region} yields the passage without line breaks, hyphens or soft hyphens (${JSON.stringify(copied.slice(0, 60))})`);
  }
  check(maxJustifiedWidthError <= 0.5, `Justified lines reach the measure (worst error ${maxJustifiedWidthError}px)`);

  // An independent DOM comparison exercises punctuation, transforms, tracking,
  // long-word wrapping and fractional boxes rather than only the chosen copy.
  const fixture = document.createElement("div");
  fixture.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;contain:layout style paint;font:400 16px/20px "Oswald";font-synthesis:none;white-space:normal;text-align:start;text-wrap:wrap;overflow-wrap:break-word;';
  fixture.dataset.fit = "corpus";
  fixture.dataset.fitMeasure = "pretext";
  fixture.dataset.fitProfile = "corpus";
  fitProfiles.corpus = { scale: [1, 1], tracking: [0, 0], leading: [0, 0], minSize: 16 };
  const corpusText = document.createElement("p");
  corpusText.dataset.fitText = "";
  fixture.append(corpusText);
  const corpusProbe = createProbe();
  document.body.append(fixture);
  const corpus: CorpusRow[] = [];
  let maxArithmeticError = 0;
  try {
    for (const text of [
      "He’d sit with a sign: “ASK ME FOR A POEM”. More than 10,000 people.",
      "Language, body, cities, strangers, desire, physics, light, love.",
      "dis­tance dis­tance dis­tance dis­tance",
      "SupercalifragilisticexpialidociousAndAnotherLongWord",
    ]) {
      for (const width of [111.375, 313, 373]) {
        for (const tracking of [-0.32, 0, 0.192]) {
          corpusText.textContent = text;
          fixture.style.width = `${width}px`;
          fixture.style.letterSpacing = `${tracking}px`;
          fixture.style.textTransform = text.startsWith("Language") ? "uppercase" : "none";
          const style = getComputedStyle(fixture);
          const predicted = measureText({ text, style, size: 16, tracking, width, language: "en" });
          // The breaker's width arithmetic must reproduce Pretext's own lines,
          // including tracking after the last grapheme and discretionary hyphens.
          const prepared = preparedText({ text, style, size: 16, tracking, width, language: "en" });
          walkLineRanges(prepared, width, line => {
            if (line.start.graphemeIndex || line.end.graphemeIndex) return;
            const skipped = (index: number): boolean => ["space", "soft-hyphen", "zero-width-break"].includes(prepared.kinds[index] ?? "");
            let start = line.start.segmentIndex;
            while (start < line.end.segmentIndex && skipped(start)) start++;
            let end = line.end.segmentIndex;
            const hyphenated = end > 0 && end < prepared.kinds.length && prepared.kinds[end - 1] === "soft-hyphen";
            while (end > start && skipped(end - 1)) end--;
            maxArithmeticError = Math.max(maxArithmeticError, Math.abs(lineNaturalWidth(prepared, start, end, hyphenated) - line.width));
          });
          const actual = naturalLines(corpusText);
          const maxWidthError = Math.max(...actual) - predicted.inline;
          const lastWidthError = (actual.at(-1) ?? 0) - predicted.lastLineWidth;
          // Exercise the adapter too: every inaccurate prediction must take
          // the browser path, including soft hyphens and broken long words.
          fixture.style.height = `${actual.length * 20}px`;
          const fit = fitRegion(createRegion(fixture), corpusProbe);
          check(fit && fit.lines === actual.length, `Verified fit mismatch at ${width}px/${tracking}: ${text}`);
          const differs = predicted.lines !== actual.length || Math.abs(maxWidthError) > 0.5 || Math.abs(lastWidthError) > 0.5;
          if (differs) check(fit.measurement === "dom" && fit.measurementFallback, `Inaccurate prediction was trusted at ${width}px/${tracking}: ${text}`);
          corpus.push({ width, tracking, maxWidthError, differs, engine: fit.measurement });
        }
      }
    }
  } finally {
    fixture.remove();
    corpusProbe.remove();
    delete fitProfiles.corpus;
  }

  // The same paragraph measures and renders along either axis. Also exercise
  // left-to-right column progression, beyond the current recipe's vertical-rl.
  const sideways = document.createElement("div");
  sideways.dataset.fit = "sideways";
  sideways.dataset.fitMeasure = "pretext";
  sideways.style.cssText = 'position:fixed;top:0;left:-2000px;width:140px;height:313px;font:400 16px/1.4 "Oswald";text-align:justify;text-orientation:sideways;';
  const sidewaysText = document.createElement("p");
  sidewaysText.dataset.fitText = "";
  sidewaysText.textContent = "Poems and journals. Ceramic sculptures. A rhyme and meter library. A random word generator. Stories from eight years of writing poems for strangers in public.";
  sideways.append(sidewaysText);
  document.body.append(sideways);
  const sidewaysProbe = createProbe();
  try {
    const region = createRegion(sideways);
    for (const orientation of ["vertical-rl", "vertical-lr", "sideways-rl", "sideways-lr"]) {
      sideways.style.writingMode = orientation;
      const fit = fitRegion(region, sidewaysProbe);
      check(fit?.measurement === "pretext" && fit.layout && fit.prediction?.lines === fit.prediction?.actualLines, `${orientation} uses verified optimal Pretext breaks`);
      applyFit(region, fit);
      check(!overflowsRegion(region), `${orientation} renders within its logical dimensions`);
      check(sidewaysText.querySelectorAll(`[${LINE_ATTRIBUTE}]`).length === fit.lines, `${orientation} renders the chosen lines`);
    }
    sideways.style.writingMode = "vertical-rl";
    sideways.style.textOrientation = "upright";
    // Allow the upright glyph metrics as much space as they need; its engine,
    // rather than its fullness, is what this unsupported-style check tests.
    sideways.style.width = "500px";
    const upright = fitRegion(region, sidewaysProbe);
    check(upright?.measurement === "dom" && upright.measurementFallback?.includes("contract"), "Upright vertical glyphs use stated browser measurement");
  } finally {
    sideways.remove();
    sidewaysProbe.remove();
  }

  // Compact material supplies missing coverage without replacing a readable
  // regular passage just because the shorter passage would fill more tightly.
  const compactHost = document.createElement("div");
  compactHost.dataset.fit = "compact";
  compactHost.dataset.fitMode = "line";
  compactHost.dataset.fitMeasure = "pretext";
  compactHost.style.cssText = 'position:fixed;left:-2000px;width:313px;height:30px;font:400 16px/20px "Oswald";';
  const compactText = document.createElement("p");
  compactText.dataset.fitText = "";
  compactText.textContent = "Poems";
  compactHost.append(compactText);
  document.body.append(compactHost);
  const compactProbe = createProbe();
  try {
    const region = createRegion(compactHost, { defaultId: "regular", sources: [
      { id: "regular", tags: ["topics"], text: "Poems" },
      { id: "brief", tags: ["topics", "compact"], text: "Poems and journals" },
    ] });
    const fit = fitRegion(region, compactProbe);
    check(fit?.sourceId === "regular", "Readable regular copy wins even when a compact variant fills more");
    const long = "Poems and journals. ".repeat(20);
    compactText.textContent = long;
    const uncovered = createRegion(compactHost, { defaultId: "regular", sources: [
      { id: "regular", tags: ["topics"], text: long },
      { id: "brief", tags: ["topics", "compact"], text: "Poems and journals" },
    ] });
    const brief = fitRegion(uncovered, compactProbe);
    check(brief?.sourceId === "brief" && brief.measurement === "pretext", "A compact variant covers the box when regular copy cannot fit");
  } finally {
    compactHost.remove();
    compactProbe.remove();
  }

  // A selected real candidate must also detect inaccurate predictions. Here
  // the browser range is offset for the isolated probe to simulate a mismatch.
  const host = document.createElement("div");
  host.dataset.fit = "regression";
  host.dataset.fitMeasure = "pretext";
  host.style.cssText = 'position:fixed;visibility:hidden;width:313px;height:100px;font:400 16px/1.4 "Oswald";';
  const target = document.createElement("p");
  target.dataset.fitText = "";
  target.textContent = "Poems and journals. Ceramic sculptures. A rhyme and meter library. A random word generator.";
  host.append(target);
  document.body.append(host);
  const probe = createProbe();
  const nativeRects = Range.prototype.getClientRects;
  try {
    Range.prototype.getClientRects = function (this: Range): DOMRectList {
      const rects = nativeRects.call(this);
      if (!probe.contains(this.startContainer)) return rects;
      return [...rects].map(rect => new DOMRect(rect.x, rect.y, rect.width + 2, rect.height)) as unknown as DOMRectList;
    };
    const fit = fitRegion(createRegion(host), probe);
    check(fit?.measurement === "dom" && fit.measurementFallback?.includes("differs"), "Prediction mismatch uses the DOM fallback");
  } finally {
    Range.prototype.getClientRects = nativeRects;
    probe.remove();
    host.remove();
  }

  check(maxArithmeticError < 1e-6, `Breaker widths match Pretext's lines (worst difference ${maxArithmeticError}px)`);

  // Re-rendering a paragraph's lines keeps the reader's selection: the same
  // characters stay selected after the breaks change with the width.
  const selectable = document.createElement("div");
  selectable.dataset.fit = "selection";
  selectable.dataset.fitMeasure = "pretext";
  selectable.style.cssText = 'position:fixed;top:0;left:-2000px;width:313px;height:200px;font:400 16px/1.4 "Oswald";text-align:justify;';
  const selectableText = document.createElement("p");
  selectableText.dataset.fitText = "";
  selectableText.textContent = "Poems and journals. Ceramic sculptures. A rhyme and meter library. A random word generator. Stories from eight years of writing poems for strangers in public.";
  selectable.append(selectableText);
  document.body.append(selectable);
  const selectionProbe = createProbe();
  try {
    const region = createRegion(selectable);
    const wide = fitRegion(region, selectionProbe);
    check(wide?.layout, "The selection fixture gets optimal breaks");
    applyFit(region, wide);
    const textNode = (needle: string): [Text, number] => {
      const walker = document.createTreeWalker(selectableText, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const index = (node as Text).data.indexOf(needle);
        if (index >= 0) return [node as Text, index];
      }
      throw new Error(`Missing ${needle}`);
    };
    const range = document.createRange();
    const [startNode, startIndex] = textNode("Ceramic");
    const [endNode, endIndex] = textNode("meter");
    range.setStart(startNode, startIndex);
    range.setEnd(endNode, endIndex + "meter".length);
    const selection = getSelection();
    check(selection, "The page has a selection object");
    selection.removeAllRanges();
    selection.addRange(range);
    const before = selection.toString();
    check(before.startsWith("Ceramic") && before.endsWith("meter"), `The fixture selection reads ${JSON.stringify(before)}`);
    selectable.style.width = "240px";
    const narrow = fitRegion(region, selectionProbe, { preserveSource: true });
    check(narrow?.layout && JSON.stringify(narrow.layout.lines) !== JSON.stringify(wide.layout.lines), "A narrower measure changes the breaks");
    applyFit(region, narrow);
    check(selection.toString() === before, `Re-rendered lines keep the selection (${JSON.stringify(selection.toString())})`);
    selection.removeAllRanges();
  } finally {
    selectionProbe.remove();
    selectable.remove();
  }

  // Copying strips the soft hyphens that passages on the browser path keep in the DOM.
  const marked = document.createElement("p");
  marked.textContent = "dis\u00ADtance and pho\u00ADtog\u00ADra\u00ADphy";
  marked.style.cssText = "position:fixed;top:0;left:-2000px;";
  document.body.append(marked);
  try {
    const range = document.createRange();
    range.selectNodeContents(marked);
    const selection = getSelection();
    check(selection, "The page has a selection object");
    selection.removeAllRanges();
    selection.addRange(range);
    check(selection.toString().includes("\u00AD"), "The selection itself carries the soft hyphens");
    const copy = new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    marked.dispatchEvent(copy);
    check(copy.defaultPrevented && copy.clipboardData?.getData("text/plain") === "distance and photography", "Copied text has no soft hyphens");
    selection.removeAllRanges();
  } finally {
    marked.remove();
  }

  // A line-bounded region picks a count in its range and takes that height.
  const bounded = document.createElement("div");
  bounded.dataset.fit = "bounded";
  bounded.dataset.fitMeasure = "pretext";
  bounded.style.cssText = 'position:fixed;top:0;left:-2000px;width:313px;padding:10px 0 7px;font:400 16px/1.4 "Oswald";text-align:justify;--fit-lines:2 3;';
  const boundedText = document.createElement("p");
  boundedText.dataset.fitText = "";
  boundedText.textContent = "Poems and journals. Ceramic sculptures. A rhyme and meter library. A random word generator. Stories from eight years.";
  bounded.append(boundedText);
  document.body.append(bounded);
  const boundedProbe = createProbe();
  try {
    const region = createRegion(bounded);
    const fit = fitRegion(region, boundedProbe);
    check(fit && fit.lineBounds?.min === 2 && fit.lineBounds.max === 3, "The fixture reads its line bounds from the recipe");
    check(fit.lines >= 2 && fit.lines <= 3 && fit.fill === 1, `A bounded fit uses ${fit.lines} lines and has nothing to fill`);
    applyFit(region, fit);
    const height = boundedText.getBoundingClientRect().height;
    check(Math.abs(height - fit.lines * fit.leadingPx) < 0.1 && Math.abs(bounded.getBoundingClientRect().height - (height + 17)) < 0.1, `The region takes the height of its lines (${height}px)`);
    bounded.style.setProperty("--fit-lines", "1");
    check(fitRegion(createRegion(bounded), boundedProbe) === null, "Text needing more lines than the bound allows is no fit");
    bounded.style.setProperty("--fit-lines", "5 6");
    const underfilled = fitRegion(createRegion(bounded), boundedProbe);
    check(underfilled && underfilled.lines <= 3 && underfilled.status === "underfilled" && underfilled.fill < 0.7, "Text with fewer lines than the bound underfills the region");
    applyFit(region, underfilled);
    check(Math.abs(bounded.getBoundingClientRect().height - (5 * underfilled.leadingPx + 17)) < 0.1, "The region is still as high as the bound's minimum");
  } finally {
    boundedProbe.remove();
    bounded.remove();
  }
  const introReport = warm.regions.find(region => region.region === "intro");
  check(introReport && introReport.status !== "no-fit" && introReport.lineBounds !== null, "The mobile recipe bounds the intro's lines");
  check(introReport.lines <= introReport.lineBounds![1] && introReport.fill === 1, `The intro's ${introReport.lines} lines are within its bounds`);

  const intro = document.querySelector<HTMLElement>('[data-fit="intro"]');
  check(intro, "The intro region exists");
  intro.style.wordSpacing = "2px";
  try {
    const report = labelComposition.refit().regions.find(region => region.region === "intro");
    check(report?.status !== "no-fit" && report?.measurement === "dom", "Unsupported word spacing uses DOM measurements");
  } finally {
    intro.style.removeProperty("word-spacing");
  }

  // Simulate late font replacement: prepared fallback-font widths must be gone.
  document.fonts.dispatchEvent(new Event("loadingdone"));
  check(measurementStats().entries === 0, "Font load invalidates prepared measurements");
  labelComposition.refit();
  const timings: Record<Measurement, number[]> = { pretext: [], dom: [] };
  for (let i = 0; i < 15; i++) {
    const order: Measurement[] = i % 2 ? ["dom", "pretext"] : ["pretext", "dom"];
    for (const measurement of order) timings[measurement].push(labelComposition.refit({ measurement }).durationMs);
  }
  const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
  labelComposition.refit();
  return {
    corpusCases: corpus.length,
    fallbackCases: corpus.filter(row => row.differs).length,
    maxAcceptedWidthError: Math.max(...corpus.filter(row => row.engine === "pretext").map(row => Math.abs(row.maxWidthError))),
    maxFallbackWidthError: Math.max(0, ...corpus.filter(row => row.differs).map(row => Math.abs(row.maxWidthError))),
    maxArithmeticError,
    maxJustifiedWidthError,
    optimizedLines,
    uncachedPreparationMs: first.durationMs,
    warmMedianMs: { pretext: median(timings.pretext), dom: median(timings.dom) },
    cache: measurementStats(),
  };
}
