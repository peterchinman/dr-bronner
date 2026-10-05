import { loadCollection } from "./content.ts";
import { regionPool } from "./collection.ts";
import { applyFit, availableSpace, createProbe, createRegion, fitRegion, overflowsRegion, restoreRegion } from "./text-fit.ts";
import type { Fit, Measurement, Prediction, Region } from "./text-fit.ts";
import { FIT_TOLERANCE } from "./fit-rules.ts";
import { readLineBounds } from "./fit-geometry.ts";
import { beginMeasurementPass, measurementStats, resetTextMeasurements } from "./text-measure.ts";
import type { MeasurementStats } from "./text-measure.ts";
import type { SpacingQuality } from "./line-breaks.ts";

export type RegionReport =
  | {
    region: string;
    status: "no-fit";
    available: { inline: number; block: number };
    candidates: number;
    tags: string[];
    sourceLengths: [number, number];
    lineBounds: [number, number] | null;
  }
  | {
    region: string;
    status: "filled" | "underfilled";
    source: string;
    measurement: Measurement;
    measurementFallback: string | null;
    prediction: Prediction | null;
    fill: number;
    lastLineFill: number;
    fontSize: number;
    lineHeight: number;
    letterSpacing: number;
    lines: number;
    /** The recipe's line bounds when the region's size follows its fit. */
    lineBounds: [number, number] | null;
    /** Word-spacing quality when the optimal breaker chose the lines; null for greedy wrapping. */
    spacing: SpacingQuality | null;
  };

export interface CompositionReport {
  layout: string;
  mode: string;
  complete: boolean;
  reason: string | null;
  durationMs: number;
  measurement: Measurement;
  cache: MeasurementStats;
  width: number;
  overflowRegions: string[];
  regions: RegionReport[];
}

export interface RefitOptions {
  measurement?: Measurement;
}

/** The development API on window; debug information is never added to the normal UI. */
export interface LabelComposition {
  refit(options?: RefitOptions): CompositionReport;
  report(): CompositionReport | null;
}

declare global {
  interface Window {
    labelComposition: LabelComposition;
  }
}

function requireElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}

const label = requireElement(".label");
const debug = new URLSearchParams(location.search).has("fit-debug");
const defaultMeasurement: Measurement = new URLSearchParams(location.search).get("fit-measure") === "dom" ? "dom" : "pretext";
if (debug) document.body.dataset.fitDebug = "";

// The rendered passages came from the same compiled collection on the
// server/build. If loading it fails, the complete rendered page stays usable.
const collection = await loadCollection().catch((error: unknown) => {
  console.warn("The source collection could not be loaded; using the rendered passages:", error);
  return null;
});

// Identity and navigation keep their structure. Only marked text leaves vary.
// Each region draws from the sources carrying any of its manifest tags.
const regions: Region[] = [...label.querySelectorAll<HTMLElement>("[data-fit]")]
  .map(element => createRegion(element, collection ? regionPool(collection, element.dataset.fit ?? "") : {}));
/* Fit order: regions whose size follows their fit go first, since they set
   the geometry everything else is fitted into; then single lines, whose title
   sets the panel's remaining space; then the paragraphs that fill fixed boxes.
   Line bounds come from the recipe, so the order is read at every refit. */
function fitOrder(list: readonly Region[]): Region[] {
  const rank = (region: Region): number =>
    region.element.dataset.fitMode === "line" ? 1 : readLineBounds(getComputedStyle(region.element)) ? 0 : 2;
  return [...list].sort((a, b) => rank(a) - rank(b));
}
// Among fits within GOOD_FIT_MARGIN of the best, each visit picks at random.
const pick = (count: number): number => Math.random() * count;
let lastReport: CompositionReport | null = null;
let lastWarning: string | null = null;
let frame: number | undefined;
let fittedSelection = false;
let measuredWidth = label.getBoundingClientRect().width;

function selectedRegions(): Set<Region> {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return new Set();
  return new Set(regions.filter(region => selection.containsNode(region.target, true)));
}

function fitReport(region: Region, fit: Fit | null): RegionReport {
  const name = region.element.dataset.fit ?? "";
  if (!fit) {
    const space = availableSpace(region.element);
    const bounds = readLineBounds(space.style);
    const lengths = region.sources.map(source => source.text.replaceAll("\u00ad", "").length);
    return { region: name, status: "no-fit", available: { inline: Number(space.inline.toFixed(1)), block: Number(space.block.toFixed(1)) },
      candidates: region.sources.length, tags: collection?.regions[name]?.tags ?? [],
      sourceLengths: [Math.min(...lengths), Math.max(...lengths)],
      lineBounds: bounds ? [bounds.min, bounds.max] : null };
  }
  return {
    region: name,
    source: fit.sourceId,
    status: fit.status,
    measurement: fit.measurement,
    measurementFallback: fit.measurementFallback ?? null,
    prediction: fit.prediction ?? null,
    fill: Number(fit.fill.toFixed(3)),
    lastLineFill: Number(fit.lastLineFill.toFixed(3)),
    fontSize: Number(fit.size.toFixed(2)),
    lineHeight: Number(fit.leadingPx.toFixed(2)),
    letterSpacing: Number(fit.tracking.toFixed(3)),
    lines: fit.lines,
    lineBounds: fit.lineBounds ? [fit.lineBounds.min, fit.lineBounds.max] : null,
    spacing: fit.layout ? {
      meanStretch: Number(fit.layout.spacing.meanStretch.toFixed(3)),
      maxStretch: Number(fit.layout.spacing.maxStretch.toFixed(3)),
      rivers: fit.layout.spacing.rivers,
      short: fit.layout.spacing.short,
      hyphens: fit.layout.spacing.hyphens,
    } : null,
  };
}

