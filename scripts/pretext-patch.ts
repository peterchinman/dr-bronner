import { readFile } from "node:fs/promises";
import type { Plugin } from "esbuild";

/* Compatibility fixes for the pinned Pretext 0.0.9. Applied identically to
   dev and production bundles; node_modules stays untouched. Exact anchors
   fail the build when an upgrade requires reviewing these fixes.

   CSS tracking disables optional ligatures. Pretext currently measures with
   zero Canvas tracking and adds tracking arithmetically afterwards. When the
   browser supports Canvas letterSpacing, shape with the requested tracking
   first, then subtract its advances so Pretext still adds them exactly once.
   When Canvas letterSpacing is unavailable, fall back cleanly to raw Canvas
   measurement and let Pretext's built-in grapheme-count arithmetic add
   tracking without crashing. Long-word breaks use complete prefixes to retain
   kerning instead of summing isolated graphemes; continuations use fresh
   suffix advances supplied by the adapter. A discretionary hyphen must fit
   before it can replace the preceding legal space break. */
export function patchPretextSource(path: string, source: string): string {
  let contents = source;
  const replace = (before: string, after: string, count = 1): void => {
    if (contents.split(before).length !== count + 1) throw new Error(`Review the Pretext compatibility patch for ${path}: missing or repeated anchor ${before}`);
    contents = contents.replaceAll(before, after);
  };
  if (path.endsWith("layout.js")) {
    replace("getFontMeasurementState(font, textMayContainEmoji(analysis.normalized))", "getFontMeasurementState(font, textMayContainEmoji(analysis.normalized), letterSpacing)");
    replace("let fitMode = 'sum-graphemes';", "let fitMode = 'segment-prefixes';");
  } else if (path.endsWith("measurement.js")) {
    replace("getFontMeasurementState(font, needsEmojiCorrection)", "getFontMeasurementState(font, needsEmojiCorrection, letterSpacing = 0)");
    replace("const cache = getSegmentMetricCache(font);", `const hasCanvasTracking = "letterSpacing" in ctx;
    if (hasCanvasTracking) ctx.letterSpacing = letterSpacing + "px";
    const cache = getSegmentMetricCache(JSON.stringify([font, hasCanvasTracking ? letterSpacing : 0]));`);
    replace("width: ctx.measureText(seg).width,", `width: (() => {
        const appliedSpacing = "letterSpacing" in ctx ? parseFloat(ctx.letterSpacing) || 0 : 0;
        const measured = ctx.measureText(seg).width;
        return appliedSpacing === 0 ? measured : measured - appliedSpacing * [...getSharedGraphemeSegmenter().segment(seg)].length;
      })(),`);
  } else {
    replace("const fitAdvances = breakableFitAdvances[segmentIndex];", "const fitAdvances = startGraphemeIndex > 0 && prepared.suffixFitAdvances ? prepared.suffixFitAdvances(segmentIndex, startGraphemeIndex) : breakableFitAdvances[segmentIndex];", 2);
    // An overfull discretionary hyphen must not replace the last legal
    // space break. Roll back to that break, including its text cursor.
    replace("if (i + 1 < chunk.endSegmentIndex) {", "if (i + 1 < chunk.endSegmentIndex && lineW + discretionaryHyphenWidth <= fitLimit) {");
    replace(`if (lineEndSegmentIndex > pendingBreakSegmentIndex ||
                            (lineEndSegmentIndex === pendingBreakSegmentIndex && lineEndGraphemeIndex > 0)) {
                            lineWidth = finishLine();
                            break lineLoop;
                        }
                        lineWidth = finishLine(pendingBreakSegmentIndex, 0, pendingBreakPaintWidth);`, `if ((lineEndSegmentIndex > pendingBreakSegmentIndex ||
                            (lineEndSegmentIndex === pendingBreakSegmentIndex && lineEndGraphemeIndex > 0)) && kinds[lineEndSegmentIndex - 1] !== 'soft-hyphen') {
                            lineWidth = finishLine();
                            break lineLoop;
                        }
                        lineWidth = finishLine(pendingBreakSegmentIndex, 0, pendingBreakPaintWidth);`);
  }
  return contents;
}

export const pretextPatch: Plugin = {
  name: "pretext-0.0.9-typography",
  setup(build) {
    build.onLoad({ filter: /[/\\]@chenglou[/\\]pretext[/\\]dist[/\\](layout|measurement|line-break)\.js$/ }, async ({ path }) => {
      const contents = patchPretextSource(path, await readFile(path, "utf8"));
      return { contents, loader: "js" };
    });
  },
};
