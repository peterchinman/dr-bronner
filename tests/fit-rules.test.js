import test from "node:test";
import assert from "node:assert/strict";
import { chooseFit, fitProfiles, leadingForBox, scoreFit } from "../js/fit-rules.js";
import { contentPools } from "../js/content.js";

const fit = (overrides = {}) => ({
  sourceId: "one", mode: "block", inline: 300, block: 100,
  availableInline: 300, availableBlock: 100,
  scale: 1, trackingDelta: 0, leading: 1.25, baseLeading: 1.25,
  lines: 5, lastLineFill: 0.9, ...overrides,
});

test("overflow loses even when the rest of the passage fits perfectly", () => {
  const safe = fit({ sourceId: "safe", block: 90 });
  assert.equal(chooseFit([fit({ inline: 302 }), fit({ block: 102 }), safe]).sourceId, "safe");
  assert.equal(chooseFit([fit({ block: 120 })]), null);
});

test("prefer fuller passages, then restrained typography and a useful last line", () => {
  const ideal = fit({ sourceId: "ideal" });
  assert.equal(chooseFit([
    fit({ block: 70 }),
    fit({ lastLineFill: 0.1 }),
    fit({ scale: 1.05, trackingDelta: 0.012 }),
    ideal,
  ]).sourceId, "ideal");
});

test("a tiny quality difference does not switch the previously chosen source", () => {
  const previous = fit({ sourceId: "previous", lastLineFill: 0.89 });
  assert.equal(chooseFit([fit(), previous], "previous").sourceId, "previous");
  assert.equal(chooseFit([fit(), fit({ ...previous, block: 75 })], "previous").sourceId, "one");
});

test("single-line and vertical regions optimize inline length", () => {
  assert.ok(scoreFit(fit({ mode: "line", inline: 290, block: 16 })) < scoreFit(fit({ mode: "line", inline: 200, block: 16 })));
});

test("line-height stays within the profile even when perfect fill is impossible", () => {
  const config = { lines: 5, size: 16, baseLeading: 1.25, profile: fitProfiles.body };
  assert.equal(leadingForBox({ ...config, available: 100 }), 20);
  assert.equal(leadingForBox({ ...config, available: 300 }), 16 * 1.31);
  assert.equal(leadingForBox({ ...config, available: 50 }), 16 * 1.19);
});

test("feature alternatives preserve all navigation destinations", () => {
  for (const candidate of contentPools.features) {
    assert.deepEqual(candidate.parts.flatMap(part => part.id ? [part.id] : []).sort(), ["poems", "sculptures", "software"]);
  }
});

test("content pools have unique, stable source IDs and nonempty text", () => {
  for (const pool of Object.values(contentPools)) {
    assert.equal(new Set(pool.map(source => source.id)).size, pool.length);
    assert.ok(pool.every(source => (source.text ?? source.parts.map(part => part.text).join("")).trim()));
  }
});
