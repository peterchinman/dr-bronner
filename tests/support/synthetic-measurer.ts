/* A measurer for node tests: every character is `char` ems wide and a space
   `space` ems, letter-spacing follows every grapheme as in the browser, and
   soft hyphens are zero-width segments. Optimal layouts go through the real
   breaker and the real mapping back to character ranges. */
import { lineNaturalWidth } from "../../src/line-breaks.ts";
import type { PreparedSegments } from "../../src/line-breaks.ts";
import { layoutsFromSegments } from "../../src/text-measure.ts";
import type { LayoutRequest, MeasureRequest, Measurer, TextMetrics } from "../../src/text-measure.ts";

export interface SyntheticMetrics {
  /** Character advance in ems. */
  char?: number;
  /** Space advance in ems. */
  space?: number;
  /** Discretionary hyphen in ems. */
  hyphen?: number;
}

const SHY = "­";

export function syntheticSegments(text: string, size: number, tracking: number, { char = 0.5, space = 0.25, hyphen = 0.3 }: SyntheticMetrics = {}): PreparedSegments {
  const segments = text.split(/( |­)/).filter(Boolean);
  const kinds = segments.map(segment => segment === " " ? "space" : segment === SHY ? "soft-hyphen" : "text");
  const graphemes = segments.map((segment, index) => kinds[index] === "soft-hyphen" ? 0 : segment.length);
  const widths = segments.map((segment, index) => {
    if (kinds[index] === "soft-hyphen") return 0;
    const base = (kinds[index] === "space" ? space : segment.length * char) * size;
    return base + Math.max(0, graphemes[index]! - 1) * tracking;
  });
  return {
    segments, widths, kinds, letterSpacing: tracking,
    spacingGraphemeCounts: tracking === 0 ? [] : graphemes,
    discretionaryHyphenWidth: hyphen * size + (tracking === 0 ? 0 : 2 * tracking),
  };
}

export function syntheticMeasurer(metrics: SyntheticMetrics = {}): Measurer & { searches: number } {
  const segmentsFor = (request: MeasureRequest) => syntheticSegments(request.text, request.size, request.tracking, metrics);
  const unwrapped = (request: MeasureRequest): number => {
    const prepared = segmentsFor(request);
    return lineNaturalWidth(prepared, 0, prepared.segments.length);
  };
  // Word-by-word first fit, as the browser wraps unjustified text.
  const measureText = (request: MeasureRequest): TextMetrics => {
    const prepared = segmentsFor(request);
    const widths: number[] = [];
    let start = 0;
    let end = 0;
    for (let index = 0; index <= prepared.segments.length; index++) {
      if (index < prepared.segments.length && prepared.kinds[index] !== "space") continue;
      if (end > start && lineNaturalWidth(prepared, start, index) > request.width) {
        widths.push(lineNaturalWidth(prepared, start, end));
        start = end + 1;
      }
      end = index;
    }
    if (start < prepared.segments.length) widths.push(lineNaturalWidth(prepared, start, prepared.segments.length));
    return { lines: widths.length, inline: Math.max(0, ...widths), lastLineWidth: widths.at(-1) ?? 0 };
  };
  const measurer = {
    searches: 0,
    measureText,
    measureSingleLine: (request: MeasureRequest) => ({ lines: 1, inline: unwrapped(request), lastLineWidth: unwrapped(request) }),
    unwrappedWidth: unwrapped,
    layoutText(request: LayoutRequest) {
      measurer.searches++;
      return layoutsFromSegments(request, segmentsFor(request), request.text);
    },
    prepared(): never {
      throw new Error("The synthetic measurer has no Pretext handles.");
    },
    beginPass() {},
    reset() {},
    stats: () => ({ hits: 0, misses: 0, layouts: measurer.searches, layoutHits: 0, entries: 0 }),
  };
  return measurer;
}
