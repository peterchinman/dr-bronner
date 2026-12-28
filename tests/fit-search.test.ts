import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { blockTrackingDeltas, containedSource, fitCandidates, GAP_ALLOWANCE, LINE_OVERRUN, solveLineTracking } from "../src/fit-search.ts";
import type { FitInput } from "../src/fit-search.ts";
import { fitProfiles, GOOD_FIT_MARGIN, justificationRules } from "../src/fit-rules.ts";
import { breakParagraphs, lineNaturalWidth } from "../src/line-breaks.ts";
import { createMeasurer, graphemeSegmenter, layoutKey } from "../src/text-measure.ts";
import type { Measurer } from "../src/text-measure.ts";
import { patchPretextSource, pretextPatch } from "../scripts/pretext-patch.ts";
import { syntheticMeasurer, syntheticSegments } from "./support/synthetic-measurer.ts";

/* At 10px a character is 5px and a space 2.5px, so a word gap may open to
   7.5px (0.75em) and shrink to 1.875px. Nine four-letter words make exactly
   200px; eight need 3.2px more per gap. A 48px block holds four lines. */
const input = (overrides: Partial<FitInput> = {}): FitInput => ({
  name: "test", mode: "block", profile: fitProfiles.body,
  style: { fontStyle: "normal", fontWeight: "400", fontFamily: "synthetic", textTransform: "none" },
  size: 10, baseTracking: 0, baseLeading: 1.2, inline: 200, block: 48, lineBounds: null,
  optimizeBreaks: true, language: "en", sources: [], ...overrides,
});
const words = (count: number): string => Array.from({ length: count }, () => "aaaa").join(" ");

test("the fullest feasible source wins; overflowing and excluded sources never do", () => {
  const sources = [{ id: "one-line", text: words(9) }, { id: "full", text: words(36) }, { id: "ten-lines", text: words(90) }];
  const measurer = syntheticMeasurer();
  const fit = fitCandidates(input({ sources }), measurer);
  assert.equal(fit?.sourceId, "full");
  assert.ok(fit.lines === 4 && fit.block <= 48 && fit.status === "filled");
  assert.equal(fitCandidates(input({ sources }), measurer, { exclude: new Set(["full"]) })?.sourceId, "one-line");
  assert.equal(fitCandidates(input({ sources: [sources[2]!] }), measurer), null, "a pool of oversized texts has no fit");
});

test("a selected passage is the only candidate, even when another would fit better", () => {
  const sources = [{ id: "one-line", text: words(9) }, { id: "full", text: words(36) }];
  assert.equal(fitCandidates(input({ sources }), syntheticMeasurer(), { only: "one-line", exclude: new Set(["one-line"]) })?.sourceId, "one-line");
});

test("the font size never changes; tracking and leading stay within the profile", () => {
  const sources = Array.from({ length: 30 }, (_, index) => ({ id: `w${index + 9}`, text: words(index + 9) }));
  for (const inline of [200, 222.5]) {
    const fit = fitCandidates(input({ inline, block: 72, sources }), syntheticMeasurer());
    assert.ok(fit, `something fits at ${inline}px`);
    assert.equal(fit.size, 10);
    assert.ok(fit.trackingDelta >= fitProfiles.body.tracking[0] - 1e-9 && fit.trackingDelta <= fitProfiles.body.tracking[1] + 1e-9,
      "tracking stays within the profile bounds");
    assert.ok(fit.leading >= 1.2 + fitProfiles.body.leading[0] - 1e-9 && fit.leading <= 1.2 + fitProfiles.body.leading[1] + 1e-9);
  }
});

