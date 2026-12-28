import { clearCache, prepareWithSegments, setLocale, walkLineRanges } from "@chenglou/pretext";
import type { PreparedTextWithSegments } from "@chenglou/pretext";
import { breakParagraphs, lineNaturalWidth } from "./line-breaks.ts";
import type { BreakRules, PreparedSegments, SpacingQuality } from "./line-breaks.ts";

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
  /** Prepared-text cache hits and misses. */
  hits: number;
  misses: number;
  /** Paragraph searches run, and searches answered from the layout cache. */
  layouts: number;
  layoutHits: number;
  entries: number;
}

/** Every measurement the fitter needs. createMeasurer builds the Pretext one; tests may supply a fake. */
export interface Measurer {
  /** Greedy wrapping as the browser does it: line count and natural widths. */
  measureText(request: MeasureRequest): TextMetrics;
  /** A complete unwrapped advance, independent of the available line length. */
  measureSingleLine(request: MeasureRequest): TextMetrics;
  /** The unwrapped advance alone, cached with the prepared text, for ruling candidates out cheaply. */
  unwrappedWidth(request: MeasureRequest): number;
  /** Optimal breaks for a justified paragraph, one layout per feasible line count. Empty when none fits. */
  layoutText(request: LayoutRequest): TextLayout[];
  /** The prepared handle a request measures with, for cross-checks against Pretext's own layout. */
  prepared(request: MeasureRequest): PreparedTextWithSegments & PreparedSegments;
  /** Start a composition pass: everything prepared so far becomes evictable. */
  beginPass(): void;
  /** Forget every measurement, for instance when fonts finish loading. */
  reset(): void;
  stats(): MeasurementStats;
}

/** Optional metadata consumed by the pinned Pretext compatibility patch. */
type Prepared = PreparedTextWithSegments & PreparedSegments & {
  suffixFitAdvances?: (segment: number, start: number) => number[];
};

interface PreparedEntry {
  prepared: Prepared;
  /** The measurement pass that last used this handle. */
  pass: number;
  /** True once soft-hyphen shaping corrections have been attached (deferred until layoutText). */
  shaped?: boolean;
  unwrapped?: number;
  layouts?: Map<string, TextLayout[]>;
}

const MAX_STALE_TEXTS = 2048;
const CANONICAL_SIZE = 100;
const LINEAR_PROBE_TEXT = "Hamburgefonstiv 0123456789";
const graphemeSegmenters = new Map<string, Intl.Segmenter>();

/** Shared Intl.Segmenter per locale for grapheme splitting and counting. */
export function graphemeSegmenter(language: string): Intl.Segmenter {
  let segmenter = graphemeSegmenters.get(language);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(language, { granularity: "grapheme" });
    graphemeSegmenters.set(language, segmenter);
  }
  return segmenter;
}

// Sideways Latin uses horizontal font metrics: a vertical region's height is
// its line length, and its width holds the line boxes. Upright/mixed vertical
// typesetting needs an explicit adapter before it can be used in a recipe.
export function supportsParagraphBreaking(style: CSSStyleDeclaration): boolean {
  const horizontalMetrics = style.writingMode === "horizontal-tb"
    || /^sideways-/.test(style.writingMode)
    || (/^vertical-/.test(style.writingMode) && style.textOrientation === "sideways");
  return horizontalMetrics
    && style.direction === "ltr"
    && ["none", "uppercase", "lowercase"].includes(style.textTransform)
    && ["normal", "nowrap"].includes(style.whiteSpace)
    && style.wordBreak === "normal"
    && style.lineBreak === "auto"
    && style.hyphens !== "auto";
}

