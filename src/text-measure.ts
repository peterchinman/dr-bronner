import { clearCache, prepareWithSegments, setLocale, walkLineRanges } from "@chenglou/pretext";
import type { PreparedTextWithSegments } from "@chenglou/pretext";
import { breakParagraphs } from "./line-breaks.ts";
import type { BreakRules, SpacingQuality } from "./line-breaks.ts";

/** The computed type values Pretext needs to reproduce the browser's font. */
export type TypeStyle = Pick<CSSStyleDeclaration, "fontStyle" | "fontWeight" | "fontFamily" | "textTransform">;

export interface MeasureRequest {
  text: string;
  style: TypeStyle;
  size: number;
  tracking: number;
  width: number;
  language: string;
}

export interface LayoutRequest extends MeasureRequest {
  rules: BreakRules;
  /** The most lines a layout may use. */
  maxLines?: number;
  /** Character ranges [start, end) of the text that one line must hold whole. */
  unbreakable?: readonly (readonly [number, number])[];
}

export interface TextMetrics {
  lines: number;
  inline: number;
  lastLineWidth: number;
}

/** One chosen line: a character range of the request text and its spacing. */
export interface TextLine {
  /** The trailing space or soft hyphen the line breaks at is excluded. */
  start: number;
  end: number;
  hyphenated: boolean;
  justified: boolean;
  /** Stretchable word spaces inside the line. */
  spaces: number;
  /** CSS word-spacing in pixels that fills the measure; 0 when natural. */
  wordSpacing: number;
  natural: number;
  /** Painted width: the measure when justified, natural otherwise. */
  width: number;
}

export interface TextLayout {
  metrics: TextMetrics;
  lines: TextLine[];
  spacing: SpacingQuality;
  demerits: number;
}

export interface MeasurementStats {
  hits: number;
  misses: number;
  layouts: number;
  entries: number;
}

interface PreparedEntry {
  prepared: PreparedTextWithSegments;
  /** The measurement pass that last used this handle. */
  pass: number;
}

// Width and leading deliberately stay out of the key: prepared text can be
// reused across grid recipes. Every handle used by the current pass is kept,
// so a large pool never thrashes; handles from earlier passes (old fluid sizes,
// other layouts) are evicted oldest first once more than the limit are held.
const preparedTexts = new Map<string, PreparedEntry>();
const MAX_STALE_TEXTS = 512;
let pass = 0;
let stale = 0;
let locale: string | undefined;
let hits = 0;
let misses = 0;
let layouts = 0;

export function measurementStats(): MeasurementStats {
  return { hits, misses, layouts, entries: preparedTexts.size };
}

export function resetTextMeasurements(): void {
  preparedTexts.clear();
  clearCache();
  hits = misses = layouts = stale = 0;
}

/** Start a composition pass: everything prepared so far becomes evictable. */
export function beginMeasurementPass(): void {
  pass++;
  stale = preparedTexts.size;
}

function evictStale(): void {
  if (stale === 0 || preparedTexts.size < MAX_STALE_TEXTS) return;
  for (const [key, entry] of preparedTexts) {
    if (entry.pass === pass) continue;
    preparedTexts.delete(key);
    stale--;
    return;
  }
}

// Sideways Latin uses horizontal font metrics: a vertical region's height is
// its line length, and its width holds the line boxes. Upright/mixed vertical
// typesetting can use different glyphs and metrics and stays on the DOM path.
export function supportsPretext(style: CSSStyleDeclaration): boolean {
  const horizontalMetrics = style.writingMode === "horizontal-tb"
    || /^sideways-/.test(style.writingMode)
    || (/^vertical-/.test(style.writingMode) && style.textOrientation === "sideways");
  return horizontalMetrics
    && style.direction === "ltr"
    && ["none", "uppercase", "lowercase"].includes(style.textTransform)
    && ["normal", "0px"].includes(style.wordSpacing)
    && ["auto", "normal"].includes(style.fontKerning)
    && style.fontVariant === "normal"
    && style.fontFeatureSettings === "normal"
    && style.fontVariationSettings === "normal"
    && ["normal", "100%"].includes(style.fontStretch)
    && ["normal", "nowrap"].includes(style.whiteSpace)
    && style.wordBreak === "normal"
    && style.lineBreak === "auto"
    && style.hyphens !== "auto";
}

