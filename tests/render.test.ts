import test from "node:test";
import assert from "node:assert/strict";
import { renderedWordSpacing } from "../src/render.ts";
import { PREDICTION_MARGIN } from "../src/fit-rules.ts";

test("a justified line is set short of its measure by the prediction margin, never past it", () => {
  // Natural 199.8px in a 200px measure with four spaces: shrink until 0.5px short.
  const spacing = renderedWordSpacing({ justified: true, spaces: 4, natural: 199.8, width: 200 });
  assert.ok(spacing < 0);
  assert.ok(199.8 + 4 * spacing <= 200 - PREDICTION_MARGIN + 1e-9, "the line ends at least the margin short");
  assert.ok(199.8 + 4 * spacing > 200 - PREDICTION_MARGIN - 4 / 64, "and no shorter than rounding requires");
  assert.equal(spacing * 64, Math.round(spacing * 64), "word-spacing is in whole 1/64px units");
  // A shrunk line from the breaker shrinks a little further.
  assert.ok(renderedWordSpacing({ justified: true, spaces: 5, natural: 204, width: 200 }) <= -0.9);
});

test("lines already short of the margin, lone words and natural lines get no word-spacing", () => {
  assert.equal(renderedWordSpacing({ justified: true, spaces: 4, natural: 180, width: 200 }), 0, "the browser widens these itself");
  assert.equal(renderedWordSpacing({ justified: true, spaces: 0, natural: 199.9, width: 200 }), 0);
  assert.equal(renderedWordSpacing({ justified: false, spaces: 3, natural: 150, width: 150 }), 0);
});