function refit({ measurement = defaultMeasurement }: RefitOptions = {}): CompositionReport {
  const started = performance.now();
  const results: RegionReport[] = [];
  const selected = selectedRegions();
  fittedSelection = selected.size > 0;
  let overflowRegions: string[] = [];
  // CSS is the single source of truth for recipe selection and visibility.
  label.dataset.layout = getComputedStyle(label).getPropertyValue("--layout-name").trim();
  const activeRegions = regions.filter(region => region.element.getClientRects().length > 0);
  for (const region of regions) {
    if (!activeRegions.includes(region)) restoreRegion(region, { preserveSource: selected.has(region) });
  }
  const finish = (): CompositionReport => {
    measuredWidth = label.getBoundingClientRect().width;
    return lastReport = {
      layout: label.dataset.layout ?? "",
      mode: label.dataset.composition ?? "",
      complete: label.dataset.compositionStatus === "complete",
      reason: label.dataset.compositionReason ?? null,
      durationMs: Number((performance.now() - started).toFixed(2)),
      measurement,
      cache: measurementStats(),
      width: measuredWidth,
      overflowRegions,
      regions: results,
    };
  };
  label.dataset.composition = "canvas";
  label.dataset.compositionStatus = "complete";
  delete label.dataset.compositionReason;
  beginMeasurementPass();
  const probe = createProbe();
  try {
    // Activating the canvas can change scrollbar space. If that changes the
    // width, discard the old measurements and fit again.
    // The bounded pass count also protects against unstable custom recipes.
    for (let pass = 0; pass < 3; pass++) {
      const widthBefore = label.getBoundingClientRect().width;
      results.length = 0;
      // A source appears in at most one region. Selected passages keep theirs.
      const used = new Set(activeRegions.filter(region => selected.has(region)).map(region => region.rendered));
      for (const region of fitOrder(activeRegions)) {
        const preserveSource = selected.has(region);
        const exclude = new Set(used);
        if (preserveSource) exclude.delete(region.rendered);
        const fit = fitRegion(region, probe, { preserveSource, measurement, exclude, pick });
        if (fit) {
          applyFit(region, fit);
          used.add(fit.sourceId);
        } else {
          // Old explicit breaks were chosen for another measure. Clear those
          // breaks while keeping the passage and the recipe's fitted geometry.
          restoreRegion(region, { preserveSource: true, preserveGeometry: true });
          region.element.dataset.fitStatus = "no-fit";
          delete region.element.dataset.fitFill;
        }
        results.push(fitReport(region, fit));
      }
      if (Math.abs(label.getBoundingClientRect().width - widthBefore) <= FIT_TOLERANCE) break;
    }

    // Verify the rendered paragraphs too, including justification. If a
    // prediction survived the probe but fails here, retry that region in DOM.
    for (const region of activeRegions.filter(overflowsRegion)) {
      const index = results.findIndex(result => result.region === region.element.dataset.fit);
      const previous = results[index];
      if (!previous || previous.status === "no-fit" || previous.measurement !== "pretext") continue;
      const exclude = new Set(activeRegions.filter(other => other !== region).map(other => other.rendered));
      const fit = fitRegion(region, probe, { preserveSource: selected.has(region), measurement: "dom", exclude, pick });
      if (fit) {
        fit.measurementFallback = "Rendered text exceeded its region.";
        applyFit(region, fit);
      }
      results[index] = fitReport(region, fit);
    }
    overflowRegions = activeRegions.filter(overflowsRegion).map(region => region.element.dataset.fit ?? "");
    const missing = results.filter(result => result.status === "no-fit").map(result => result.region);
    if (missing.length || overflowRegions.length) {
      // Missing source coverage is a development error. Preserve the recipe
      // and successful fits so the gap is visible and can be fixed with copy.
      label.dataset.compositionStatus = "incomplete";
      label.dataset.compositionReason = `Source coverage missing for ${[...new Set([...missing, ...overflowRegions])].join(", ")} in ${label.dataset.layout}. Add fitting variants to the selected content mode.`;
    }
  } catch (error) {
    label.dataset.compositionStatus = "incomplete";
    label.dataset.compositionReason = error instanceof Error ? error.message : String(error);
    console.warn("Text composition could not complete:", error);
  } finally {
    probe.remove();
  }
  const report = finish();
  if (!report.complete && report.reason !== lastWarning) {
    console.warn(report.reason, report.regions.filter(region => region.status === "no-fit"));
  }
  lastWarning = report.reason;
  if (debug) console.table(results);
  label.dispatchEvent(new CustomEvent("compositionchange", { detail: report }));
  return report;
}

function schedule(): void {
  if (frame !== undefined) return;
  frame = requestAnimationFrame(() => {
    frame = undefined;
    refit();
  });
}

// Observe layout width rather than fitted text: this avoids resize feedback.
const observer = new ResizeObserver(() => {
  if (Math.abs(label.getBoundingClientRect().width - measuredWidth) > FIT_TOLERANCE) schedule();
});

await document.fonts.ready;
refit();
observer.observe(label);
window.addEventListener("resize", schedule, { passive: true });
document.fonts.addEventListener("loadingdone", () => {
  resetTextMeasurements();
  schedule();
});
document.addEventListener("selectionchange", () => {
  if (fittedSelection && window.getSelection()?.isCollapsed) schedule();
});
// Passages the browser wraps keep the compiler's soft hyphens in the DOM so it
// can break words there. Copied text should not carry those invisible marks.
document.addEventListener("copy", event => {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !event.clipboardData) return;
  const text = selection.toString();
  if (!text.includes("\u00AD")) return;
  event.clipboardData.setData("text/plain", text.replaceAll("\u00AD", ""));
  event.preventDefault();
});

window.labelComposition = { refit, report: () => structuredClone(lastReport) };
