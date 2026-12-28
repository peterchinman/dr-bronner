/* Optimal paragraph breaking over Pretext's prepared segments.

   A greedy breaker fills each line as far as it can and leaves the rest to
   the next, so the spacing of a justified line is an accident of where the
   previous line stopped. This module chooses all of a paragraph's breaks
   together and shares the stretch and shrink of word spaces evenly, in the
   manner of Knuth and Plass's total-fit algorithm. Paragraphs are fully
   justified: the last line is set like every other. The breaker works on
   segment widths only, never the DOM, so the fitter can run it for every
   candidate source, size and tracking, and it returns the best breaks for
   each possible number of lines so the fitter can also choose how full the
   block is.

   Widths reproduce Pretext's line arithmetic, and so the browser's:
   letter-spacing follows every rendered grapheme including a line's last,
   a trailing space hangs outside the line, and a discretionary hyphen is
   drawn as "-". The cross-check against Pretext's own greedy lines lives in
   the browser test. */

/** The parts of a Pretext PreparedTextWithSegments the breaker reads. */
export interface PreparedSegments {
  readonly segments: readonly string[];
  readonly widths: readonly number[];
  readonly kinds: readonly string[];
  readonly letterSpacing: number;
  readonly spacingGraphemeCounts: readonly number[];
  readonly discretionaryHyphenWidth: number;
  /** Font shaping lost when Pretext measures soft-hyphen fragments independently. */
  readonly widthCorrection?: (start: number, end: number, hyphenated: boolean) => number;
}

/* Editorial limits for justified spacing. fit-rules holds the site's values.
   Shrinking is bounded relative to the font's own space, stretching in ems:
   a condensed face with a narrow space may still open its gaps to a readable
   width. River penalties and hard gap limits are separate controls. */
export interface BreakRules {
  /** A word space may shrink to this fraction of its natural width. */
  minSpace: number;
  /** Spaces narrower than this fraction of natural are tight and penalized. */
  tightSpace: number;
  /** A gap wider than this many ems reads as a river. */
  riverGap: number;
  /** Largest permitted word gap in ems; unlike riverGap, this is a hard limit. */
  maxGap: number;
  /** A line without stretchable spaces must still occupy this fraction of the measure. */
  minLineFill: number;
  /** Demerits for ending a line with a hyphen, doubled after another hyphenated line; a 0.1em stretch costs 100. */
  hyphenPenalty: number;
  /** Demerits every line costs, so a paragraph does not gain lines for free. */
  linePenalty: number;
  /** Whether the final line is stretched like the others or left at its natural spacing. */
  lastLine: "justify" | "natural";
}

export interface BreakOptions {
  /** The measure: the inline size every justified line fills. */
  width: number;
  /** The font size in pixels, the unit of stretch limits. */
  size: number;
  rules: BreakRules;
  /** The most lines a layout may use; bounds the search. */
  maxLines?: number;
  /** Segment ranges [start, end) that no break may split. */
  unbreakable?: readonly (readonly [number, number])[];
}

export interface BrokenLine {
  /** Segment range of the line's content; a trailing space or soft hyphen is excluded. */
  start: number;
  end: number;
  /** Width with natural word spaces, including a trailing hyphen. */
  natural: number;
  /** Stretchable word spaces inside the line. */
  spaces: number;
  /** The line ends at a soft hyphen and is drawn with "-". */
  hyphenated: boolean;
  justified: boolean;
  /** Extra width per space (CSS word-spacing) that makes the line fill the measure; 0 when natural. */
  wordSpacing: number;
  /** Painted width: the measure when justified, natural otherwise. */
  width: number;
  /** Used gap over natural gap; 1 when natural. */
  ratio: number;
  /** Extra width per gap in ems, negative when shrunk; 0 when natural. */
  stretch: number;
}

/** How evenly a paragraph's justified lines are spaced, for scoring and reports. */
export interface SpacingQuality {
  /** Mean |stretch| in ems over justified lines. */
  meanStretch: number;
  maxStretch: number;
  /** Largest justified word gap in ems, including its natural width. */
  maxGap: number;
  /** Justified lines whose gaps exceed the river width. */
  rivers: number;
  /** Lines that end short of the measure: a lone word, or a natural last line. */
  short: number;
  hyphens: number;
  /** Justified lines whose word spaces shrink below tightSpace. */
  tight?: number;
}

export interface ParagraphBreaks {
  lines: BrokenLine[];
  demerits: number;
  spacing: SpacingQuality;
}

type BreakKind = "start" | "space" | "hyphen" | "zero-width" | "end";

