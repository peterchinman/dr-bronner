import test from "node:test";
import assert from "node:assert/strict";
import { chooseFit, selectGoodFit } from "../src/fit-rules.ts";
import type { FitMetrics } from "../src/fit-rules.ts";
import { fitCandidates } from "../src/fit-search.ts";
import type { FitInput } from "../src/fit-search.ts";
import { fitFlow } from "../src/flow-search.ts";
import type { FlowInput } from "../src/flow-search.ts";
import { fitProfiles } from "../src/fit-rules.ts";
import {
  buildGroupLookup,
  createVisitSeenTracker,
  displayedGroups,
  loadSeenCounts,
  saveSeenCounts,
  SEEN_STORAGE_KEY,
} from "../src/seen.ts";
import type { StorageLike } from "../src/seen.ts";
import { syntheticMeasurer } from "./support/synthetic-measurer.ts";

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem(key: string) { return Object.hasOwn(data, key) ? data[key]! : null; },
    setItem(key: string, value: string) { data[key] = value; },
  };
}

const metric = (sourceId: string, overrides: Partial<FitMetrics> = {}): FitMetrics => ({
  sourceId,
  mode: "block",
  trackingDelta: 0,
  baseLeading: 1.4,
  leading: 1.4,
  inline: 300,
  availableInline: 300,
  block: 100,
  availableBlock: 100,
  ...overrides,
});

test("chooseFit prioritizes lesser-seen good fits by version group without degrading typography", () => {
  const a = metric("a-v1", { sourceGroup: "story-a" });
  const a2 = metric("a-v2", { sourceGroup: "story-a" });
  const b = metric("b", { sourceGroup: "story-b" });
  const bad = metric("unseen-poor", { sourceGroup: "story-poor", block: 60 });

  // Without seen counts, pick=0 takes first best ("a-v1").
  assert.equal(chooseFit([a, a2, b, bad])?.sourceId, "a-v1");

  // Once story-a has been seen, both a-v1 and a-v2 are deprioritized in favor of story-b,
  // while the poorly fitting unseen candidate is still excluded by goodFits.
  const seen = new Map([["story-a", 1]]);
  assert.equal(chooseFit([a, a2, b, bad], { seen })?.sourceId, "b");

  // Once both story-a and story-b have been seen equally, pick breaks ties cleanly.
  const tied = new Map([["story-a", 2], ["story-b", 2]]);
  assert.equal(chooseFit([a, b], { seen: tied, pick: () => 0 })?.sourceId, "a-v1");
  assert.equal(chooseFit([a, b], { seen: tied, pick: count => count - 1 })?.sourceId, "b");
});

test("selectGoodFit uses mean seen count across multi-item candidates so larger packs stay competitive", () => {
  const smallSeen = { id: "2-pack", groups: ["g1", "g2"] };
  const largeSeen = { id: "4-pack", groups: ["g1", "g2", "g3", "g4"] };
  const freshPack = { id: "fresh-4-pack", groups: ["g1", "g5", "g6", "g7"] };
  const seen = new Map([["g1", 1], ["g2", 1], ["g3", 1], ["g4", 1]]);

  // Mean seen: smallSeen = 1.0, largeSeen = 1.0 (tied!), freshPack = 0.25 (wins!).
  assert.equal(selectGoodFit([smallSeen, largeSeen, freshPack], () => 0, c => c.groups, seen)?.id, "fresh-4-pack");
  // When all items have been seen once, 2-pack and 4-pack tie on mean seen (1.0), so pick can reach either.
  assert.equal(selectGoodFit([smallSeen, largeSeen], count => count - 1, c => c.groups, seen)?.id, "4-pack");
});

test("visit seen tracker freezes initial counts across resizes, records each group once per visit, and handles broken storage", () => {
  const storage = memoryStorage({ [SEEN_STORAGE_KEY]: JSON.stringify({ alpha: 2, junk: -3, bad: "x" }) });
  const tracker = createVisitSeenTracker(storage);
  assert.deepEqual([...tracker.initial.entries()], [["alpha", 2]]);

  // First record increments alpha -> 3 and beta -> 1, while `initial` remains frozen at alpha -> 2.
  assert.equal(tracker.record(["alpha", "beta", "beta#s0-n5"]), true);
  assert.equal(tracker.initial.get("alpha"), 2);
  assert.equal(tracker.initial.get("beta"), undefined);
  assert.equal(tracker.current.get("alpha"), 3);
  assert.equal(tracker.current.get("beta"), 1);

  // Re-recording the same groups during resizes is a no-op (no double-counting).
  assert.equal(tracker.record(["alpha", "beta"]), false);
  assert.equal(tracker.current.get("alpha"), 3);
  assert.equal(tracker.current.get("beta"), 1);

  // Revealing a new region on resize records it once for the next visit.
  assert.equal(tracker.record(["gamma"]), true);
  assert.deepEqual([...loadSeenCounts(storage).entries()], [["alpha", 3], ["beta", 1], ["gamma", 1]]);

  // Corrupt or throwing storage degrades gracefully without throwing.
  const corrupt = memoryStorage({ [SEEN_STORAGE_KEY]: "{not-json" });
  assert.equal(loadSeenCounts(corrupt).size, 0);
  const throwing: StorageLike = {
    getItem() { throw new Error("SecurityError"); },
    setItem() { throw new Error("QuotaExceededError"); },
  };
  const safeTracker = createVisitSeenTracker(throwing);
  assert.equal(safeTracker.record(["alpha"]), true);
  saveSeenCounts(new Map([["alpha", 1]]), throwing);
});