/** Unsupported styles are explicit adapter errors, never alternate measurement engines. */
export function unsupportedPretextReason(style: CSSStyleDeclaration): string | null {
  if (!supportsParagraphBreaking(style)) return "Writing direction, orientation, wrapping or text transform is outside the Pretext adapter.";
  const checks: [string, boolean][] = [
    ["word-spacing", ["normal", "0px"].includes(style.wordSpacing)],
    ["font-kerning", ["auto", "normal"].includes(style.fontKerning)],
    ["font-variant", style.fontVariant === "normal"],
    ["font-feature-settings", style.fontFeatureSettings === "normal"],
    ["font-variation-settings", style.fontVariationSettings === "normal"],
    ["font-stretch", ["normal", "100%"].includes(style.fontStretch)],
  ];
  const unsupported = checks.filter(([, supported]) => !supported).map(([property]) => property);
  return unsupported.length ? `The Pretext adapter does not model ${unsupported.join(", ")}.` : null;
}

export function transformText(text: string, transform: string, language: string): string {
  if (transform === "uppercase") return text.toLocaleUpperCase(language);
  if (transform === "lowercase") return text.toLocaleLowerCase(language);
  return text;
}

const isCollapsibleSpace = (ch: string | undefined): boolean =>
  ch === " " || ch === "\t" || ch === "\r" || ch === "\n";

/** Character offset of each segment's start, plus the text length; null unless the segments tile the text.
 *  Matches HTML/Pretext `white-space: normal` collapsing so consecutive spaces or tabs never break mapping. */
function segmentOffsets(segments: readonly string[], text: string): number[] | null {
  let position = 0;
  while (position < text.length && isCollapsibleSpace(text[position])) position++;
  const offsets = [position];
  for (const segment of segments) {
    if (segment === " ") {
      const start = position;
      while (position < text.length && isCollapsibleSpace(text[position])) position++;
      if (position === start) return null;
    } else {
      if (!text.startsWith(segment, position)) return null;
      position += segment.length;
    }
    offsets.push(position);
  }
  while (position < text.length && isCollapsibleSpace(text[position])) position++;
  return position === text.length ? offsets : null;
}

const segmentContaining = (offsets: readonly number[], character: number): number =>
  Math.max(0, offsets.findLastIndex(offset => offset <= character));
const segmentFrom = (offsets: readonly number[], character: number): number =>
  Math.max(0, offsets.findIndex(offset => offset >= character));

const ruleKeys = new WeakMap<BreakRules, string>();

/** Cache key for paragraph layouts; quantizes width to 1/64px layout units to avoid subpixel misses. */
export function layoutKey(request: LayoutRequest): string {
  let rules = ruleKeys.get(request.rules);
  if (!rules) ruleKeys.set(request.rules, rules = JSON.stringify(request.rules));
  const width = Number.isFinite(request.width) ? Math.round(request.width * 64) : String(request.width);
  return JSON.stringify([width, request.maxLines ?? null, request.unbreakable ?? [], rules]);
}

/* One measurer per composition. Pretext's own locale and metric caches are
   module-global, so measurers in one page share those.

   Width and leading deliberately stay out of the prepared-text key: prepared
   text can be reused across grid recipes. Every handle used by the current
   pass is kept, so a large pool never thrashes; handles from earlier passes
   (other layouts, replaced fonts) are evicted oldest first, one per new
   preparation, once more than the limit are held. Fragment measurements for
   shaping corrections are entries too, so a hyphenated pool holds thousands. */
