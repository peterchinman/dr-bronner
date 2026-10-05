import test from "node:test";
import assert from "node:assert/strict";
import { chooseFit, fitProfiles, GOOD_FIT_MARGIN, leadingForBox, scoreFit } from "../src/fit-rules.ts";
import type { FitMetrics } from "../src/fit-rules.ts";
import { regionPool, sourceText } from "../src/collection.ts";
import { compileContent } from "../scripts/compile.ts";

const collection = compileContent();

const fit = (overrides: Partial<FitMetrics> = {}): FitMetrics => ({
  sourceId: "one", mode: "block", inline: 300, block: 100,
  availableInline: 300, availableBlock: 100,
  scale: 1, trackingDelta: 0, leading: 1.25, baseLeading: 1.25,
  lines: 5, lastLineFill: 0.9, ...overrides,
});

test("overflow loses even when the rest of the passage fits perfectly", () => {
  const safe = fit({ sourceId: "safe", block: 90 });
  assert.equal(chooseFit([fit({ inline: 302 }), fit({ block: 102 }), safe])?.sourceId, "safe");
  assert.equal(chooseFit([fit({ block: 120 })]), null);
});

test("prefer fuller passages, then restrained typography and a useful last line", () => {
  const ideal = fit({ sourceId: "ideal" });
  assert.equal(chooseFit([
    fit({ sourceId: "short", block: 70 }),
    fit({ sourceId: "stub", lastLineFill: 0.1 }),
    fit({ sourceId: "stretched", scale: 1.05, trackingDelta: 0.012 }),
    ideal,
  ])?.sourceId, "ideal");
});

test("a small quality difference does not switch the previously chosen source", () => {
  const previous = fit({ sourceId: "previous", lastLineFill: 0.89 });
  assert.equal(chooseFit([fit(), previous], "previous")?.sourceId, "previous");
  assert.equal(chooseFit([fit(), fit({ ...previous, block: 75 })], "previous")?.sourceId, "one");
});

test("variety: pick chooses among sources within the good-fit margin, each at its best typography", () => {
  const candidates = [
    fit({ sourceId: "a", scale: 1.05 }), fit({ sourceId: "a" }),
    fit({ sourceId: "b", lastLineFill: 0.8 }),
    fit({ sourceId: "c", block: 80 }),
  ];
  assert.ok(GOOD_FIT_MARGIN > 0);
  assert.ok(scoreFit(fit({ sourceId: "c", block: 80 })) > scoreFit(fit()) + GOOD_FIT_MARGIN, "c is not a good fit");
  const choices = [0, 0.5, 1, 1.99, 7].map(position => chooseFit(candidates, null, count => position * count / 2));
  assert.deepEqual(choices.map(choice => choice?.sourceId), ["a", "a", "b", "b", "b"]);
  assert.equal(choices[0]?.scale, 1, "the chosen source uses its best variant");
  assert.equal(chooseFit(candidates, "b", () => 0)?.sourceId, "b", "a good previous source wins over the pick");
  assert.equal(chooseFit(candidates, "c", () => 0)?.sourceId, "a", "a poor previous source does not");
  assert.equal(chooseFit(candidates)?.sourceId, "a", "the default pick is the best fit");
});

test("uneven justified spacing costs points like a type adjustment, grotesque spacing more than any fill", () => {
  const even = { meanStretch: 0.05, maxStretch: 0.1, rivers: 0, short: 0, hyphens: 0 };
  const uneven = { meanStretch: 0.3, maxStretch: 0.6, rivers: 1, short: 0, hyphens: 0 };
  const grotesque = { meanStretch: 1.5, maxStretch: 2, rivers: 10, short: 0, hyphens: 0 };
  assert.ok(scoreFit(fit({ spacing: even })) < scoreFit(fit({ spacing: uneven })));
  assert.ok(Math.abs(scoreFit(fit({ spacing: even })) - scoreFit(fit()) - ((0.05 / 0.5) ** 3 * 10 + (0.1 / 0.75) ** 3 * 5)) < 1e-9);
  assert.equal(chooseFit([fit({ sourceId: "uneven", spacing: uneven }), fit({ sourceId: "even", spacing: even, block: 97 })])?.sourceId, "even", "evenness beats three percent of fill");
  assert.equal(chooseFit([fit({ sourceId: "uneven", spacing: uneven }), fit({ sourceId: "even", spacing: even, block: 90 })])?.sourceId, "uneven", "but not ten");
  assert.equal(chooseFit([fit({ sourceId: "stretched", spacing: grotesque }), fit({ sourceId: "half", spacing: even, block: 50 })])?.sourceId, "half", "a half-empty box beats one filled with doubled word spaces");
  assert.equal(scoreFit(fit({ spacing: { ...even, short: 1 } })) - scoreFit(fit({ spacing: even })), 8, "a lone word on a line costs eight points");
});

test("single-line and vertical regions optimize inline length", () => {
  assert.ok(scoreFit(fit({ mode: "line", inline: 290, block: 16 })) < scoreFit(fit({ mode: "line", inline: 200, block: 16 })));
});

test("line-height stays within the profile even when perfect fill is impossible", () => {
  const config = { lines: 5, size: 16, baseLeading: 1.25, profile: fitProfiles.body! };
  assert.equal(leadingForBox({ ...config, available: 100 }), 20);
  assert.equal(leadingForBox({ ...config, available: 300 }), 16 * 1.31);
  assert.equal(leadingForBox({ ...config, available: 50 }), 16 * 1.19);
});

test("every feature source preserves all navigation destinations", () => {
  const pool = regionPool(collection, "features");
  assert.ok(pool.sources.length > 1);
  for (const candidate of pool.sources) {
    assert.deepEqual((candidate.parts ?? []).flatMap(part => part.id ? [part.id] : []).sort(), ["poems", "sculptures", "software"]);
  }
});

test("the compiled collection has unique source IDs and nonempty text", () => {
  assert.equal(new Set(collection.sources.map(source => source.id)).size, collection.sources.length);
  assert.ok(collection.sources.every(source => sourceText(source).trim()));
});