test("an exact line bound accepts only that count; a range underfills below its minimum", () => {
  const three = { id: "three", text: words(27) };
  const five = { id: "five", text: words(45) };
  const measurer = syntheticMeasurer();
  assert.equal(fitCandidates(input({ sources: [three, five], lineBounds: { min: 5, max: 5 } }), measurer)?.sourceId, "five");
  const range = fitCandidates(input({ sources: [three], lineBounds: { min: 6, max: 8 } }), measurer);
  assert.ok(range && range.lines === 3 && range.status === "underfilled", "fewer lines than the minimum underfill the bounded box");
  assert.equal(range.availableBlock, 6 * range.leadingPx, "the region is as high as the bound's minimum");
  assert.equal(fitCandidates(input({ sources: [five], lineBounds: { min: 1, max: 2 } }), measurer), null);
});

test("a justified single line needs one whole passage that reaches the measure", () => {
  const line = (text: string) => fitCandidates(input({ mode: "line", inline: 120, block: 12, sources: [{ id: "line", text }] }), syntheticMeasurer());
  const fit = line("aaaa aaaaa aaaa aaaa aaaa");
  assert.ok(fit?.layout?.lines[0]?.justified && fit.lines === 1 && fit.fill >= 0.999);
  assert.equal(line("aa aa"), null, "gaps wider than the limit are missing coverage");
  assert.equal(line("a".repeat(22)), null, "a lone word at 92% cannot stand in for a justified line");
  assert.equal(line("a".repeat(24))?.sourceId, "line", "a lone word that reaches the measure is a fit");
});

test("the pre-filter bound holds for every feasible layout, so it never rules out a fit", () => {
  let state = 7;
  const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let sample = 0; sample < 80; sample++) {
    const text = Array.from({ length: 6 + Math.floor(random() * 50) }, () => {
      const length = 2 + Math.floor(random() * 9);
      return length > 6 ? `aaa­${"a".repeat(length - 3)}` : "a".repeat(length);
    }).join(" ");
    const size = 10;
    const tracking = [-0.5, 0, 1.2, 3.3][sample % 4]!;
    const prepared = syntheticSegments(text, size, tracking);
    const width = 60 + Math.floor(random() * 200);
    const unwrapped = lineNaturalWidth(prepared, 0, prepared.segments.length);
    const rules = { ...justificationRules, maxGap: Infinity, minLineFill: 0 };
    for (const layout of breakParagraphs(prepared, { width, size, rules })) {
      assert.ok(unwrapped <= layout.lines.length * (width * LINE_OVERRUN + size * GAP_ALLOWANCE),
        `sample ${sample}: ${unwrapped}px of text in ${layout.lines.length} lines of ${width}px`);
    }
  }
});

test("a source wider than the line budget is never searched", () => {
  const measurer = syntheticMeasurer();
  assert.equal(fitCandidates(input({ sources: [{ id: "long", text: words(400) }] }), measurer), null);
  assert.equal(measurer.searches, 0);
});

test("an uncovered region shows the fullest passage contained at natural spacing", () => {
  const sources = [{ id: "tiny", text: "aa" }, { id: "three", text: "aaaa aaaa aaaa" }, { id: "wide", text: words(60) }];
  const line = input({ mode: "line", inline: 120, block: 12, sources });
  assert.equal(fitCandidates(line, syntheticMeasurer()), null, "nothing meets the rules");
  assert.equal(containedSource(line, syntheticMeasurer()), "three");
  assert.equal(containedSource(line, syntheticMeasurer(), { exclude: new Set(["three"]) }), "tiny");
  assert.equal(containedSource(input({ mode: "line", inline: 5, sources }), syntheticMeasurer()), null, "nothing is contained in a sliver");
  const block = input({ inline: 100, block: 24, sources: [...sources, { id: "two-lines", text: words(6) }] });
  assert.equal(containedSource(block, syntheticMeasurer()), "two-lines", "two greedy lines fill two line boxes");
});

test("pick chooses among good fits; without it the best always wins", () => {
  const sources = [32, 33, 34, 35, 36].map(count => ({ id: `w${count}`, text: words(count) }));
  const measurer = syntheticMeasurer();
  const best = fitCandidates(input({ sources }), measurer);
  assert.equal(best?.sourceId, "w36");
  const last = fitCandidates(input({ sources }), measurer, { pick: count => count - 1 });
  assert.ok(last && last.sourceId !== best.sourceId && last.score <= best.score + GOOD_FIT_MARGIN);
});