export function createMeasurer(): Measurer {
  const preparedTexts = new Map<string, PreparedEntry>();
  const linearFonts = new Map<string, boolean>();
  const wordWidths = new Map<string, number>();
  let probeContext: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null | undefined;
  let pass = 0;
  let stale = 0;
  let locale: string | undefined;
  let hits = 0;
  let misses = 0;
  let layouts = 0;
  let layoutHits = 0;

  function reset(): void {
    preparedTexts.clear();
    linearFonts.clear();
    wordWidths.clear();
    clearCache();
    hits = misses = layouts = layoutHits = stale = 0;
  }

  function getMeasureContext(): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null {
    if (probeContext !== undefined) return probeContext;
    try {
      probeContext = typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(1, 1).getContext("2d")
        : typeof document !== "undefined"
          ? document.createElement("canvas").getContext("2d")
          : null;
    } catch {
      probeContext = null;
    }
    return probeContext;
  }

  /* Probe once per font face whether glyph advances scale linearly with font
     size (true for static web fonts like Oswald on modern engines, false for
     size-ignoring test fakes or optical-size variable fonts). Linear fonts are
     prepared once at CANONICAL_SIZE (100px) so resizing never thrashes the cache. */
  function isLinearFont(style: TypeStyle, size: number): boolean {
    if (size <= 0 || !Number.isFinite(size)) return false;
    const faceKey = `${style.fontStyle}|${style.fontWeight}|${style.fontFamily}`;
    const cached = linearFonts.get(faceKey);
    if (cached !== undefined) return cached;
    const ctx = getMeasureContext();
    if (!ctx) {
      linearFonts.set(faceKey, false);
      return false;
    }
    const fontFor = (px: number): string => `${style.fontStyle} ${style.fontWeight} ${px}px ${style.fontFamily}`;
    if ("letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "0px";
    ctx.font = fontFor(CANONICAL_SIZE);
    const wRef = ctx.measureText(LINEAR_PROBE_TEXT).width;
    const testSize = 16;
    ctx.font = fontFor(testSize);
    const wTest = ctx.measureText(LINEAR_PROBE_TEXT).width;
    const linear = wRef > 0 && Math.abs(wTest - wRef * (testSize / CANONICAL_SIZE)) <= 0.05;
    linearFonts.set(faceKey, linear);
    return linear;
  }

  /* Fast direct Canvas word width for soft-hyphen shaping corrections. Matches
     Pretext's single-word width exactly without allocating full PreparedText
     handles or bloating the main preparedTexts cache. */
  function measureWordWidth(word: string, request: MeasureRequest): number {
    const font = `${request.style.fontStyle} ${request.style.fontWeight} ${request.size}px ${request.style.fontFamily}`;
    const key = `${word}\u0000${font}\u0000${request.tracking}`;
    const cached = wordWidths.get(key);
    if (cached !== undefined) return cached;
    const ctx = getMeasureContext();
    let width: number;
    if (ctx) {
      ctx.font = font;
      const tracked = ctx as (OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D) & { letterSpacing?: string };
      if ("letterSpacing" in tracked) {
        tracked.letterSpacing = `${request.tracking}px`;
        width = ctx.measureText(word).width;
      } else {
        let graphemes = 0;
        for (const _ of graphemeSegmenter(request.language).segment(word)) graphemes++;
        width = ctx.measureText(word).width + request.tracking * graphemes;
      }
    } else {
      const plain: TypeStyle = {
        fontStyle: request.style.fontStyle,
        fontWeight: request.style.fontWeight,
        fontFamily: request.style.fontFamily,
        textTransform: "none",
      };
      const measured = prepare({ ...request, text: word, style: plain }).entry.prepared;
      width = 0;
      walkLineRanges(measured, Infinity, line => { width = line.width; });
    }
    if (wordWidths.size > 8192) wordWidths.clear();
    wordWidths.set(key, width);
    return width;
  }

  function canonicalize<T extends MeasureRequest>(request: T): { request: T; ratio: number } {
    if (!isLinearFont(request.style, request.size)) return { request, ratio: 1 };
    const ratio = request.size / CANONICAL_SIZE;
    const invRatio = CANONICAL_SIZE / request.size;
    // Quantize canonical tracking to 1e-4px at 100px (= 1e-6em) so float drift
    // from (size * em) / size always hits the exact same cache key.
    const refTracking = Math.round(request.tracking * invRatio * 1e4) / 1e4;
    const refWidth = Number.isFinite(request.width) ? request.width * invRatio : request.width;
    return {
      request: { ...request, size: CANONICAL_SIZE, tracking: refTracking, width: refWidth },
      ratio,
    };
  }

  function scaleLayouts(items: readonly TextLayout[], ratio: number): TextLayout[] {
    if (ratio === 1) return [...items];
    return items.map(layout => ({
      metrics: {
        lines: layout.metrics.lines,
        inline: layout.metrics.inline * ratio,
        lastLineWidth: layout.metrics.lastLineWidth * ratio,
      },
      lines: layout.lines.map(line => ({
        ...line,
        wordSpacing: line.wordSpacing * ratio,
        natural: line.natural * ratio,
        width: line.width * ratio,
      })),
      spacing: layout.spacing,
      demerits: layout.demerits,
    }));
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

  function prepare(request: MeasureRequest): { entry: PreparedEntry; transformed: string } {
    const { text, style, size, tracking, language } = request;
    if (locale !== language) {
      reset();
      setLocale(language);
      locale = language;
    }
    const transformed = transformText(text, style.textTransform, language);
    const font = `${style.fontStyle} ${style.fontWeight} ${size}px ${style.fontFamily}`;
    const key = JSON.stringify([transformed, font, tracking, language]);
    let entry = preparedTexts.get(key);
    if (entry) {
      hits++;
      if (entry.pass !== pass) stale--;
      preparedTexts.delete(key);
      entry.pass = pass;
    } else {
      misses++;
      const prepared: Prepared = prepareWithSegments(transformed, font, { letterSpacing: tracking });
      const segments = prepared.segments;
      const suffixes = new Map<string, number[]>();
      const plain: TypeStyle = { fontStyle: style.fontStyle, fontWeight: style.fontWeight, fontFamily: style.fontFamily, textTransform: "none" };
      prepared.suffixFitAdvances = (segment, start) => {
        const suffixKey = `${segment}:${start}`;
        const cached = suffixes.get(suffixKey);
        if (cached) return cached;
        // A word continued on another line is shaped without the preceding
        // letters. Reusing whole-word prefix advances carries their kerning.
        const graphemes = [...graphemeSegmenter(language).segment(segments[segment]!)].map(item => item.segment);
        const suffix = prepare({ ...request, style: plain, text: graphemes.slice(start).join("") }).entry.prepared;
        const advances = [...new Array<number>(start).fill(0), ...(suffix.breakableFitAdvances[0] ?? [suffix.widths[0]!])];
        suffixes.set(suffixKey, advances);
        return advances;
      };
      evictStale();
      entry = { prepared, pass };
    }
    preparedTexts.set(key, entry);
    return { entry, transformed };
  }

  function ensureShaped(entry: PreparedEntry, request: MeasureRequest): void {
    if (entry.shaped) return;
    entry.shaped = true;
    if (entry.prepared.kinds.includes("soft-hyphen")) {
      entry.prepared = withShapingCorrections(entry.prepared, request);
    }
  }

  /* Pretext splits words at soft hyphens and measures the pieces separately.
     The page removes unused soft hyphens, allowing kerning across those joins.
     Measure complete words and boundary fragments with Pretext, cache the
     differences, and add them to the breaker's segment arithmetic. Prefix sums
     keep complete-word corrections constant time during paragraph search. */
  function withShapingCorrections(prepared: PreparedTextWithSegments, request: MeasureRequest): PreparedTextWithSegments & PreparedSegments {
    const { segments, kinds } = prepared;
    const corrections = new Float64Array(segments.length + 1);
    const words: ({ start: number; end: number; correction: number } | undefined)[] = [];
    const fragments = new Map<string, number>();
    const exactCorrection = (start: number, end: number, hyphenated = false): number => {
      const key = `${start}:${end}:${hyphenated}`;
      const cached = fragments.get(key);
      if (cached !== undefined) return cached;
      const text = segments.slice(start, end).join("").replaceAll("­", "") + (hyphenated ? "-" : "");
      const width = measureWordWidth(text, request);
      const correction = width - lineNaturalWidth(prepared, start, end, hyphenated);
      fragments.set(key, correction);
      return correction;
    };
    for (let start = 0; start < segments.length;) {
      if (!["text", "soft-hyphen"].includes(kinds[start] ?? "")) { start++; continue; }
      let end = start;
      while (end < segments.length && ["text", "soft-hyphen"].includes(kinds[end] ?? "")) end++;
      if (kinds.slice(start, end).includes("soft-hyphen")) {
        const word = { start, end, correction: exactCorrection(start, end) };
        corrections[end] += word.correction;
        for (let index = start; index < end; index++) words[index] = word;
      }
      start = end;
    }
    for (let index = 1; index < corrections.length; index++) corrections[index] += corrections[index - 1]!;
    return { ...prepared, widthCorrection(start, end, hyphenated) {
      let correction = corrections[end]! - corrections[start]!;
      const first = words[start];
      const last = words[end - 1];
      if (first && start > first.start) {
        if (end <= first.end) return exactCorrection(start, end, hyphenated);
        correction += exactCorrection(start, first.end) - first.correction;
      }
      if (last && (end < last.end || hyphenated)) correction += exactCorrection(Math.max(start, last.start), end, hyphenated);
      return correction;
    } };
  }

  function measureText(request: MeasureRequest): TextMetrics {
    const { request: scaled, ratio } = canonicalize(request);
    const { entry } = prepare(scaled);
    let inline = 0;
    let lastLineWidth = 0;
    const lines = walkLineRanges(entry.prepared, scaled.width, line => {
      inline = Math.max(inline, line.width);
      lastLineWidth = line.width;
    });
    return { lines, inline: inline * ratio, lastLineWidth: lastLineWidth * ratio };
  }

  function unwrappedWidth(request: MeasureRequest): number {
    const { request: scaled, ratio } = canonicalize(request);
    const { entry } = prepare(scaled);
    if (entry.unwrapped === undefined) {
      let width = 0;
      walkLineRanges(entry.prepared, Infinity, line => { width = Math.max(width, line.width); });
      entry.unwrapped = width;
    }
    return entry.unwrapped * ratio;
  }

  function layoutText(request: LayoutRequest): TextLayout[] {
    const { request: scaled, ratio } = canonicalize(request);
    const { entry, transformed } = prepare(scaled);
    const key = layoutKey(scaled);
    const cached = entry.layouts?.get(key);
    if (cached) {
      layoutHits++;
      return scaleLayouts(cached, ratio);
    }
    ensureShaped(entry, scaled);
    const result = layoutsFromSegments(scaled, entry.prepared, transformed);
    layouts++;
    (entry.layouts ??= new Map()).set(key, result);
    return scaleLayouts(result, ratio);
  }

  return {
    measureText,
    measureSingleLine: request => measureText({ ...request, width: Infinity }),
    unwrappedWidth,
    layoutText,
    prepared: request => prepare(request).entry.prepared,
    beginPass() {
      pass++;
      stale = preparedTexts.size;
    },
    reset,
    stats: () => ({ hits, misses, layouts, layoutHits, entries: preparedTexts.size }),
  };
}

/* Optimal breaks for a justified paragraph, one layout per feasible line
   count, as character ranges of the request text. An empty result rejects
   this candidate; it never permits browser wrapping. Text the adapter cannot
   map back to the source is an explicit error, like unsupported typography,
   rather than a candidate that quietly never fits. Pure: tests run it over
   synthetic segments. */
export function layoutsFromSegments(request: LayoutRequest, prepared: PreparedSegments, transformed: string): TextLayout[] {
  const excerpt = JSON.stringify(request.text.slice(0, 40));
  if (transformed.length !== request.text.length) {
    throw new Error(`The Pretext adapter maps lines back to the source character for character, but ${request.style.textTransform} changes the length of ${excerpt}.`);
  }
  const offsets = segmentOffsets(prepared.segments, transformed);
  if (!offsets) throw new Error(`The Pretext adapter's segments do not tile the text ${excerpt}.`);
  const unbreakable = (request.unbreakable ?? []).map(([start, end]) => [segmentContaining(offsets, start), segmentFrom(offsets, end)] as const);
  const variants = breakParagraphs(prepared, { width: request.width, size: request.size, rules: request.rules, maxLines: request.maxLines, unbreakable });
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
