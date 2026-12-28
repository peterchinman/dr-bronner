import test from "node:test";
import assert from "node:assert/strict";
import { columnFactor, fitColumn, fitIntrinsicStack, leadingFactorRange, shareBounds } from "../src/column-search.ts";
import type { ColumnInput, IntrinsicStackInput } from "../src/column-search.ts";
import { fitCandidates } from "../src/fit-search.ts";
import type { FitInput } from "../src/fit-search.ts";
import { columnRules, fitProfiles } from "../src/fit-rules.ts";
import { syntheticMeasurer } from "./support/synthetic-measurer.ts";

/* At 10px a character is 5px and a space 2.5px; nine four-letter words fill
   a 200px line exactly. A line is 12px at the role's leading of 1.2. */
const words = (count: number): string => Array.from({ length: count }, () => "aaaa").join(" ");
const member = (name: string, sources: FitInput["sources"], overrides: Partial<FitInput> = {}): FitInput => ({
  name, mode: "block", profile: fitProfiles.body,
  style: { fontStyle: "normal", fontWeight: "400", fontFamily: "synthetic", textTransform: "none" },
  size: 10, baseTracking: 0, baseLeading: 1.2, inline: 200, block: 0, lineBounds: null,
  optimizeBreaks: true, language: "en", sources, ...overrides,
});
const pool = (prefix: string, counts: number[]) => counts.map(count => ({ id: `${prefix}${count}`, text: words(count * 9) }));
const column = (height: number, shares = [0.4, 0.6], tolerance?: number): ColumnInput => ({
  name: "test", height, shareTolerance: tolerance,
  members: [
    { input: member("upper", pool("u", [1, 2, 3, 4, 5, 6, 7])), share: shares[0]! },
    { input: member("lower", pool("l", [1, 2, 3, 4, 5, 6, 7, 8, 9])), share: shares[1]! },
  ],
});

test("a column fills a height that neither of its fixed boxes could", () => {
  // 130px split 40/60 gives boxes of 52px and 78px. Four lines reach at most
  // 50.4px and five need 54.7px, so the upper box always leaves space; six
  // and seven lines leave the lower box short too.
  const input = column(130);
  const separate = input.members.map(({ input: region, share }) => fitCandidates({ ...region, block: share * 130 }, syntheticMeasurer()));
  const separateUsed = separate.reduce((sum, fit) => sum + (fit?.block ?? 0), 0);
  const fit = fitColumn(input, syntheticMeasurer());
  assert.ok(fit);
  assert.ok(130 - separateUsed > 4, `the fixed boxes leave ${130 - separateUsed}px`);
  assert.ok(fit.residual < 1, `the column leaves ${fit.residual}px`);
});

/* No member's text takes more than its upper bound, and the others always
   keep room for their lower bounds: a short member leaves space, not height
   for its neighbours. */
function assertAllotments(input: ColumnInput, shares: readonly number[], tolerance: number, label: string): void {
  shares.forEach((share, index) => assert.ok(share <= input.members[index]!.share + tolerance + 1e-9, `${label}: member ${index} takes ${share}`));
  const allotted = shares.reduce((sum, share, index) => sum + Math.max(share, input.members[index]!.share - tolerance), 0);
  assert.ok(allotted <= 1 + 1e-6, `${label}: allotments sum to ${allotted}`);
}

test("every member is allotted its designed share within the tolerance", () => {
  for (const height of [96, 130, 151, 177.5]) {
    const input = column(height);
    const fit = fitColumn(input, syntheticMeasurer());
    assert.ok(fit, `${height}px has a column fit`);
    assertAllotments(input, fit.shares, columnRules.shareTolerance, `${height}px`);
    assert.ok(Math.abs(fit.used + fit.residual - height) < 1e-6);
  }
  const narrowInput = column(130, [0.4, 0.6], 0.02);
  const narrow = fitColumn(narrowInput, syntheticMeasurer());
  assert.ok(narrow, "a narrow tolerance still composes");
  assertAllotments(narrowInput, narrow.shares, 0.02, "a column's own tolerance overrides the default");
  const wide = fitColumn(column(130, [0.4, 0.6], 0.3), syntheticMeasurer());
  assert.ok(wide && wide.residual <= narrow.residual, "a wider tolerance never fills less");
});

test("members share one leading factor inside every member's profile", () => {
  const fit = fitColumn(column(130), syntheticMeasurer());
  assert.ok(fit);
  const [low, high] = leadingFactorRange(column(130).members);
  assert.ok(fit.leadingFactor >= low && fit.leadingFactor <= high);
  for (const memberFit of fit.members) {
    assert.ok(Math.abs(memberFit.leading / memberFit.baseLeading - fit.leadingFactor) < 0.01, "each member's leading follows the shared factor");
    assert.equal(memberFit.ownBlock, memberFit.block, "a member takes the height of its own lines");
  }
});

test("line counts that cannot share the column are rejected", () => {
  const input = column(130);
  assert.equal(columnFactor(input, [7, 9]), null, "sixteen lines overflow 130px");
  assert.equal(columnFactor(input, [9, 1]), null, "the upper member cannot take most of the column");
  const bounds = shareBounds(input);
  assert.equal(bounds[0]!.low, 0.25 * 130);
  assert.ok(columnFactor(input, [1, 1]) !== null, "short members are allowed; the space they leave is the residual");
});

