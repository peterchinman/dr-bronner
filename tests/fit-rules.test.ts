import test from "node:test";
import assert from "node:assert/strict";
import { chooseFit, fitProfiles, GOOD_FIT_MARGIN, infeasibleReason, leadingForBox, penalties, scoreFit, scoringWeights, VARIETY_FILL_SLACK } from "../src/fit-rules.ts";
import type { FitMetrics } from "../src/fit-rules.ts";
import { expandListSources, regionPool, sourceDestinations, sourceText } from "../src/collection.ts";
import { compileContent } from "../scripts/compile.ts";

const collection = compileContent();

const fit = (overrides: Partial<FitMetrics> = {}): FitMetrics => ({
  sourceId: "one", mode: "block", inline: 300, block: 100,
  availableInline: 300, availableBlock: 100,
  trackingDelta: 0, leading: 1.25, baseLeading: 1.25, ...overrides,
});
const total = (metrics: FitMetrics): number => scoreFit(metrics).total;

test("overflow loses even when the rest of the passage fits perfectly", () => {
  const safe = fit({ sourceId: "safe", block: 90 });
  assert.equal(chooseFit([fit({ inline: 302 }), fit({ block: 102 }), safe])?.sourceId, "safe");
  assert.equal(chooseFit([fit({ block: 120 })]), null);
});

test("an infeasible candidate names the rule it breaks", () => {
  assert.equal(infeasibleReason(fit()), null);
  assert.match(infeasibleReason(fit({ inline: 302 })) ?? "", /inline/);
  assert.match(infeasibleReason(fit({ block: 102 })) ?? "", /block/);
  const spacing = { meanStretch: 0.5, maxStretch: 0.6, maxGap: 0.8, rivers: 1, short: 0, hyphens: 0 };
  assert.match(infeasibleReason(fit({ spacing })) ?? "", /gap/);
  assert.equal(total(fit({ spacing })), Infinity);
});

test("prefer fuller passages, then restrained typography", () => {
  const ideal = fit({ sourceId: "ideal" });
  assert.equal(chooseFit([
    fit({ sourceId: "short", block: 70 }),
    fit({ sourceId: "stretched", trackingDelta: 0.012 }),
    ideal,
  ])?.sourceId, "ideal");
});

test("the score is the sum of named penalties, each reported on its own", () => {
  const spacing = { meanStretch: 0.2, maxStretch: 0.4, maxGap: 0.6, rivers: 2, short: 1, hyphens: 2, tight: 1 };
  const { total: sum, terms } = scoreFit(fit({ block: 90, trackingDelta: 0.01, leading: 1.3, spacing, lineDistance: 1 }));
  assert.deepEqual(Object.keys(terms), Object.keys(penalties));
  assert.ok(Math.abs(Object.values(terms).reduce((a, b) => a + b, 0) - sum) < 1e-9);
  assert.ok(Math.abs(terms.fill! - 10) < 1e-9, "ten percent of unused fill is ten points");
  assert.equal(terms.rivers, 2 * scoringWeights.river);
  assert.equal(terms.tightLines, scoringWeights.tightLine);
  assert.equal(terms.hyphens, 2 * scoringWeights.hyphen);
  assert.equal(terms.shortLines, 8, "a lone word on a line costs eight points");
  assert.equal(terms.linePreference, scoringWeights.linePreference);
});

test("rivers, tight spaces, and heavy hyphenation are never traded for minor fill noise", () => {
  const clean = { meanStretch: 0.05, maxStretch: 0.1, maxGap: 0.35, rivers: 0, short: 0, hyphens: 0, tight: 0 };
  const withRiver = { ...clean, rivers: 1 };
  const withTight = { ...clean, tight: 1 };
  const withHyphens = { ...clean, hyphens: 2 };
  assert.equal(chooseFit([
    fit({ sourceId: "river", block: 100, spacing: withRiver }),
    fit({ sourceId: "clean", block: 98, spacing: clean }),
  ])?.sourceId, "clean", "a clean fit beats 2% extra fill with a river");
  assert.equal(chooseFit([
    fit({ sourceId: "tight", block: 100, spacing: withTight }),
    fit({ sourceId: "clean", block: 98.5, spacing: clean }),
  ])?.sourceId, "clean", "a clean fit beats 1.5% extra fill with cramped word spaces");
  assert.equal(chooseFit([
    fit({ sourceId: "hyphenated", block: 100, spacing: withHyphens }),
    fit({ sourceId: "clean", block: 98, spacing: clean }),
  ])?.sourceId, "clean", "a clean fit beats 2% extra fill with heavy hyphenation");
});