test("single-line and ribbon fits solve continuous tracking analytically and refine shaping shifts", () => {
  // 20 characters at 5px = 100px at delta=0. At inline=101.5px, exact delta is +0.0075em (half of +0.015em).
  const text = "a".repeat(20);
  const req = input({
    mode: "line", profile: fitProfiles.display, optimizeBreaks: false,
    inline: 101.5, block: 12, sources: [{ id: "title", text }],
  });
  const fit = fitCandidates(req, syntheticMeasurer());
  assert.ok(fit);
  assert.ok(Math.abs(fit.trackingDelta - 0.0075) < 1e-6, `expected ~0.0075em, got ${fit.trackingDelta}`);
  assert.ok(Math.abs(fit.inline - 101.5) < 0.05, "reaches the exact measure without overflowing");

  // Negative tracking: 20 chars = 100px in 98.5px needs -0.0075em, not full -0.015em.
  const tightReq = input({
    mode: "line", profile: fitProfiles.display, optimizeBreaks: false,
    inline: 98.5, block: 12, sources: [{ id: "title", text }],
  });
  const tightFit = fitCandidates(tightReq, syntheticMeasurer());
  assert.ok(tightFit);
  assert.ok(Math.abs(tightFit.trackingDelta - (-0.0075)) < 1e-6, `expected ~-0.0075em, got ${tightFit.trackingDelta}`);
  assert.ok(Math.abs(tightFit.inline - 98.5) < 0.05);

  // Secant refinement handles a nonlinear shaping jump (e.g. ligature disablement off delta=0).
  const base = syntheticMeasurer();
  const nonlinear: Measurer = {
    ...base,
    unwrappedWidth(request) {
      const linear = base.unwrappedWidth(request);
      return request.tracking === 0 ? linear - 0.8 : linear;
    },
  };
  const refined = solveLineTracking(req, { id: "title", text }, nonlinear);
  const refinedWidth = nonlinear.unwrappedWidth({
    text, style: req.style, size: req.size, tracking: refined * req.size, width: req.inline, language: "en",
  });
  assert.ok(Math.abs(refinedWidth - req.inline) < 0.05, `secant refinement converged to ${refinedWidth}px vs ${req.inline}px`);
});

test("block fitting searches a 5-point tracking grid including intermediate half-bounds", () => {
  assert.deepEqual(blockTrackingDeltas(fitProfiles.body), [0, -0.006, 0.006, -0.012, 0.012]);
  assert.deepEqual(blockTrackingDeltas({ tracking: [0, 0], leading: [0, 0] }), [0]);
  // 27 words (3 lines * 9 words) at 196px: delta=0 shrinks every space to 0.80x (< tightSpace 0.85),
  // while -0.006em relieves the cramping cleanly at half the tracking cost of -0.012em.
  const fit = fitCandidates(input({
    inline: 196, block: 36, sources: [{ id: "three", text: words(27) }],
  }), syntheticMeasurer());
  assert.ok(fit);
  assert.equal(fit.trackingDelta, -0.006, "selects the intermediate half-bound tracking");
  assert.equal(fit.spacing?.tight, 0, "intermediate tracking avoids cramped word spaces");
});