test("displayedGroups resolves version groups from regions and flows and skips no-fit regions", () => {
  const lookup = buildGroupLookup({
    regions: {},
    sources: [
      { id: "so-you-don-t-v2", group: "so-you-don-t", tags: ["excerpt"], text: "Story" },
      { id: "wing-a", tags: ["wing"], title: "A", text: "Wing body" },
    ],
  });
  const groups = displayedGroups({
    regions: [
      { region: "story", status: "filled", source: "so-you-don-t-v2", fill: 1, lastLineFill: 1, fontSize: 16, lineHeight: 20, letterSpacing: 0, lines: 4, lineBounds: null, column: null, spacing: null, score: 0, terms: {} },
      { region: "topics", status: "filled", source: "topics#s2-n8", fill: 1, lastLineFill: 1, fontSize: 16, lineHeight: 20, letterSpacing: 0, lines: 3, lineBounds: null, column: null, spacing: null, score: 0, terms: {} },
      { region: "intro", status: "no-fit", source: "unfitted-bio", available: { inline: 100, block: 20 }, candidates: 1, tags: ["bio"], sourceLengths: [10, 10], fontSize: 16, lineBounds: null },
    ],
    flows: [
      { flow: "outer-left", status: "composed", height: 400, used: 390, residual: 10, fill: 0.975, leadingFactor: 1.2, items: [{ source: "wing-a", title: "A", lines: 5 }], score: 0, terms: {} },
    ],
  }, lookup);
  assert.deepEqual([...groups].sort(), ["so-you-don-t", "topics", "wing-a"]);
});

test("reloading with seen tracking cycles through every fitting candidate before repeating", () => {
  const measurer = syntheticMeasurer();
  const input: FitInput = {
    name: "poetry-left",
    mode: "line",
    profile: fitProfiles.rail,
    style: { fontStyle: "normal", fontWeight: "600", fontFamily: "synthetic", textTransform: "none" },
    size: 10,
    baseTracking: 0,
    baseLeading: 1,
    inline: 110,
    block: 12,
    lineBounds: null,
    optimizeBreaks: false,
    language: "en",
    sources: [
      { id: "line-a", text: "aaaa bbbb cccc dddd eeee" },
      { id: "line-b", text: "ffff gggg hhhh iiii jjjj" },
      { id: "line-c", text: "kkkk llll mmmm nnnn oooo" },
    ],
  };

  const storage = memoryStorage();
  const visits: string[] = [];
  for (let v = 0; v < 3; v++) {
    const tracker = createVisitSeenTracker(storage);
    const fit = fitCandidates(input, measurer, { seen: tracker.initial, pick: () => 0 });
    assert.ok(fit);
    visits.push(fit.sourceId);
    tracker.record([fit.sourceGroup]);
  }
  assert.equal(new Set(visits).size, 3, `expected all 3 distinct lines across 3 visits, got ${visits.join(", ")}`);
});

test("fitFlow rotates to unseen wing modules on subsequent reloads", () => {
  const measurer = syntheticMeasurer();
  const bodyText = Array.from({ length: 72 }, () => "aaaa").join(" ");
  const style = { fontStyle: "normal", fontWeight: "400", fontFamily: "synthetic", textTransform: "none" } as const;
  const flowInput: FlowInput = {
    name: "outer-left",
    inline: 200,
    block: 250,
    gap: 6,
    dividerHeight: 1,
    heading: {
      style,
      size: 10,
      baseTracking: 0,
      baseLeading: 1,
      profile: fitProfiles.label,
      language: "en",
      outerHeight: 14,
    },
    body: {
      style,
      size: 10,
      baseTracking: 0,
      baseLeading: 1.2,
      profile: fitProfiles.note,
      optimizeBreaks: true,
      language: "en",
      outerEdges: 0,
    },
    minItems: 2,
    maxItems: 2,
    itemCounts: [2],
    sources: [
      { id: "w1", title: "Craft!", text: bodyText },
      { id: "w2", title: "Notes!", text: bodyText },
      { id: "w3", title: "Poems!", text: bodyText },
      { id: "w4", title: "Works!", text: bodyText },
    ],
  };

  const storage = memoryStorage();
  const visit1Tracker = createVisitSeenTracker(storage);
  const fit1 = fitFlow(flowInput, measurer, { seen: visit1Tracker.initial, pick: () => 0 });
  assert.ok(fit1 && fit1.items.length === 2);
  const firstIds = new Set(fit1.items.map(i => i.sourceId));
  visit1Tracker.record(fit1.items.map(i => i.sourceGroup));

  const visit2Tracker = createVisitSeenTracker(storage);
  const fit2 = fitFlow(flowInput, measurer, { seen: visit2Tracker.initial, pick: () => 0 });
  assert.ok(fit2 && fit2.items.length === 2);
  assert.ok(fit2.items.every(i => !firstIds.has(i.sourceId)), `visit 2 should pick unseen wing items instead of ${[...firstIds].join(", ")}`);
});
