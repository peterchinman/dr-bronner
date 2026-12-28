import test from "node:test";
import assert from "node:assert/strict";
import { columnGap, regionGap } from "../src/coverage.ts";
import { fitColumn } from "../src/column-search.ts";
import type { ColumnInput } from "../src/column-search.ts";
import { fitCandidates } from "../src/fit-search.ts";
import type { FitInput } from "../src/fit-search.ts";
import { fitProfiles } from "../src/fit-rules.ts";
import { syntheticMeasurer } from "./support/synthetic-measurer.ts";

/* At 10px a character is 5px and a space 2.5px; nine four-letter words fill a
   200px line exactly, and a line is 12px at the role's leading of 1.2. */
const words = (count: number): string => Array.from({ length: count }, () => "aaaa").join(" ");
const region = (sources: FitInput["sources"], block: number, name = "test"): FitInput => ({
  name, mode: "block", profile: fitProfiles.body,
  style: { fontStyle: "normal", fontWeight: "400", fontFamily: "synthetic", textTransform: "none" },
  size: 10, baseTracking: 0, baseLeading: 1.2, inline: 200, block, lineBounds: null,
  optimizeBreaks: true, language: "en", sources,
});

test("a full region, or one left short only by whole lines, lists nothing", () => {
  const measurer = syntheticMeasurer();
  const full = region([{ id: "four", text: words(36) }], 48);
  assert.equal(regionGap(full, fitCandidates(full, measurer)!.block, measurer), null);
  // 53px: four lines reach 50.4px and five need 57px, so 2.6px are the geometry's.
  const between = region([{ id: "four", text: words(36) }, { id: "five", text: words(45) }], 53);
  assert.equal(regionGap(between, fitCandidates(between, measurer)!.block, measurer), null);
});

test("a region whose pool lacks the line count it needs lists that count and its length", () => {
  const measurer = syntheticMeasurer();
  const input = region([{ id: "two", text: words(18) }], 48);
  const fit = fitCandidates(input, measurer);
  assert.equal(fit?.lines, 2);
  const gap = regionGap(input, fit.block, measurer);
  assert.ok(gap);
  assert.equal(gap.unavoidable, 0);
  assert.ok(gap.unused > 20);
  const [member] = gap.members;
  assert.deepEqual(member?.feasibleLines, [2]);
  assert.equal(member?.wanted[0]?.lines, 4, "four lines would fill the box");
  assert.ok(Math.abs(member.wanted[0].characters - 4 * 9 * 5) <= 4 * 9, `about 180 characters, not ${member.wanted[0].characters}`);
});

test("a column lists the members whose pools lack the counts a fuller column needs", () => {
  const measurer = syntheticMeasurer();
  const column: ColumnInput = { name: "panel", height: 120, members: [
    { input: region([{ id: "u1", text: words(9) }], 0, "upper"), share: 0.4 },
    { input: region([4, 5, 6, 7].map(count => ({ id: `l${count}`, text: words(count * 9) })), 0, "lower"), share: 0.6 },
  ] };
  const fit = fitColumn(column, measurer);
  assert.ok(fit && fit.residual > 12, `one upper line leaves ${fit?.residual}px`);
  const gap = columnGap(column, fit.used, measurer);
  assert.ok(gap && gap.kind === "column");
  assert.ok(gap.unused > gap.unavoidable + 6);
  const upper = gap.members.find(member => member.region === "upper");
  assert.ok(upper && upper.wanted.length && upper.wanted.every(want => want.lines > 1), "the upper pool needs longer passages");
});
