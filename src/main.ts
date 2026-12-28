// The page entry: load the compiled collection, wait for the fonts, and start
// the composition. Bundled to js/main.js, which index.html loads.
import { loadCollection } from "./content.ts";
import { startComposition } from "./composition.ts";
import type { CompositionReport } from "./composition.ts";
import { buildGroupLookup, createVisitSeenTracker, displayedGroups } from "./seen.ts";
import { createMeasurer } from "./text-measure.ts";
import { stripSoftHyphensOnCopy } from "./text-selection.ts";

const label = document.querySelector<HTMLElement>(".label");
if (!label) throw new Error("Missing .label");

const MORPH_MS = 360;
const FADE_OUT_MS = 140;

function revealPage(targetLabel: HTMLElement): void {
  const root = document.documentElement;
  const bootWindow = window as unknown as { __labelBootTimer?: number };
  if (bootWindow.__labelBootTimer !== undefined) {
    clearTimeout(bootWindow.__labelBootTimer);
    delete bootWindow.__labelBootTimer;
  }

  const boxes = [...document.querySelectorAll<HTMLElement>("[data-morph-target]")];
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  let endTimer: number | undefined;
  const finish = (): void => {
    if (endTimer !== undefined) {
      clearTimeout(endTimer);
      endTimer = undefined;
    }
    window.removeEventListener("resize", finish);
    root.classList.remove("is-loading", "is-morphing");
    root.classList.add("is-ready");
    for (const box of boxes) box.removeAttribute("style");
  };

  if (!boxes.length || reducedMotion || !root.classList.contains("is-loading")) {
    finish();
    return;
  }

  // First & Last: snapshot every visible loading box and its settled layout area
  // BEFORE mutating any styles so sibling positions never shift mid-measurement.
  const pairs: { box: HTMLElement; from: DOMRect; target: DOMRect }[] = [];
  for (const box of boxes) {
    if (box.getClientRects().length === 0) continue;
    const area = box.dataset.morphTarget;
    const panel = area ? targetLabel.querySelector<HTMLElement>(`[data-area="${area}"]`) : null;
    if (!panel || panel.getClientRects().length === 0) continue;
    const from = box.getBoundingClientRect();
    const target = panel.getBoundingClientRect();
    if (from.width > 0 && from.height > 0 && target.width > 0 && target.height > 0) {
      pairs.push({ box, from, target });
    }
  }
  if (!pairs.length) {
    finish();
    return;
  }

  // Invert: lock each morph box to its target area's exact final coordinates,
  // then transform it back to its centered loading rect for pure GPU playback.
  for (const { box, from, target } of pairs) {
    const dx = from.left - target.left;
    const dy = from.top - target.top;
    const sx = from.width / target.width;
    const sy = from.height / target.height;
    box.style.left = `${target.left}px`;
    box.style.top = `${target.top}px`;
    box.style.width = `${target.width}px`;
    box.style.height = `${target.height}px`;
    box.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
    box.style.opacity = "1";
    box.style.transition = "none";
  }

  root.classList.remove("is-loading");
  root.classList.add("is-morphing");
  // Force one style commit at the inverted start frame before enabling transitions.
  void targetLabel.offsetWidth;

  // Cancel cleanly if the viewport resizes mid-morph so no box lands on a stale rect.
  window.addEventListener("resize", finish, { once: true, passive: true });

  // Play: glide all visible boxes simultaneously into exact alignment, then fade
  // out seamlessly to reveal each white panel's fitted typography underneath.
  for (const { box } of pairs) {
    box.style.transition = `transform ${MORPH_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${FADE_OUT_MS}ms ease-out ${MORPH_MS - 20}ms`;
    box.style.transform = "translate3d(0, 0, 0) scale(1, 1)";
    box.style.opacity = "0";
  }

  endTimer = window.setTimeout(finish, MORPH_MS + FADE_OUT_MS + 20);
}

// Fetch the compiled collection and wait for web fonts in parallel. If loading
// the collection fails, the server-rendered fallback passages stay usable.
const [collection] = await Promise.all([
  loadCollection().catch((error: unknown) => {
    console.warn("The source collection could not be loaded; using the rendered passages:", error);
    return null;
  }),
  document.fonts.ready,
]);
stripSoftHyphensOnCopy(document);

// Among fits within GOOD_FIT_MARGIN of the best, each page refresh draws one
// random visit seed and hashes it per region so every section independently
// shuffles on reload while staying completely stable across resizes in the same visit.
const visitSeed = Math.floor(Math.random() * 0x100000000);
function regionDraw(region = ""): number {
  let h = (visitSeed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < region.length; i++) {
    h = Math.imul(h ^ region.charCodeAt(i), 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 0x100000000;
}

// Snapshot prior-visit seen counts once so reloads prioritize lesser-seen
// pieces while staying completely stable across resizes within this visit.
// Record initial load right away (so quick reloads rotate), and debounce
// subsequent resize updates so fleeting mid-drag layouts aren't counted.
const RESIZE_RECORD_SETTLE_MS = 1200;
const seenTracker = createVisitSeenTracker();
const groupBySourceId = buildGroupLookup(collection);
let recordedInitial = false;
let settleTimer: number | undefined;
label.addEventListener("compositionchange", event => {
  const report = (event as CustomEvent<CompositionReport>).detail;
  if (!report) return;
  if (!recordedInitial) {
    recordedInitial = true;
    seenTracker.record(displayedGroups(report, groupBySourceId));
    return;
  }
  if (settleTimer !== undefined) clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => {
    settleTimer = undefined;
    const settled = window.labelComposition?.report();
    if (settled) seenTracker.record(displayedGroups(settled, groupBySourceId));
  }, RESIZE_RECORD_SETTLE_MS);
});

try {
  window.labelComposition = startComposition(label, {
    collection,
    measurer: createMeasurer(),
    pick: (count, region) => regionDraw(region) * count,
    seen: seenTracker.initial,
    seed: visitSeed,
    debug: new URLSearchParams(location.search).has("fit-debug"),
  });
} finally {
  revealPage(label);
}