interface BreakPoint {
  /** The segment index a line may start at. */
  position: number;
  kind: BreakKind;
  /** The first segment with content at or after position. */
  contentStart: number;
}

interface LineStats {
  start: number;
  end: number;
  natural: number;
  spaces: number;
  hyphenated: boolean;
}

interface Spacing {
  justified: boolean;
  wordSpacing: number;
  ratio: number;
  stretch: number;
  width: number;
}

interface Paragraph {
  points: BreakPoint[];
  gap: number;
  lineStats(from: BreakPoint, to: BreakPoint): LineStats | null;
  spacingFor(stats: LineStats, last: boolean): Spacing | null;
  demeritsFor(stats: LineStats, spacing: Spacing, last: boolean, afterHyphen: boolean): number;
}

const SUPPORTED_KINDS = new Set(["text", "space", "soft-hyphen", "zero-width-break"]);
const SKIPPED_AT_LINE_START = new Set(["space", "soft-hyphen", "zero-width-break"]);
const WIDTH_EPSILON = 0.01;
/** Browsers lay text out in 1/64px units; never let rounding push a line past the measure. */
const LAYOUT_UNIT = 1 / 64;

/** The letter-spacing drawn before segment i when it follows other content on its line. */
function leadingSpacing(prepared: PreparedSegments, index: number): number {
  return prepared.letterSpacing !== 0 && (prepared.spacingGraphemeCounts[index] ?? 0) > 0 ? prepared.letterSpacing : 0;
}

/** The letter-spacing drawn after a line's last rendered grapheme. */
function terminalSpacing(prepared: PreparedSegments, start: number, end: number): number {
  if (prepared.letterSpacing === 0) return 0;
  for (let index = end - 1; index >= start; index--) {
    if (SKIPPED_AT_LINE_START.has(prepared.kinds[index] ?? "")) continue;
    return (prepared.spacingGraphemeCounts[index] ?? 0) > 0 ? prepared.letterSpacing : 0;
  }
  return 0;
}

/** The painted width of the segments [start, end) as one line, as Pretext and the browser draw it. */
export function lineNaturalWidth(prepared: PreparedSegments, start: number, end: number, hyphenated = false): number {
  let width = 0;
  for (let index = start; index < end; index++) {
    width += (index > start ? leadingSpacing(prepared, index) : 0) + (prepared.widths[index] ?? 0);
  }
  return width + (hyphenated ? prepared.discretionaryHyphenWidth : terminalSpacing(prepared, start, end))
    + (prepared.widthCorrection?.(start, end, hyphenated) ?? 0);
}

/** The visible gap between two words: the space glyph plus the letter-spacing on both sides. */
export function wordGap(prepared: PreparedSegments): number {
  const space = prepared.kinds.indexOf("space");
  const width = space < 0 ? 0 : (prepared.widths[space] ?? 0);
  return Math.max(0.5, width + 2 * prepared.letterSpacing);
}

function roundDown(value: number): number {
  return Math.floor(value / LAYOUT_UNIT) * LAYOUT_UNIT;
}