test("sources stay distinct across members, other regions' sources stay excluded, and a pinned passage stays", () => {
  const shared = [{ id: "both", text: words(36) }, { id: "upper-only", text: words(27) }];
  const input: ColumnInput = { name: "test", height: 100, members: [
    { input: member("upper", shared), share: 0.5 },
    { input: member("lower", [...shared, { id: "lower-only", text: words(45) }]), share: 0.5 },
  ] };
  const fit = fitColumn(input, syntheticMeasurer());
  assert.ok(fit && fit.members[0]!.sourceId !== fit.members[1]!.sourceId);
  const excluded = fitColumn(input, syntheticMeasurer(), { exclude: new Set(["both"]) });
  assert.ok(excluded && excluded.members.every(fitted => fitted.sourceId !== "both"));
  const pinned = fitColumn(input, syntheticMeasurer(), { pinned: new Map([["upper", "upper-only"]]) });
  assert.equal(pinned?.members[0]?.sourceId, "upper-only");
});

test("a column with a member that has no candidate has no column fit", () => {
  const input: ColumnInput = { name: "test", height: 100, members: [
    { input: member("upper", [{ id: "gappy", text: "aa aa" }]), share: 0.5 },
    { input: member("lower", pool("l", [3, 4])), share: 0.5 },
  ] };
  assert.equal(fitColumn(input, syntheticMeasurer()), null);
});

test("among equal fills the designed proportions win", () => {
  // Ten lines fill 120px at the role's own leading as 4 + 6 or as 6 + 4; the designed 40/60 split wins.
  const fit = fitColumn(column(120), syntheticMeasurer());
  assert.deepEqual(fit?.members.map(member => member.lines), [4, 6]);
  assert.ok(fit && fit.terms.share! < 1e-6);
});

test("an intrinsic stack prefers target line counts, leaves zero residual, and clamps cleanly to tight budgets", () => {
  const stackInput = (maxHeight: number): IntrinsicStackInput => ({
    name: "panel",
    maxHeight,
    members: [
      { input: member("topics", pool("t", [2, 3, 4, 5])), lines: { min: 2, max: 4 }, targetLines: 3 },
      { input: member("features", pool("f", [3, 4, 5, 6])), lines: { min: 3, max: 5 }, targetLines: 5 },
    ],
  });
  // Generous budget: picks target 3 + 5 = 8 lines (96px), with each member's ownBlock equal to its exact lines.
  const ample = fitIntrinsicStack(stackInput(200), syntheticMeasurer());
  assert.ok(ample);
  assert.deepEqual(ample.members.map(m => m.lines), [3, 5]);
  assert.equal(ample.used, 96);
  for (const m of ample.members) {
    assert.equal(m.ownBlock, m.block, "intrinsic stack member takes its exact line height with zero residual");
    assert.equal(m.fill, 1);
  }
  // Tight budget (72px = 6 lines): steps down cleanly without overflowing the viewport budget.
  const tight = fitIntrinsicStack(stackInput(72), syntheticMeasurer());
  assert.ok(tight);
  assert.ok(tight.used <= 72.1, `tight budget respected (${tight.used}px <= 72px)`);
  assert.deepEqual(tight.members.map(m => m.lines), [2, 4]);
});

test("fitColumn and fitIntrinsicStack never pick two length versions from the same group simultaneously", () => {
  const sharedSources = [
    { id: "story-short", group: "story", text: words(27) }, // 3 lines
    { id: "story-long", group: "story", text: words(45) },  // 5 lines
    { id: "alt-long", text: words(45) },                    // 5 lines
  ];
  const stack: IntrinsicStackInput = {
    name: "panel",
    maxHeight: 200,
    members: [
      { input: member("topics", sharedSources), lines: { min: 2, max: 4 }, targetLines: 3 },
      { input: member("features", sharedSources), lines: { min: 4, max: 6 }, targetLines: 5 },
    ],
  };
  const fit = fitIntrinsicStack(stack, syntheticMeasurer());
  assert.ok(fit);
  assert.equal(fit.members[0]?.sourceId, "story-short");
  assert.equal(fit.members[1]?.sourceId, "alt-long", "skips story-long because story-short already used group 'story'");
});

test("a flexible-tolerance column prefers its designed ratio when available, and flexes to fill 100% when sparse", () => {
  // 10 lines * 12px = 120px column height; preferred ratio 30/70 (3 lines + 7 lines).
  const dense: ColumnInput = {
    name: "bottom",
    height: 120,
    shareTolerance: 0.55,
    members: [
      { input: member("story-lead", pool("lead", [1, 3, 6])), share: 0.3 },
      { input: member("story", pool("story", [4, 7, 9])), share: 0.7 },
    ],
  };
  const denseFit = fitColumn(dense, syntheticMeasurer());
  assert.ok(denseFit);
  assert.deepEqual(denseFit.members.map(m => m.lines), [3, 7], "picks preferred 30/70 ratio when available");

  // Sparse pool lacks 3+7, only has 1-line lead and 9-line story (or 6+4): flexes to fill 100% with zero gap!
  const sparse: ColumnInput = {
    name: "bottom",
    height: 120,
    shareTolerance: 0.55,
    members: [
      { input: member("story-lead", pool("lead", [1, 2])), share: 0.3 },
      { input: member("story", pool("story", [9])), share: 0.7 },
    ],
  };
  const sparseFit = fitColumn(sparse, syntheticMeasurer());
  assert.ok(sparseFit);
  assert.deepEqual(sparseFit.members.map(m => m.lines), [1, 9], "flexes outside preferred ratio to fill 100% instead of leaving a gap");
  assert.equal(sparseFit.used, 120);
  assert.equal(sparseFit.residual, 0);
});