export function transformText(text: string, transform: string, language: string): string {
  if (transform === "uppercase") return text.toLocaleUpperCase(language);
  if (transform === "lowercase") return text.toLocaleLowerCase(language);
  return text;
}

function prepare({ text, style, size, tracking, language }: MeasureRequest): { prepared: PreparedTextWithSegments; transformed: string } {
  if (locale !== language) {
    resetTextMeasurements();
    setLocale(language);
    locale = language;
  }
  const transformed = transformText(text, style.textTransform, language);
  const font = `${style.fontStyle} ${style.fontWeight} ${size}px ${style.fontFamily}`;
  const key = JSON.stringify([transformed, font, tracking, language]);
  const entry = preparedTexts.get(key);
  let prepared: PreparedTextWithSegments;
  if (entry) {
    hits++;
    if (entry.pass !== pass) stale--;
    preparedTexts.delete(key);
    prepared = entry.prepared;
  } else {
    misses++;
    prepared = prepareWithSegments(transformed, font, { letterSpacing: tracking });
    evictStale();
  }
  preparedTexts.set(key, { prepared, pass });
  return { prepared, transformed };
}

/** The prepared handle a request measures with, for cross-checks against Pretext's own layout. */
export function preparedText(request: MeasureRequest): PreparedTextWithSegments {
  return prepare(request).prepared;
}

/** Greedy wrapping as the browser does it: line count and natural widths. */
export function measureText(request: MeasureRequest): TextMetrics {
  const { prepared } = prepare(request);
  layouts++;
  let inline = 0;
  let lastLineWidth = 0;
  const lines = walkLineRanges(prepared, request.width, line => {
    inline = Math.max(inline, line.width);
    lastLineWidth = line.width;
  });
  return { lines, inline, lastLineWidth };
}

/** A complete unwrapped advance, independent of the available line length. */
export function measureSingleLine(request: MeasureRequest): TextMetrics {
  return measureText({ ...request, width: Infinity });
}

/** Character offset of each segment's start, plus the text length; null unless the segments tile the text. */
function segmentOffsets(segments: readonly string[], text: string): number[] | null {
  const offsets = [0];
  let position = 0;
  for (const segment of segments) {
    if (!text.startsWith(segment, position)) return null;
    position += segment.length;
    offsets.push(position);
  }
  return position === text.length ? offsets : null;
}

const segmentContaining = (offsets: readonly number[], character: number): number =>
  Math.max(0, offsets.findLastIndex(offset => offset <= character));
const segmentFrom = (offsets: readonly number[], character: number): number =>
  Math.max(0, offsets.findIndex(offset => offset >= character));

/* Optimal breaks for a justified paragraph, one layout per feasible number
   of lines. Empty leaves the candidate to the greedy prediction: a case
   mapping that changed the text length, a word wider than the measure, or
   segment kinds the breaker does not model. */
export function layoutText(request: LayoutRequest): TextLayout[] {
  const { prepared, transformed } = prepare(request);
  // Lines are returned as ranges of the original text; the transformed copy must map back character for character.
  if (transformed.length !== request.text.length) return [];
  const offsets = segmentOffsets(prepared.segments, transformed);
  if (!offsets) return [];
  const unbreakable = (request.unbreakable ?? []).map(([start, end]) => [segmentContaining(offsets, start), segmentFrom(offsets, end)] as const);
  const variants = breakParagraphs(prepared, { width: request.width, size: request.size, rules: request.rules, maxLines: request.maxLines, unbreakable });
  layouts++;
  return variants.map(breaks => {
    const lines: TextLine[] = breaks.lines.map(line => ({
      start: offsets[line.start] ?? 0,
      end: offsets[line.end] ?? request.text.length,
      hyphenated: line.hyphenated,
      justified: line.justified,
      spaces: line.spaces,
      wordSpacing: line.wordSpacing,
      natural: line.natural,
      width: line.width,
    }));
    return {
      metrics: { lines: lines.length, inline: Math.max(0, ...lines.map(line => line.width)), lastLineWidth: lines.at(-1)?.natural ?? 0 },
      lines,
      spacing: breaks.spacing,
      demerits: breaks.demerits,
    };
  });
}