/** Everything both breakers need: break points, line widths, spacing and demerits. */
function createParagraph(prepared: PreparedSegments, options: BreakOptions): Paragraph | null {
  const { widths, kinds } = prepared;
  const count = widths.length;
  const { width: measure, size, rules } = options;
  if (!count || measure <= 0 || size <= 0) return null;
  if (!kinds.every(kind => SUPPORTED_KINDS.has(kind))) return null;
  const gap = wordGap(prepared);

  // Prefix sums give any line's natural width in constant time.
  const advance = new Float64Array(count + 1);
  const spacesBefore = new Int32Array(count + 1);
  for (let index = 0; index < count; index++) {
    advance[index + 1] = (advance[index] ?? 0) + leadingSpacing(prepared, index) + (widths[index] ?? 0);
    spacesBefore[index + 1] = (spacesBefore[index] ?? 0) + (kinds[index] === "space" ? 1 : 0);
  }

  const contentFrom = (position: number): number => {
    let index = position;
    while (index < count && SKIPPED_AT_LINE_START.has(kinds[index] ?? "")) index++;
    return index;
  };
  const splits = (position: number): boolean =>
    (options.unbreakable ?? []).some(([start, end]) => start < position && position < end);
  const points: BreakPoint[] = [{ position: 0, kind: "start", contentStart: contentFrom(0) }];
  for (let index = 0; index < count; index++) {
    const kind = kinds[index];
    const position = index + 1;
    const breakKind: BreakKind | null = kind === "space" ? "space" : kind === "soft-hyphen" ? "hyphen" : kind === "zero-width-break" ? "zero-width" : null;
    if (!breakKind || position >= count || splits(position)) continue;
    const contentStart = contentFrom(position);
    if (contentStart >= count || points.at(-1)?.position === position) continue;
    points.push({ position, kind: breakKind, contentStart });
  }
  points.push({ position: count, kind: "end", contentStart: count });

  const lineStats = (from: BreakPoint, to: BreakPoint): LineStats | null => {
    const start = from.contentStart;
    let end = to.kind === "end" ? count : to.position - 1;
    while (end > start && kinds[end - 1] === "space") end--;
    if (start >= end) return null;
    const hyphenated = to.kind === "hyphen";
    const natural = (advance[end] ?? 0) - (advance[start] ?? 0) - leadingSpacing(prepared, start)
      + (hyphenated ? prepared.discretionaryHyphenWidth : terminalSpacing(prepared, start, end))
      + (prepared.widthCorrection?.(start, end, hyphenated) ?? 0);
    return { start, end, natural, spaces: (spacesBefore[end] ?? 0) - (spacesBefore[start] ?? 0), hyphenated };
  };

  const natural = (stats: LineStats): Spacing => ({ justified: false, wordSpacing: 0, ratio: 1, stretch: 0, width: stats.natural });
  const stretched = (stats: LineStats): Spacing => {
    const wordSpacing = roundDown((measure - stats.natural) / stats.spaces);
    return { justified: true, wordSpacing, ratio: (gap + wordSpacing) / gap, stretch: wordSpacing / size, width: stats.natural + stats.spaces * wordSpacing };
  };
  const spacingFor = (stats: LineStats, last: boolean): Spacing | null => {
    const slack = measure - stats.natural;
    if (!stats.spaces) return slack >= -WIDTH_EPSILON && stats.natural >= measure * rules.minLineFill ? natural(stats) : null;
    if (slack >= 0 && last && rules.lastLine === "natural") return natural(stats);
    const spacing = stretched(stats);
    return spacing.ratio >= rules.minSpace - 1e-9
      && (gap + spacing.wordSpacing) / size <= rules.maxGap + 1e-9 ? spacing : null;
  };
  const demeritsFor = (stats: LineStats, spacing: Spacing, last: boolean, afterHyphen: boolean): number => {
    let demerits = rules.linePenalty;
    if (!spacing.justified) {
      // A lone word ends short of the measure: as bad as stretching one gap by
      // all of its slack, so it is a last resort. A natural last line is free.
      const slackEm = (measure - stats.natural) / size;
      demerits += last && rules.lastLine === "natural" ? 0 : (slackEm / 0.1) ** 3 * 100;
    } else {
      // Cubic in the stretch, as TeX's badness is: 0.1em costs 100, 0.2em 800.
      demerits += (Math.abs(spacing.stretch) / 0.1) ** 3 * 100;
      const gapEm = (gap + spacing.wordSpacing) / size;
      if (gapEm > rules.riverGap) demerits += 5000 + ((gapEm - rules.riverGap) / 0.1) ** 2 * 1000;
      if (spacing.ratio < rules.tightSpace) {
        const shortfall = (rules.tightSpace - spacing.ratio) / Math.max(1e-6, rules.tightSpace - rules.minSpace);
        demerits += 3000 + shortfall * shortfall * 10000;
      }
    }
    return demerits + (stats.hyphenated ? rules.hyphenPenalty * (afterHyphen ? 2 : 1) : 0);
  };
  return { points, gap, lineStats, spacingFor, demeritsFor };
}

/** Lines for a path of break point indices, with the paragraph's spacing quality. */
function finishParagraph(paragraph: Paragraph, path: readonly number[], options: BreakOptions): ParagraphBreaks | null {
  const { points } = paragraph;
  const { rules, size } = options;
  const lines: BrokenLine[] = [];
  let demerits = 0;
  let from = 0;
  for (const to of path) {
    const last = to === points.length - 1;
    const origin = points[from]!;
    const stats = paragraph.lineStats(origin, points[to]!);
    const spacing = stats && paragraph.spacingFor(stats, last);
    if (!stats || !spacing) return null;
    demerits += paragraph.demeritsFor(stats, spacing, last, origin.kind === "hyphen");
    lines.push({ ...stats, ...spacing });
    from = to;
  }
  const stretchedLines = lines.filter(line => line.justified);
  const stretches = stretchedLines.map(line => Math.abs(line.stretch));
  return {
    lines,
    demerits,
    spacing: {
      meanStretch: stretches.length ? stretches.reduce((sum, value) => sum + value, 0) / stretches.length : 0,
      maxStretch: Math.max(0, ...stretches),
      maxGap: Math.max(0, ...stretchedLines.map(line => (paragraph.gap + line.wordSpacing) / size)),
      rivers: stretchedLines.filter(line => (paragraph.gap + line.wordSpacing) / size > rules.riverGap).length,
      short: lines.filter(line => !line.justified && line.natural < options.width - WIDTH_EPSILON).length,
      hyphens: lines.filter(line => line.hyphenated).length,
      tight: stretchedLines.filter(line => line.ratio < rules.tightSpace - 1e-9).length,
    },
  };
}