test("variety: pick chooses among sources within the good-fit margin, each at its best typography", () => {
  const candidates = [
    fit({ sourceId: "a", trackingDelta: 0.02 }), fit({ sourceId: "a" }),
    fit({ sourceId: "b", trackingDelta: 0.012 }),
    fit({ sourceId: "c", block: 80 }),
  ];
  assert.ok(GOOD_FIT_MARGIN > 0);
  assert.ok(total(fit({ sourceId: "c", block: 80 })) > total(fit()) + GOOD_FIT_MARGIN, "c is not a good fit");
  const choices = [0, 0.5, 1, 1.99, 7].map(position => chooseFit(candidates, { pick: count => position * count / 2 }));
  assert.deepEqual(choices.map(choice => choice?.sourceId), ["a", "a", "b", "b", "b"]);
  assert.equal(choices[0]?.trackingDelta, 0, "the chosen source uses its best tracking variant");
  assert.equal(chooseFit(candidates)?.sourceId, "a", "the default pick is the best fit");
});

test("variety never costs fill: only fits that fill like the best are good", () => {
  const full = fit({ sourceId: "full", trackingDelta: 0.012 });
  const short = fit({ sourceId: "short", block: 98.5 });
  assert.ok(scoreFit(short).total < scoreFit(full).total + GOOD_FIT_MARGIN, "the shorter fit scores within the margin");
  assert.ok(1.5 > VARIETY_FILL_SLACK, "but leaves more unused fill than the slack allows");
  for (const position of [0, 0.5, 0.99]) {
    assert.equal(chooseFit([full, short], { pick: count => position * count })?.sourceId, "full");
  }
});

test("uneven justified spacing costs points like a type adjustment, grotesque spacing more than any fill", () => {
  const even = { meanStretch: 0.05, maxStretch: 0.1, maxGap: 0.35, rivers: 0, short: 0, hyphens: 0 };
  const uneven = { meanStretch: 0.3, maxStretch: 0.6, maxGap: 0.7, rivers: 1, short: 0, hyphens: 0 };
  const grotesque = { meanStretch: 1.5, maxStretch: 2, maxGap: 0.74, rivers: 10, short: 0, hyphens: 0 };
  assert.ok(total(fit({ spacing: even })) < total(fit({ spacing: uneven })));
  assert.ok(Math.abs(total(fit({ spacing: even })) - total(fit()) - ((0.05 / 0.5) ** 3 * 10 + (0.1 / 0.75) ** 3 * 5)) < 1e-9);
  assert.equal(chooseFit([fit({ sourceId: "uneven", spacing: uneven }), fit({ sourceId: "even", spacing: even, block: 97 })])?.sourceId, "even", "evenness beats three percent of fill");
  assert.equal(chooseFit([fit({ sourceId: "uneven", spacing: uneven }), fit({ sourceId: "even", spacing: even, block: 90 })])?.sourceId, "uneven", "but not ten");
  assert.equal(chooseFit([fit({ sourceId: "stretched", spacing: grotesque }), fit({ sourceId: "half", spacing: even, block: 50 })])?.sourceId, "half", "a half-empty box beats one filled with doubled word spaces");
});

test("single-line and vertical regions optimize inline length", () => {
  assert.ok(total(fit({ mode: "line", inline: 290, block: 16 })) < total(fit({ mode: "line", inline: 200, block: 16 })));
});

test("line-height stays within the profile even when perfect fill is impossible", () => {
  const config = { lines: 5, size: 16, baseLeading: 1.25, profile: fitProfiles.body };
  assert.equal(leadingForBox({ ...config, available: 100 }), 20);
  assert.equal(leadingForBox({ ...config, available: 300 }), 16 * 1.31);
  assert.equal(leadingForBox({ ...config, available: 50 }), 16 * 1.19);
});

test("the features pool expands into multiple plain-text candidates without forced in-page destinations", () => {
  const pool = regionPool(collection, "features");
  const candidates = expandListSources(pool.sources);
  assert.ok(candidates.length > 1);
  for (const candidate of candidates) assert.deepEqual(sourceDestinations(candidate), []);
});

test("the compiled collection has unique source IDs and nonempty text", () => {
  assert.equal(new Set(collection.sources.map(source => source.id)).size, collection.sources.length);
  assert.ok(collection.sources.every(source => sourceText(source).trim()));
});
