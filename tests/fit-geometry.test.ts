import test from "node:test";
import assert from "node:assert/strict";
import { containsInline, contentSize, inlineBounds, outerBlockSize, parseLineBounds } from "../src/fit-geometry.ts";

test("393px layout: subtract two rails, then the text padding, exactly once", () => {
  const panelWidth = 393 - 30 - 30;
  const space = contentSize({ width: `${panelWidth}px`, height: "146px", paddingLeft: "10px", paddingRight: "10px", paddingTop: "10px", boxSizing: "border-box", writingMode: "horizontal-tb" });
  assert.equal(space.inline, 313);
  assert.equal(space.block, 136);
});

test("fractional widths and borders are preserved instead of rounding up", () => {
  const space = contentSize({ width: "333.375px", height: "146.375px", paddingLeft: "10.25px", paddingRight: "10.25px", paddingTop: "10px", borderLeftWidth: "0.5px", borderRightWidth: "0.5px", boxSizing: "border-box" });
  assert.equal(space.width, 311.875);
  assert.equal(space.height, 136.375);
});

test("content-box dimensions already exclude padding and borders", () => {
  const space = contentSize({ width: "313.375px", height: "136px", paddingLeft: "10px", borderLeftWidth: "1px", boxSizing: "content-box" });
  assert.equal(space.width, 313.375);
});

test("vertical quotes fit along height, with width as the cross dimension", () => {
  const space = contentSize({ width: "30px", height: "460.375px", paddingTop: "6px", paddingBottom: "6px", boxSizing: "border-box", writingMode: "vertical-rl" });
  assert.equal(space.inline, 448.375);
  assert.equal(space.block, 30);
});

test("text extending beyond a fitting box is rejected even if the box itself fits", () => {
  const container = { start: 40, end: 353 };
  assert.equal(containsInline(container, { start: 40, end: 353 }), true);
  assert.equal(containsInline(container, { start: 40, end: 353.5 }), false);
  assert.equal(containsInline(container, { start: 39.5, end: 353 }), false);
  assert.deepEqual(inlineBounds({ top: 80, bottom: 540, left: 363, right: 393 }, true), { start: 80, end: 540 });
});

test("--fit-lines reads as a range, a single number is exact, anything else is no bound", () => {
  assert.deepEqual(parseLineBounds(" 3 5 "), { min: 3, max: 5 });
  assert.deepEqual(parseLineBounds("5 3"), { min: 3, max: 5 });
  assert.deepEqual(parseLineBounds("6"), { min: 6, max: 6 });
  for (const value of ["", "  ", "auto", "3 5 7", "0 2", "2.5", "initial", null, undefined]) {
    assert.equal(parseLineBounds(value), null, JSON.stringify(value));
  }
});

test("a line-bounded region is sized so that its content holds its lines, whatever the box-sizing", () => {
  assert.equal(outerBlockSize({ width: "0", height: "0", boxSizing: "content-box", paddingTop: "10px" }, 60), 60);
  assert.equal(outerBlockSize({ width: "0", height: "0", boxSizing: "border-box", paddingTop: "10px", paddingBottom: "7px", borderBottomWidth: "1px" }, 60), 78);
  // A vertical note's block axis is horizontal: its side padding counts.
  assert.equal(outerBlockSize({ width: "0", height: "0", boxSizing: "border-box", writingMode: "vertical-rl", paddingLeft: "4px", paddingRight: "4px", paddingTop: "8px" }, 100.8), 108.8);
});