/* Total-fit breaks for every feasible number of lines, fewest first. Each
   entry is the path through the break points with the fewest demerits for
   that many lines; the caller decides how full the block should be. */
export function breakParagraphs(prepared: PreparedSegments, options: BreakOptions): ParagraphBreaks[] {
  const paragraph = createParagraph(prepared, options);
  if (!paragraph) return [];
  const { points, gap } = paragraph;
  const { width: measure, rules } = options;
  const maxLines = Math.max(1, Math.min(options.maxLines ?? Infinity, points.length - 1));
  const total = Array.from({ length: maxLines + 1 }, () => new Float64Array(points.length).fill(Infinity));
  const previous = Array.from({ length: maxLines + 1 }, () => new Int32Array(points.length).fill(-1));
  total[0]![0] = 0;
  // Extend only paths that can start another line within the budget. Long
  // source pools otherwise spend most of their time measuring unreachable
  // breaks after the region is already full. The graph still includes every
  // feasible path; a line only grows as its ending break advances.
  for (let from = 0; from < points.length - 1; from++) {
    const counts: number[] = [];
    for (let count = 0; count < maxLines; count++) {
      if (total[count]![from] !== Infinity) counts.push(count);
    }
    if (!counts.length) continue;
    const origin = points[from]!;
    for (let to = from + 1; to < points.length; to++) {
      const last = to === points.length - 1;
      const target = points[to]!;
      const stats = paragraph.lineStats(origin, target);
      if (!stats) continue;
      if (stats.natural + stats.spaces * (rules.minSpace - 1) * gap > measure + WIDTH_EPSILON) {
        // A discretionary hyphen disappears when the word continues. Its
        // extra advance can make this break wider than the following one.
        if (stats.hyphenated) continue;
        break;
      }
      const spacing = paragraph.spacingFor(stats, last);
      if (!spacing) continue;
      const demerits = paragraph.demeritsFor(stats, spacing, last, origin.kind === "hyphen");
      for (const beforeCount of counts) {
        const count = beforeCount + 1;
        const before = total[beforeCount]![from]!;
        const candidate = before + demerits;
        // Preserve the existing preference for the later break on exact ties.
        if (candidate < total[count]![to]!
          || (candidate === total[count]![to] && from > previous[count]![to]!)) {
          total[count]![to] = candidate;
          previous[count]![to] = from;
        }
      }
    }
  }
  const results: ParagraphBreaks[] = [];
  for (let count = 1; count <= maxLines; count++) {
    if ((total[count]![points.length - 1] ?? Infinity) === Infinity) continue;
    const path: number[] = [];
    for (let index = points.length - 1, lines = count; index > 0 && lines > 0; lines--) {
      path.push(index);
      index = previous[lines]![index] ?? -1;
    }
    const breaks = finishParagraph(paragraph, path.reverse(), options);
    if (breaks && breaks.lines.length === count) results.push(breaks);
  }
  return results;
}

/** The breaks with the fewest demerits over all line counts, or null when nothing fits. */
export function breakParagraph(prepared: PreparedSegments, options: BreakOptions): ParagraphBreaks | null {
  let best: ParagraphBreaks | null = null;
  for (const breaks of breakParagraphs(prepared, options)) {
    if (!best || breaks.demerits < best.demerits) best = breaks;
  }
  return best;
}

/** First-fit breaks under the same spacing rules: the reference a greedy browser produces. */
export function greedyBreaks(prepared: PreparedSegments, options: BreakOptions): ParagraphBreaks | null {
  const paragraph = createParagraph(prepared, options);
  if (!paragraph) return null;
  const { points } = paragraph;
  const path: number[] = [];
  let from = 0;
  while (from < points.length - 1) {
    let to = from + 1;
    while (to + 1 < points.length) {
      const stats = paragraph.lineStats(points[from]!, points[to + 1]!);
      if (!stats || stats.natural > options.width + WIDTH_EPSILON) break;
      to++;
    }
    path.push(to);
    from = to;
  }
  return finishParagraph(paragraph, path, options);
}