test("preferredLines gently breaks ties in range line bounds without overriding spacing quality", () => {
  const three = { id: "three", text: words(27) };
  const four = { id: "four", text: words(36) };
  const five = { id: "five", text: words(45) };
  const measurer = syntheticMeasurer();
  const preferFour = fitCandidates(input({
    sources: [three, four, five],
    lineBounds: { min: 3, max: 5, preferredLines: 4 },
  }), measurer);
  assert.equal(preferFour?.sourceId, "four");
  assert.equal(preferFour?.terms.linePreference, 0);

  const preferFive = fitCandidates(input({
    sources: [three, four, five],
    lineBounds: { min: 3, max: 5, preferredLines: 5 },
  }), measurer);
  assert.equal(preferFive?.sourceId, "five");

  // Exact bounds ignore preferredLines.
  const exact = fitCandidates(input({
    sources: [three, four],
    lineBounds: { min: 3, max: 3, preferredLines: 4 },
  }), measurer);
  assert.equal(exact?.sourceId, "three");
  assert.equal(exact?.terms.linePreference, 0);
});

test("layoutKey quantizes width to 1/64px and graphemeSegmenter reuses per-locale instances", () => {
  const base = {
    text: "hello world",
    style: { fontStyle: "normal", fontWeight: "400", fontFamily: "sans-serif", textTransform: "none" },
    size: 16, tracking: 0, width: 200, language: "en", rules: justificationRules,
  };
  assert.equal(layoutKey({ ...base, width: 200 }), layoutKey({ ...base, width: 200.004 }), "sub-1/128px drift shares cache key");
  assert.notEqual(layoutKey({ ...base, width: 200 }), layoutKey({ ...base, width: 200 + 1 / 64 }), "distinct 1/64px units get distinct keys");
  assert.equal(graphemeSegmenter("en"), graphemeSegmenter("en"));
  assert.notEqual(graphemeSegmenter("en"), graphemeSegmenter("de"));
});

