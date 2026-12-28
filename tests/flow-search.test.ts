import test from "node:test";
import assert from "node:assert/strict";
import { fitProfiles } from "../src/fit-rules.ts";
import { fitFlow, flowFixedOverhead, maxFlowLineSpread } from "../src/flow-search.ts";
import type { FlowInput, FlowSource } from "../src/flow-search.ts";
import { syntheticMeasurer } from "./support/synthetic-measurer.ts";

/* In syntheticMeasurer, at size 10 a letter is 5px and a space is 2.5px;
   nine 4-letter words ("aaaa") fill a 200px line, and 1 line = 12px at baseLeading = 1.2. */
const words = (count: number, word = "aaaa"): string => Array.from({ length: count }, () => word).join(" ");

const STYLE = {
  fontStyle: "normal",
  fontWeight: "400",
  fontFamily: "synthetic",
  textTransform: "none",
} as const;

function makeFlow(overrides: Partial<FlowInput> & { sources: readonly FlowSource[] }): FlowInput {
  return {
    name: "outer-left",
    inline: 200,
    block: 300,
    gap: 6,
    dividerHeight: 1,
    heading: {
      style: STYLE,
      size: 10,
      baseTracking: 0,
      baseLeading: 1,
      profile: fitProfiles.label,
      language: "en",
      outerHeight: 14,
    },
    body: {
      style: STYLE,
      size: 10,
      baseTracking: 0,
      baseLeading: 1.2,
      profile: fitProfiles.note,
      optimizeBreaks: true,
      language: "en",
      outerEdges: 0,
    },
    minItems: 1,
    maxItems: 5,
    ...overrides,
  };
}

test("fitFlow packs multiple Title + Body modules to fill a column height that no single piece fills", () => {
  const measurer = syntheticMeasurer();
  // Target block = 250px.
  // For k = 2: fixedOverhead = 2*14 + 1*1 + 4*6 = 28 + 1 + 24 = 53px -> textBudget = 197px (~16.4 lines at 12px).
  // Two 8-line pieces = 16 lines -> 192px (stretched slightly within +0.06 leading -> 197px = 100% fill!).
  const sources: FlowSource[] = [
    { id: "a", title: "Craft!", text: words(72) }, // 8 lines
    { id: "b", title: "Notes!", text: words(72) }, // 8 lines
    { id: "c", title: "Short!", text: words(36) }, // 4 lines
  ];
  const fit = fitFlow(makeFlow({ block: 250, sources }), measurer);
  assert.ok(fit, "finds a 2-module pack");
  assert.equal(fit.items.length, 2);
  assert.deepEqual(fit.items.map(i => i.sourceId).sort(), ["a", "b"]);
  assert.equal(fit.status, "filled");
  assert.ok(fit.used <= 250.1 && fit.fill >= 0.99, `fills column cleanly (used=${fit.used}, fill=${fit.fill})`);
  assert.equal(
    fit.used,
    flowFixedOverhead(2, 14, 0, 1, 6) + 16 * fit.leadingPx,
    "used height matches exact flex-column geometry with shared leading",
  );
});

test("fitFlow enforces version-group exclusion and rejects titles wider than the column", () => {
  const measurer = syntheticMeasurer();
  const sources: FlowSource[] = [
    { id: "recipe-v1", group: "recipe", title: "Chicken!", text: words(72) },       // 8 lines
    { id: "recipe-v2", group: "recipe", title: "Chicken v2!", text: words(72) },    // 8 lines, SAME group!
    { id: "wide-title", title: "THIS HEADING IS FAR TOO WIDE FOR A 200PX COLUMN TO HOLD", text: words(72) }, // overflows 200px!
    { id: "valid-other", title: "Archive!", text: words(72) },                      // 8 lines, distinct group
  ];
  const fit = fitFlow(makeFlow({ block: 250, sources }), measurer);
  assert.ok(fit);
  assert.equal(fit.items.length, 2);
  const groups = fit.items.map(i => i.sourceGroup);
  assert.equal(new Set(groups).size, 2, "never packs two versions from the same group");
  assert.equal(fit.items.some(i => i.sourceId === "wide-title"), false, "skips snippets whose title overflows the column");
  assert.ok(fit.items.some(i => i.sourceId === "valid-other"));
});

