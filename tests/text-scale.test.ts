import test from "node:test";
import assert from "node:assert/strict";
import { readTextScaleRecipe, textScaleForViewport } from "../src/text-scale.ts";

const recipe = { referenceWidth: 500, referenceHeight: 800, min: 0.9, max: 1.1 };

test("a proportional viewport resize changes one shared text scale proportionally", () => {
  assert.equal(textScaleForViewport({ width: 500, height: 800 }, recipe), 1);
  assert.equal(textScaleForViewport({ width: 475, height: 760 }, recipe), 0.95);
  assert.equal(textScaleForViewport({ width: 525, height: 840 }, recipe), 1.05);
});

test("viewport text scaling stops at the authored bounds", () => {
  assert.equal(textScaleForViewport({ width: 250, height: 400 }, recipe), 0.9);
  assert.equal(textScaleForViewport({ width: 1000, height: 1600 }, recipe), 1.1);
  assert.equal(textScaleForViewport({ width: 400, height: 640 }, { ...recipe, min: 0.8 }), 0.8);
});

test("the shorter viewport ratio governs when the aspect ratio changes", () => {
  assert.equal(textScaleForViewport({ width: 1000, height: 800 }, recipe), 1);
  assert.equal(textScaleForViewport({ width: 500, height: 1600 }, recipe), 1);
  assert.equal(textScaleForViewport({ width: 500, height: 760 }, recipe), 0.95);
});

test("CSS recipes provide reference dimensions and bounds, and invalid values fail explicitly", () => {
  const properties = { "--text-reference-width": "500", "--text-reference-height": "800", "--text-scale-min": "0.9", "--text-scale-max": "1.1" };
  const style = { getPropertyValue: (property: string) => properties[property as keyof typeof properties] ?? "" } as CSSStyleDeclaration;
  assert.deepEqual(readTextScaleRecipe(style), recipe);
  for (const invalid of [{ ...recipe, min: 0 }, { ...recipe, max: 0.8 }, { ...recipe, referenceWidth: NaN }]) {
    assert.throws(() => textScaleForViewport({ width: 500, height: 800 }, invalid), /Text scaling requires/);
  }
});