test("createMeasurer defers soft-hyphen shaping until layoutText and reuses quantized layout keys", () => {
  const previousOffscreen = globalThis.OffscreenCanvas;
  class FakeOffscreenCanvas {
    getContext() {
      return {
        font: "",
        measureText: (segment: string) => ({ width: segment.length * 5 }),
      };
    }
  }
  (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = FakeOffscreenCanvas;
  try {
    const measurer = createMeasurer();
    const request = {
      text: "in\u00ADter\u00ADna\u00ADtion\u00ADal com\u00ADpo\u00ADsi\u00ADtion",
      style: { fontStyle: "normal", fontWeight: "400", fontFamily: "synthetic", textTransform: "none" },
      size: 10, tracking: 0, width: 120, language: "en",
    };
    measurer.unwrappedWidth(request);
    assert.equal(measurer.stats().entries, 1, "unwrappedWidth pre-filter does not eagerly prepare word-shaping fragments");

    measurer.layoutText({ ...request, rules: justificationRules });
    assert.equal(measurer.stats().layouts, 1, "layoutText runs paragraph search with soft-hyphen shaping corrections");
    assert.equal(measurer.stats().entries, 1, "direct Canvas word measurements do not bloat preparedTexts cache");
    const hitsBefore = measurer.stats().layoutHits;
    measurer.layoutText({ ...request, width: 120.003, rules: justificationRules });
    assert.equal(measurer.stats().layoutHits, hitsBefore + 1, "subpixel width drift hits quantized layout cache");
  } finally {
    (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = previousOffscreen;
  }
});

test("pretextPatch falls back cleanly when Canvas lacks letterSpacing support", async () => {
  const pretextDir = join(process.cwd(), "node_modules/@chenglou/pretext/dist");
  for (const file of ["layout.js", "measurement.js", "line-break.js"]) {
    const path = join(pretextDir, file);
    const patched = patchPretextSource(path, readFileSync(path, "utf8"));
    assert.ok(patched.length > 0);
    if (file === "measurement.js") {
      assert.ok(!patched.includes("Pretext requires Canvas letterSpacing support"), "fallback never throws when letterSpacing is missing");
      assert.ok(patched.includes('const hasCanvasTracking = "letterSpacing" in ctx;'));
    }
  }
  // Bundle Pretext through pretextPatch and verify identical tracked widths with and without ctx.letterSpacing.
  const bundled = await build({
    stdin: {
      contents: `export { prepareWithSegments, walkLineRanges, clearCache } from "@chenglou/pretext";`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    write: false,
    plugins: [pretextPatch],
  });
  const code = bundled.outputFiles[0]!.text;
  const runWithCanvas = async (supportLetterSpacing: boolean): Promise<number> => {
    const previousOffscreen = globalThis.OffscreenCanvas;
    class FakeCanvas {
      getContext() {
        const ctx: { font: string; letterSpacing?: string; measureText: (seg: string) => { width: number } } = {
          font: "",
          measureText(seg: string) {
            const extra = supportLetterSpacing ? (parseFloat(ctx.letterSpacing ?? "0") || 0) * [...seg].length : 0;
            return { width: [...seg].length * 5 + extra };
          },
        };
        if (supportLetterSpacing) ctx.letterSpacing = "0px";
        return ctx;
      }
    }
    (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = FakeCanvas;
    try {
      const url = `data:text/javascript;base64,${Buffer.from(`${code}\n// mode=${supportLetterSpacing}`).toString("base64")}`;
      const mod = await import(url) as {
        prepareWithSegments: (text: string, font: string, options?: { letterSpacing?: number }) => unknown;
        walkLineRanges: (prepared: unknown, maxWidth: number, onLine: (line: { width: number }) => void) => number;
      };
      const prepared = mod.prepareWithSegments("hello world", "400 10px synthetic", { letterSpacing: 1 });
      let width = 0;
      mod.walkLineRanges(prepared, Infinity, line => { width = line.width; });
      return width;
    } finally {
      (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = previousOffscreen;
    }
  };
  const withCanvasTracking = await runWithCanvas(true);
  const withoutCanvasTracking = await runWithCanvas(false);
  // 11 characters * (5px + 1px tracking) = 66px in both modes.
  assert.equal(withCanvasTracking, 66);
  assert.equal(withoutCanvasTracking, 66);
});

test("trackToFill chooses the best-fitting single-line text first, then expands letter-spacing to fill width", () => {
  const measurer = syntheticMeasurer();
  // At size 20, synthetic charWidth = 10px, space = 5px.
  const fit = fitCandidates(input({
    mode: "line",
    profile: fitProfiles.display,
    size: 20,
    baseTracking: -0.4,
    baseLeading: 1,
    inline: 200,
    block: 20,
    optimizeBreaks: false,
    trackToFill: true,
    sources: [
      { id: "short", text: "SHORT!" },              // 6 chars -> ~58px
      { id: "best", text: "LOREM DOLOR SIT!" },     // 16 chars (2 spaces) -> ~144px
      { id: "too-long", text: "WAY TOO LONG FOR THIS SLOT!" }, // 27 chars -> > 200px
    ],
  }), measurer);
  assert.ok(fit);
  assert.equal(fit.sourceId, "best", "selects the best-fitting candidate under editorial bounds before expanding");
  assert.equal(fit.trackToFill, true);
  assert.equal(fit.status, "filled");
  assert.ok(fit.inline >= 199 && fit.inline <= 200, `expanded visual width (${fit.inline}) fills 200px without overflowing`);
  assert.ok(fit.tracking > 0, `positive letter-spacing (${fit.tracking}px) spans the remaining width`);
});

test("fitCandidates prunes uncompetitive short/long sources and uses coarse-to-fine tracking", () => {
  const base = syntheticMeasurer();
  let layoutCalls = 0;
  const counting: Measurer = {
    ...base,
    layoutText(request) {
      layoutCalls++;
      return base.layoutText(request);
    },
  };
  // 80 graded sources from 4 words to 83 words; box holds 4 lines (~36 words).
  const sources = Array.from({ length: 80 }, (_, index) => ({ id: `w${index + 4}`, text: words(index + 4) }));
  const fit = fitCandidates(input({ inline: 200, block: 48, sources }), counting);
  assert.ok(fit && fit.sourceId === "w36" && fit.lines === 4 && fit.status === "filled");
  // Exhaustive search would run 80 * 5 = 400 DP calls (at least ~180 under maxLines); pruning stays well below 60.
  assert.ok(layoutCalls < 60, `branch-and-bound + coarse-to-fine kept DP calls low (${layoutCalls})`);
});

test("createMeasurer reuses canonical 100px metrics across sizes for linear fonts", () => {
  const previousOffscreen = globalThis.OffscreenCanvas;
  class LinearFakeCanvas {
    getContext() {
      const ctx = {
        font: "",
        measureText(segment: string) {
          const match = ctx.font.match(/(\d+(?:\.\d+)?)px/);
          const px = match ? parseFloat(match[1]!) : 16;
          return { width: segment.length * px * 0.5 };
        },
      };
      return ctx;
    }
  }
  (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = LinearFakeCanvas;
  try {
    const measurer = createMeasurer();
    const style = { fontStyle: "normal", fontWeight: "400", fontFamily: "LinearTest", textTransform: "none" };
    const w16 = measurer.unwrappedWidth({ text: "hello world", style, size: 16, tracking: 0.32, width: 200, language: "en" });
    const missesAfter16 = measurer.stats().misses;
    const w20 = measurer.unwrappedWidth({ text: "hello world", style, size: 20, tracking: 0.4, width: 250, language: "en" });
    const w10 = measurer.unwrappedWidth({ text: "hello world", style, size: 10, tracking: 0.2, width: 125, language: "en" });
    assert.equal(measurer.stats().misses, missesAfter16, "same em-tracking at 20px and 10px reuses canonical 100px entry");
    assert.ok(Math.abs(w20 / w16 - 20 / 16) < 1e-6);
    assert.ok(Math.abs(w10 / w16 - 10 / 16) < 1e-6);
  } finally {
    (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = previousOffscreen;
  }
});

test("fitCandidates excludes all length versions belonging to an excluded group", () => {
  const measurer = syntheticMeasurer();
  const sources = [
    { id: "recipe", text: words(36) },
    { id: "recipe-v2", group: "recipe", text: words(35) },
    { id: "other", text: words(34) },
  ];
  const first = fitCandidates(input({ inline: 200, block: 48, sources }), measurer);
  assert.equal(first?.sourceId, "recipe");
  assert.equal(first?.sourceGroup, "recipe");

  // Excluding `first.sourceGroup` skips BOTH `recipe` AND `recipe-v2`!
  const second = fitCandidates(input({ inline: 200, block: 48, sources }), measurer, {
    exclude: new Set([first!.sourceGroup]),
  });
  assert.equal(second?.sourceId, "other", "never shows a second version of the same text simultaneously");
});

test("trackToFill regions rotate randomly among well-proportioned headlines when pick varies", () => {
  const measurer = syntheticMeasurer();
  const shoutInput = input({
    mode: "line",
    profile: fitProfiles.shout,
    size: 20,
    baseTracking: -0.4,
    baseLeading: 1,
    inline: 200,
    block: 20,
    optimizeBreaks: false,
    trackToFill: true,
    sources: [
      { id: "tiny", text: "HI!" },                  // ~28px (<50% natural) -> excluded from variety
      { id: "honeydusk", text: "HONEYDUSK!" },      // ~96px -> ~116px? Let's make 13 chars (~125px, 62%)
      { id: "text-based", text: "TEXT-BASED!!" },   // ~115px (58%)
      { id: "fuller", text: "ALL-ONE! NOW!" },      // ~125px (63%)
    ],
  });
  const picked = new Set([0, 0.5, 0.99].map(p => fitCandidates(shoutInput, measurer, { pick: count => p * count })?.sourceId));
  assert.ok(picked.size >= 2, `expected multiple trackToFill candidates to compete for random pick, got ${[...picked].join(", ")}`);
  assert.equal(picked.has("tiny"), false, "ultra-short candidate under 50% natural width is not stretched absurdly");
});