test("fitFlow enforces roughly equal-sized sections and rejects lopsided pairings when balanced packs exist", () => {
  const measurer = syntheticMeasurer();
  // Block = 250px, k = 2 -> textBudget = 197px (~16.4 lines).
  // Lopsided pair (14L + 2L = 16L) has spread 12 > maxFlowLineSpread(8)=3 -> rejected in favor of (7L + 9L = 16L)!
  const sources: FlowSource[] = [
    { id: "huge", title: "Huge!", text: words(126) },   // 14 lines
    { id: "tiny", title: "Tiny!", text: words(18) },    // 2 lines
    { id: "bal-a", title: "Part A!", text: words(63) }, // 7 lines
    { id: "bal-b", title: "Part B!", text: words(81) }, // 9 lines
  ];
  const fit = fitFlow(makeFlow({ block: 250, sources }), measurer);
  assert.ok(fit);
  assert.equal(fit.balanced, true);
  assert.deepEqual(fit.items.map(i => i.sourceId).sort(), ["bal-a", "bal-b"]);
  const lines = fit.items.map(i => i.bodyFit.lines);
  assert.ok(Math.max(...lines) - Math.min(...lines) <= maxFlowLineSpread(lines.reduce((a, b) => a + b, 0) / lines.length));
});

test("fitFlow varies section count across k=2..5 balanced packs, prefers multi-section over 1 block, and falls back to 1 when needed", () => {
  const measurer = syntheticMeasurer();
  // Block = 325px:
  // k = 2: overhead = 53 -> textBudget = 272px (~22.67L) -> two 11L pieces (22L) fill cleanly!
  // k = 3: overhead = 86 -> textBudget = 239px (~19.92L) -> three 6L-7L pieces (20L = [6,7,7]) fill cleanly!
  // k = 1: overhead = 20 -> textBudget = 305px (~25.4L) -> 25L monolithic piece exists, but multi-section packs win!
  const sources: FlowSource[] = [
    { id: "mono", title: "Monolith!", text: words(225) }, // 25 lines
    { id: "two-a", title: "Half A!", text: words(99) },   // 11 lines
    { id: "two-b", title: "Half B!", text: words(99) },   // 11 lines
    { id: "tri-a", title: "Third A!", text: words(54) },  // 6 lines
    { id: "tri-b", title: "Third B!", text: words(63) },  // 7 lines
    { id: "tri-c", title: "Third C!", text: words(63) },  // 7 lines
  ];
  const counts = new Set(
    [0, 0.4, 0.8, 0.99].map(p => fitFlow(makeFlow({ block: 325, sources }), measurer, { pick: n => p * n })?.items.length),
  );
  assert.ok(counts.has(2) && counts.has(3), `both 2-section and 3-section balanced packs compete for variety: ${[...counts].join(",")}`);
  assert.equal(counts.has(1), false, "multi-section balanced packs beat a single monolithic block");

  // When only a single matching piece exists, k = 1 still fills cleanly as fallback.
  const singleOnly = fitFlow(makeFlow({ block: 325, sources: [sources[0]!] }), measurer);
  assert.ok(singleOnly && singleOnly.items.length === 1 && singleOnly.status === "filled");

  // itemCounts: [1, 2, 4, 5] skips 3-section packs completely even when 3-section pieces fit.
  const noThree = new Set(
    [0, 0.25, 0.5, 0.75, 0.99].map(p => fitFlow(makeFlow({ block: 325, itemCounts: [1, 2, 4, 5], sources }), measurer, { pick: n => p * n })?.items.length),
  );
  assert.equal(noThree.has(3), false, "explicit itemCounts skips forbidden 3-section splits");
  assert.ok(noThree.has(2), "still picks allowed 2-section split cleanly");
});
