import { contentPools } from "./content.js";
import { applyFit, createProbe, createRegion, fitRegion, overflowsRegion, restoreRegion } from "./text-fit.js";
import { FIT_TOLERANCE } from "./fit-rules.js";

const label = document.querySelector(".label");
const debug = new URLSearchParams(location.search).has("fit-debug");
const mobileRecipe = matchMedia("(max-width: 47.99rem)");
if (debug) document.body.dataset.fitDebug = "";

// Identity and navigation keep their structure. Only marked text leaves vary.
const regions = [...label.querySelectorAll("[data-fit]")].map(element => createRegion(element, contentPools[element.dataset.fitPool] ?? []));
// Fit single lines before paragraphs; the title sets the panel's remaining space.
regions.sort((a, b) => Number(b.element.dataset.fitMode === "line") - Number(a.element.dataset.fitMode === "line"));
let lastReport = null;
let frame;
let fittedSelection = false;
let measuredWidth = label.getBoundingClientRect().width;

function selectedRegions() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return new Set();
  return new Set(regions.filter(region => selection.containsNode(region.target, true)));
}

function useFlow(reason, selected = selectedRegions()) {
  label.dataset.composition = "flow";
  label.dataset.compositionReason = reason;
  regions.forEach(region => restoreRegion(region, { preserveSource: selected.has(region) }));
}

function refit() {
  const started = performance.now();
  const results = [];
  const selected = selectedRegions();
  fittedSelection = selected.size > 0;
  let overflowRegions = [];
  label.dataset.layout = mobileRecipe.matches ? "mobile" : "uncomposed";
  if (!mobileRecipe.matches) {
    useFlow("The desktop composition is not designed yet.", selected);
    return lastReport = { layout: label.dataset.layout, mode: "flow", reason: label.dataset.compositionReason, durationMs: 0, regions: [] };
  }
  label.dataset.composition = "canvas";
  delete label.dataset.compositionReason;
  const probe = createProbe();
  try {
    // Switching from a scrolling page to a canvas can remove a scrollbar.
    // If that changes the width, discard the old measurements and fit again.
    // The bounded pass count also protects against unstable custom recipes.
    for (let pass = 0; pass < 3; pass++) {
      const widthBefore = label.getBoundingClientRect().width;
      results.length = 0;
      for (const region of regions) {
        const fit = fitRegion(region, probe, { preserveSource: selected.has(region) });
        if (!fit) {
          results.push({ region: region.element.dataset.fit, status: "no-fit" });
          continue;
        }
        applyFit(region, fit);
        results.push({
          region: region.element.dataset.fit,
          source: fit.sourceId,
          status: fit.status,
          fill: Number(fit.fill.toFixed(3)),
          lastLineFill: Number(fit.lastLineFill.toFixed(3)),
          fontSize: Number(fit.size.toFixed(2)),
          lineHeight: Number(fit.leadingPx.toFixed(2)),
          letterSpacing: Number(fit.tracking.toFixed(3)),
          lines: fit.lines,
        });
      }
      if (Math.abs(label.getBoundingClientRect().width - widthBefore) <= FIT_TOLERANCE) break;
    }

    overflowRegions = regions.filter(overflowsRegion).map(region => region.element.dataset.fit);
    if (results.some(result => result.status === "no-fit") || overflowRegions.length) useFlow("At least one region needs another source or a different layout.", selected);
  } catch (error) {
    useFlow(error.message, selected);
    console.warn("Text composition fell back to document flow:", error);
  } finally {
    probe.remove();
  }
  measuredWidth = label.getBoundingClientRect().width;
  lastReport = {
    layout: label.dataset.layout,
    mode: label.dataset.composition,
    reason: label.dataset.compositionReason ?? null,
    durationMs: Math.round(performance.now() - started),
    width: measuredWidth,
    overflowRegions,
    regions: results,
  };
  if (debug) console.table(results);
  label.dispatchEvent(new CustomEvent("compositionchange", { detail: lastReport }));
  return lastReport;
}

function schedule() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = null;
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
document.fonts.addEventListener("loadingdone", schedule);
document.addEventListener("selectionchange", () => {
  if (fittedSelection && window.getSelection()?.isCollapsed) schedule();
});

// A small development API; debug information is never added to the normal UI.
window.labelComposition = { refit, report: () => structuredClone(lastReport) };
