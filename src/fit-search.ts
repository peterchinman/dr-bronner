/* The candidate search, free of the DOM: given a region's geometry and type
   values, its eligible sources and a measurer, choose the copy, breaks,
   tracking and leading to show. region.ts reads the input from the page and
   render.ts paints the result, so this module runs the same in a browser
   and in a node test with a synthetic measurer. column-search.ts reuses the
   same set candidates for regions that share a column. */
import { sourceGroup } from "./collection.ts";
import { chooseFit, clamp, FIT_TOLERANCE, GOOD_FIT_MARGIN, justificationRules, leadingForBox, PREDICTION_MARGIN, scoreFit, scoringWeights, TARGET_FILL, TRACK_FILL_VARIETY_SLACK } from "./fit-rules.ts";
import type { FitMetrics, FitMode, FitProfile, Scored, SeenCounts } from "./fit-rules.ts";
import type { LineBounds } from "./fit-geometry.ts";
import { graphemeSegmenter } from "./text-measure.ts";
import type { Measurer, TextLayout, TextMetrics, TypeStyle } from "./text-measure.ts";

/** Line bounds for a region, with an optional preferred line count when min < max. */
export interface FitLineBounds extends LineBounds {
  preferredLines?: number;
}

export interface FitSource {
  id: string;
  text: string;
  /** Optional version group key: at most one source per group may appear simultaneously. */
  group?: string;
}

/** Everything the search needs about a region, as plain values. */
export interface FitInput {
  /** The region name, for errors and reports. */
  name: string;
  mode: FitMode;
  profile: FitProfile;
  style: TypeStyle;
  /** The CSS font size in pixels at the shared composition scale. */
  size: number;
  /** The role's letter-spacing in pixels and its unitless line-height. */
  baseTracking: number;
  baseLeading: number;
  /** The available content size along the logical axes. */
  inline: number;
  block: number;
  /** Set when the recipe bounds the line count; the block size then follows the fit. */
  lineBounds: FitLineBounds | null;
  /** Justified text takes optimal breaks; anything else is measured as the browser wraps it. */
  optimizeBreaks: boolean;
  /** For single-line regions: after picking the best source, adjust letter-spacing across
      inter-character gaps (with zero trailing letter-spacing on the last grapheme) to fill
      the full available inline width. */
  trackToFill?: boolean;
  language: string;
  sources: readonly FitSource[];
}

export interface FitSearchOptions {
  /** Sources shown by other regions; a text appears in at most one region. */
  exclude?: ReadonlySet<string>;
  /** Consider only this source, for a passage the reader has selected. Overrides exclude. */
  only?: string | null;
  /** A position in [0, count) among the good fits; omitted means the best. */
  pick?: (count: number) => number;
  /** Prior-visit seen counts per version group; lesser-seen good fits are prioritized. */
  seen?: SeenCounts;
  /** Optional override for block tracking deltas (used by coarse-to-fine callers). */
  trackingDeltas?: readonly number[];
}

/** One way to set a source at the region's measure: its tracking and lines, before leading is chosen. */
export interface SetCandidate {
  source: FitSource;
  tracking: number;
  trackingDelta: number;
  metrics: TextMetrics;
  /** Present when the optimal breaker chose the lines; absent for greedy wrapping. */
  layout?: TextLayout;
}

/** A measured candidate: the scoring metrics plus the type values that produced them. */
export interface Candidate extends FitMetrics {
  /** Effective mutual-exclusion group (`source.group ?? source.id`). */
  sourceGroup: string;
  size: number;
  tracking: number;
  leadingPx: number;
  lines: number;
  /** The last line's natural width over the measure, for reports. */
  lastLineFill: number;
  layout?: TextLayout;
}

export interface Fit extends Scored<Candidate> {
  fill: number;
  status: "filled" | "underfilled";
  lineBounds: FitLineBounds | null;
  /** The content block size the region takes for itself: a line-bounded region or a column
      member. Null when it fills the track its recipe gives it. */
  ownBlock: number | null;
  /** True when the renderer should suppress trailing letter-spacing on the final grapheme. */
  trackToFill?: boolean;
}

/* A justified line's content exceeds its measure only by what its spaces
   shrink, so no line holds more than measure / minSpace of text, and each
   break drops one word gap, well under an em and a half even at the widest
   tracking. A source wider than that bound over the line budget cannot fit,
   so it is ruled out before any paragraph search. */
export const LINE_OVERRUN = 1 / justificationRules.minSpace;
export const GAP_ALLOWANCE = 1.5;

/** The most lines a region can hold at the tightest leading of its profile. */
export function maxLinesFor({ mode, lineBounds, block, size, baseLeading, profile }: FitInput): number {
  if (mode === "line") return 1;
  if (lineBounds) return lineBounds.max;
  return Math.max(1, Math.floor((block + FIT_TOLERANCE) / (size * (baseLeading + profile.leading[0]))));
}

function eligible(input: FitInput, { exclude = new Set<string>(), only = null }: FitSearchOptions): readonly FitSource[] {
  return only !== null
    ? input.sources.filter(source => source.id === only)
    : input.sources.filter(source => !exclude.has(source.id) && !exclude.has(sourceGroup(source)));
}

function uniqueDeltas(values: readonly number[]): number[] {
  const result: number[] = [];
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (!result.some(existing => Math.abs(existing - value) <= 1e-6)) result.push(value);
  }
  return result;
}

/** 5-point tracking grid for block regions: role tracking, half-bounds, and full bounds. */
export function blockTrackingDeltas(profile: FitProfile): number[] {
  const [min, max] = profile.tracking;
  return uniqueDeltas([0, min / 2, max / 2, min, max]);
}

interface TextStats {
  visibleLen: number;
  spaces: number;
  graphemes?: number;
}

const textStatsCache = new Map<string, TextStats>();

function statsForText(text: string): TextStats {
  let stats = textStatsCache.get(text);
  if (!stats) {
    let visibleLen = 0;
    let spaces = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 0x00ad) continue;
      visibleLen++;
      if (code === 0x20) spaces++;
    }
    stats = { visibleLen, spaces };
    if (textStatsCache.size > 4096) textStatsCache.clear();
    textStatsCache.set(text, stats);
  }
  return stats;
}

function countVisibleGraphemes(text: string, language: string): number {
  if (language === "en" || language.startsWith("en-")) {
    const stats = statsForText(text);
    if (stats.graphemes !== undefined) return stats.graphemes;
    let count = 0;
    for (const _ of graphemeSegmenter(language).segment(text.replaceAll("\u00AD", ""))) count++;
    stats.graphemes = count;
    return count;
  }
  let count = 0;
  for (const _ of graphemeSegmenter(language).segment(text.replaceAll("\u00AD", ""))) count++;
  return count;
}

/** Set one source at a single tracking delta, returning its SetCandidates (0..N). */
function evaluateSourceAtDelta(
  input: FitInput,
  source: FitSource,
  trackingDelta: number,
  measurer: Measurer,
  maxLines: number,
  maxUnwrapped: number,
): SetCandidate[] {
  const { mode, size, baseTracking, inline } = input;
  const tracking = baseTracking + trackingDelta * size;
  const request = { text: source.text, style: input.style, size, tracking, width: inline, language: input.language };
  if (measurer.unwrappedWidth(request) > maxUnwrapped) return [];
  if (input.optimizeBreaks) {
    // A justified single line must hold the entire passage. It uses the
    // same spacing bounds as paragraphs, without internal breaks.
    const unbreakable = mode === "line" ? [[0, source.text.length] as const] : undefined;
    const out: SetCandidate[] = [];
    for (const layout of measurer.layoutText({ ...request, rules: justificationRules, maxLines, unbreakable })) {
      // A lone word cannot stretch to fill a justified line. Unlike a
      // paragraph's occasional short line, this is missing coverage.
      if (mode === "line" && !layout.lines[0]?.justified && layout.metrics.inline < inline - FIT_TOLERANCE) continue;
      out.push({ source, tracking, trackingDelta, metrics: layout.metrics, layout });
    }
    return out;
  }
  const metrics = mode === "line" ? measurer.measureSingleLine(request) : measurer.measureText(request);
  return metrics.lines && metrics.lines <= maxLines ? [{ source, tracking, trackingDelta, metrics }] : [];
}

/* Analytically solve continuous tracking for single-line / ribbon fits within
   the profile bounds, with up to two secant refinement steps to account for
   kerning or shaping shifts when tracking moves off zero. */
export function solveLineTracking(input: FitInput, source: FitSource, measurer: Measurer): number {
  const [minDelta, maxDelta] = input.profile.tracking;
  if (minDelta === maxDelta || input.size <= 0 || input.inline <= 0) return minDelta;
  const baseRequest = { text: source.text, style: input.style, size: input.size, width: input.inline, language: input.language };
  const w0 = measurer.unwrappedWidth({ ...baseRequest, tracking: input.baseTracking });
  if (Math.abs(input.inline - w0) <= 0.05) return 0;
  const graphemes = countVisibleGraphemes(source.text, input.language);
  if (graphemes <= 0) return 0;
  let delta = clamp((input.inline - w0) / (graphemes * input.size), minDelta, maxDelta);
  // Skip refinement when the source clearly exceeds the single-line budget even at tightest tracking.
  if (delta === minDelta && w0 + graphemes * minDelta * input.size > input.inline * LINE_OVERRUN + input.size * GAP_ALLOWANCE + input.size) {
    return minDelta;
  }
  let prevDelta = 0;
  let prevWidth = w0;
  for (let step = 0; step < 2; step++) {
    const width = measurer.unwrappedWidth({ ...baseRequest, tracking: input.baseTracking + delta * input.size });
    const error = input.inline - width;
    if (Math.abs(error) <= 0.05) break;
    const dDelta = delta - prevDelta;
    const rawSlope = Math.abs(dDelta) > 1e-9 ? (width - prevWidth) / dDelta : 0;
    const slope = rawSlope > 1e-6 ? rawSlope : graphemes * input.size;
    const next = clamp(delta + error / slope, minDelta, maxDelta);
    if (Math.abs(next - delta) <= 1e-6) break;
    prevDelta = delta;
    prevWidth = width;
    delta = next;
  }
  return delta;
}

/* Every way the region's eligible sources can be set in at most maxLines
   lines within the spacing rules: for single lines and ribbons, the role's
   tracking, the continuous solved tracking, and profile bounds; for blocks,
   a 5-point tracking grid across the profile. Leading is chosen afterwards,
   by the region's box or by its column. */
export function* setCandidates(input: FitInput, measurer: Measurer, options: FitSearchOptions, maxLines: number): Generator<SetCandidate> {
  const { mode, profile, size, baseTracking, inline } = input;
  const maxUnwrapped = maxLines * (inline * LINE_OVERRUN + size * GAP_ALLOWANCE);
  const minDelta = options.trackingDeltas ? Math.min(...options.trackingDeltas) : profile.tracking[0];
  const blockDeltas = mode === "block" ? (options.trackingDeltas ?? blockTrackingDeltas(profile)) : null;
  for (const source of eligible(input, options)) {
    // Check base tracking unwrapped width ONCE before preparing alternate tracking variants.
    const w0 = measurer.unwrappedWidth({
      text: source.text, style: input.style, size, tracking: baseTracking, width: inline, language: input.language,
    });
    const estMinWidth = w0 + statsForText(source.text).visibleLen * Math.min(0, minDelta) * size - size * 0.5;
    if (estMinWidth > maxUnwrapped) continue;
    const deltas = blockDeltas ?? uniqueDeltas([0, solveLineTracking(input, source, measurer), ...profile.tracking]);
    for (const trackingDelta of deltas) {
      for (const candidate of evaluateSourceAtDelta(input, source, trackingDelta, measurer, maxLines, maxUnwrapped)) {
        yield candidate;
      }
    }
  }
}

/** The candidate a set produces at a given leading in pixels, against the block it may use. */
export function candidateAt(input: FitInput, set: SetCandidate, leading: number, availableBlock: number, lineDistance = 0): Candidate {
  // Never round a full block up beyond its last available layout pixel.
  const leadingPx = Math.floor(leading * 64) / 64;
  return {
    sourceId: set.source.id, sourceGroup: sourceGroup(set.source), mode: input.mode, size: input.size, tracking: set.tracking, trackingDelta: set.trackingDelta,
    baseLeading: input.baseLeading, leading: leadingPx / input.size, leadingPx,
    inline: set.metrics.inline, block: set.metrics.lines * leadingPx,
    availableInline: input.inline, availableBlock,
    lines: set.metrics.lines,
    lastLineFill: Math.min(1, set.metrics.lastLineWidth / input.inline),
    ...(set.layout ? { layout: set.layout, spacing: set.layout.spacing } : {}),
    ...(lineDistance > 0 ? { lineDistance } : {}),
  };
}

/* After selecting the winning single-line source under editorial bounds,
   adjust its letter-spacing across the (N - 1) inter-character gaps so the
   painted text (with zero trailing letter-spacing on the final grapheme)
   fills the available inline measure edge-to-edge. */
export function expandLineTrackingToFill(
  input: FitInput,
  source: FitSource,
  best: Candidate,
  measurer: Measurer,
): Candidate {
  const graphemes = countVisibleGraphemes(source.text, input.language);
  if (graphemes < 2 || input.size <= 0 || input.inline <= 0) return best;
  const gaps = graphemes - 1;
  const target = Math.max(0, input.inline - PREDICTION_MARGIN);
  const baseRequest = { text: source.text, style: input.style, size: input.size, width: input.inline, language: input.language };
  const visualWidth = (tracking: number): number => measurer.unwrappedWidth({ ...baseRequest, tracking }) - tracking;
  const minProfileTracking = input.baseTracking + input.profile.tracking[0] * input.size;
  // Removing negative trailing tracking on the last grapheme adds |tracking| back; allow
  // distributing that tiny offset across gaps so an already-tight winner stays contained.
  const minTracking = minProfileTracking < 0 ? (minProfileTracking * graphemes) / gaps - 0.05 : minProfileTracking;

  let tracking = best.tracking;
  let width = visualWidth(tracking);
  if (Math.abs(target - width) > 0.05) {
    let prevTracking = tracking;
    let prevWidth = width;
    tracking = Math.max(minTracking, tracking + (target - width) / gaps);
    for (let step = 0; step < 3; step++) {
      width = visualWidth(tracking);
      const error = target - width;
      if (Math.abs(error) <= 0.05) break;
      const dTrack = tracking - prevTracking;
      const rawSlope = Math.abs(dTrack) > 1e-9 ? (width - prevWidth) / dTrack : 0;
      const slope = rawSlope > 1e-6 ? rawSlope : gaps;
      const next = Math.max(minTracking, tracking + error / slope);
      if (Math.abs(next - tracking) <= 1e-6) break;
      prevTracking = tracking;
      prevWidth = width;
      tracking = next;
    }
    width = visualWidth(tracking);
  }
  // Never overshoot the target measure due to shaping shifts or subpixel rounding.
  if (width > target) {
    tracking = Math.floor((tracking - (width - target) / gaps) * 64) / 64;
    width = visualWidth(tracking);
  }
  return {
    ...best,
    tracking,
    trackingDelta: (tracking - input.baseTracking) / input.size,
    inline: width,
    lastLineFill: Math.min(1, width / input.inline),
  };
}

const CONSECUTIVE_PRUNE_LIMIT = 5;
const MAX_FINE_FINALISTS = 4;

/* Branch-and-bound + coarse-to-fine candidate search.
   1. Sorts eligible sources by visible length and pivots at the estimated target
      width (measured from one probe source), expanding outward so a near-full
      candidate is found on the first few evaluations.
   2. Prunes sources that exceed the upper line budget OR cannot reach enough
      lines/width to come within GOOD_FIT_MARGIN of the current best score.
   3. For multi-line blocks, runs `trackingDelta = 0` first and refines the
      remaining 4 tracking deltas only on competitive finalists. */
export function fitCandidates(input: FitInput, measurer: Measurer, options: FitSearchOptions = {}): Fit | null {
  const { mode, profile, size, baseTracking, baseLeading, inline, block, lineBounds } = input;
  if (inline <= 0 || (!lineBounds && block <= 0)) return null;
  const sources = eligible(input, options);
  if (!sources.length) return null;

  // A range bound accepts any count up to its maximum, a count below its
  // minimum underfilling the region; an exact bound accepts only that count.
  const withinBounds = (lines: number): boolean => !lineBounds
    || (lineBounds.min === lineBounds.max ? lines === lineBounds.max : lines <= lineBounds.max);
  const preferredLines = lineBounds && lineBounds.min < lineBounds.max && lineBounds.preferredLines !== undefined
    ? clamp(lineBounds.preferredLines, lineBounds.min, lineBounds.max)
    : null;
  const maxLines = maxLinesFor(input);
  const maxUnwrapped = maxLines * (inline * LINE_OVERRUN + size * GAP_ALLOWANCE);
  const [minDelta, maxDelta] = profile.tracking;
  const maxLeadingPx = Math.floor(size * (baseLeading + profile.leading[1]) * 64) / 64;

  const fits: Candidate[] = [];
  let bestScore = Infinity;

  const pushSet = (set: SetCandidate): number => {
    const lines = set.metrics.lines;
    if (!withinBounds(lines)) return Infinity;
    const leading = mode === "line" || lineBounds ? size * baseLeading : leadingForBox({ available: block, lines, size, baseLeading, profile });
    const leadingPx = Math.floor(leading * 64) / 64;
    const lineDistance = preferredLines !== null ? Math.abs(lines - preferredLines) : 0;
    const candidate = candidateAt(input, set, leading, lineBounds ? Math.max(lines, lineBounds.min) * leadingPx : block, lineDistance);
    const total = scoreFit(candidate).total;
    fits.push(candidate);
    if (total < bestScore) bestScore = total;
    return total;
  };

  // Sort eligible sources by visible character count so we can pivot directly at
  // the target length and prune outward on large pools (e.g. graded Lorem sets).
  const indexed = sources.map(source => ({ source, stats: statsForText(source.text) }));
  indexed.sort((a, b) => a.stats.visibleLen - b.stats.visibleLen);
  const allowStop = indexed.length > CONSECUTIVE_PRUNE_LIMIT * 2;

  // Estimate pxPerChar from a single probe source near the middle of the pool.
  const probe = indexed[Math.floor(indexed.length / 2)]!;
  const probeW0 = measurer.unwrappedWidth({
    text: probe.source.text, style: input.style, size, tracking: baseTracking, width: inline, language: input.language,
  });
  const pxPerChar = probe.stats.visibleLen > 0 && probeW0 > 0 ? probeW0 / probe.stats.visibleLen : Math.max(1, size * 0.45);
  const targetLines = preferredLines ?? maxLines;
  const targetUnwrapped = mode === "line" ? inline : targetLines * inline * 0.96;
  const targetLen = targetUnwrapped / pxPerChar;

  let pivot = indexed.findIndex(item => item.stats.visibleLen >= targetLen);
  if (pivot < 0) pivot = indexed.length - 1;

  const blockExtraDeltas = mode === "block" ? blockTrackingDeltas(profile).filter(d => Math.abs(d) > 1e-6) : [];
  interface Finalist {
    source: FitSource;
    stats: TextStats;
    w0: number;
    coarseScore: number;
  }
  const finalists: Finalist[] = [];

  const minLinesToCompete = (): number => {
    if (!Number.isFinite(bestScore)) return 1;
    const maxFillPenalty = bestScore + GOOD_FIT_MARGIN;
    const minFill = Math.max(0, 1 - maxFillPenalty / scoringWeights.unusedFill);
    if (lineBounds) return lineBounds.min === lineBounds.max ? lineBounds.min : Math.max(1, Math.ceil(lineBounds.min * minFill));
    return Math.max(1, Math.ceil((block * minFill - FIT_TOLERANCE) / Math.max(1, maxLeadingPx)));
  };

  const upperBoundLines = (w0: number, stats: TextStats): number => {
    const wMax = w0 + stats.visibleLen * Math.max(0, maxDelta) * size + size * 0.5;
    if (input.optimizeBreaks) {
      const lineFloor = bestScore + GOOD_FIT_MARGIN < scoringWeights.shortLine
        ? inline
        : inline * justificationRules.minLineFill;
      // w0 already includes natural word spaces (~0.22em). When we already have a
      // clean fit (bestScore < 12), a candidate cannot stretch every space past
      // riverGap (0.50em) without massive river + cubic-stretch penalties, so extra
      // stretch per space is bounded by ~0.32em (falling back to 0.55em otherwise).
      const extraPerSpace = bestScore < 12 ? 0.32 : 0.55;
      const maxPainted = wMax + stats.spaces * extraPerSpace * size + maxLines * 0.5 * size;
      return Math.floor(maxPainted / Math.max(1, lineFloor));
    }
    return Math.ceil(wMax / Math.max(1, inline * 0.65));
  };

  let lo = pivot - 1;
  let hi = pivot;
  let loStopped = false;
  let hiStopped = false;
  const isTrackFill = Boolean(input.trackToFill && mode === "line" && !input.optimizeBreaks);
  const linePruneMargin = isTrackFill ? TRACK_FILL_VARIETY_SLACK : GOOD_FIT_MARGIN;
  let loPruned = 0;
  let hiPruned = 0;
  let takeHi = true;

  while ((!hiStopped && hi < indexed.length) || (!loStopped && lo >= 0)) {
    let pickHi: boolean;
    if (hiStopped || hi >= indexed.length) pickHi = false;
    else if (loStopped || lo < 0) pickHi = true;
    else {
      pickHi = takeHi;
      takeHi = !takeHi;
    }
    const item = indexed[pickHi ? hi++ : lo--]!;
    const { source, stats } = item;

    const w0 = item === probe ? probeW0 : measurer.unwrappedWidth({
      text: source.text, style: input.style, size, tracking: baseTracking, width: inline, language: input.language,
    });
    const wMinEst = w0 + stats.visibleLen * Math.min(0, minDelta) * size - size * 0.5;

    // Upper-bound prune: too wide even at tightest tracking.
    if (wMinEst > maxUnwrapped) {
      if (pickHi && allowStop && ++hiPruned >= CONSECUTIVE_PRUNE_LIMIT) hiStopped = true;
      continue;
    }
    if (pickHi) hiPruned = 0;

    // Lower-bound branch-and-bound prune once we have a feasible bestScore.
    if (Number.isFinite(bestScore)) {
      if (mode === "line") {
        const wMax = w0 + stats.visibleLen * Math.max(0, maxDelta) * size + size * 0.5;
        const extraPerSpace = bestScore < 12 ? 0.35 : 0.55;
        const maxPossibleInline = input.optimizeBreaks
          ? wMax + stats.spaces * extraPerSpace * size
          : wMax;
        const cannotFillJustified = input.optimizeBreaks && maxPossibleInline < inline - FIT_TOLERANCE;
        const minFillPenalty = (1 - Math.min(1, maxPossibleInline / inline)) * scoringWeights.unusedFill;
        if (cannotFillJustified || minFillPenalty > bestScore + linePruneMargin) {
          if (!pickHi && allowStop && ++loPruned >= CONSECUTIVE_PRUNE_LIMIT) loStopped = true;
          continue;
        }
      } else if (upperBoundLines(w0, stats) < minLinesToCompete()) {
        if (!pickHi && allowStop && ++loPruned >= CONSECUTIVE_PRUNE_LIMIT) loStopped = true;
        continue;
      }
    }
    if (!pickHi) loPruned = 0;

    if (mode === "line") {
      if (input.optimizeBreaks) {
        // Justified single lines (rails, footers, subtitles) stretch spaces to fill
        // at delta = 0; only refine top finalists with alternate tracking deltas.
        let sourceBest = Infinity;
        for (const set of evaluateSourceAtDelta(input, source, 0, measurer, maxLines, maxUnwrapped)) {
          const total = pushSet(set);
          if (total < sourceBest) sourceBest = total;
        }
        const nearLeader = Number.isFinite(sourceBest) && (!Number.isFinite(bestScore) || sourceBest <= bestScore + GOOD_FIT_MARGIN + 6);
        const borderline = !Number.isFinite(sourceBest) && w0 <= maxUnwrapped * 1.04;
        if (nearLeader || borderline) finalists.push({ source, stats, w0, coarseScore: sourceBest });
      } else {
        const deltas = uniqueDeltas([0, solveLineTracking(input, source, measurer), ...profile.tracking]);
        for (const delta of deltas) {
          for (const set of evaluateSourceAtDelta(input, source, delta, measurer, maxLines, maxUnwrapped)) {
            pushSet(set);
          }
        }
      }
      continue;
    }

    // Block coarse pass: evaluate role tracking (delta = 0) first.
    let sourceBest = Infinity;
    for (const set of evaluateSourceAtDelta(input, source, 0, measurer, maxLines, maxUnwrapped)) {
      const total = pushSet(set);
      if (total < sourceBest) sourceBest = total;
    }
    // Keep as a finalist for the 4 fine tracking deltas if it scored near the leader
    // or barely missed maxLines (tighter tracking could pull it into budget).
    const nearLeader = Number.isFinite(sourceBest) && (!Number.isFinite(bestScore) || sourceBest <= bestScore + GOOD_FIT_MARGIN + 8);
    const borderlineOverflow = !Number.isFinite(sourceBest) && w0 <= maxUnwrapped * 1.04;
    if (blockExtraDeltas.length && (nearLeader || borderlineOverflow)) {
      finalists.push({ source, stats, w0, coarseScore: sourceBest });
    }
  }

  // Fine pass: expand alternate tracking deltas only on top competitive finalists.
  if (finalists.length) {
    if (mode === "line") {
      const topLine = finalists.sort((a, b) => a.coarseScore - b.coarseScore).slice(0, MAX_FINE_FINALISTS);
      for (const { source } of topLine) {
        const extra = uniqueDeltas([solveLineTracking(input, source, measurer), ...profile.tracking]).filter(d => Math.abs(d) > 1e-6);
        for (const delta of extra) {
          for (const set of evaluateSourceAtDelta(input, source, delta, measurer, maxLines, maxUnwrapped)) {
            pushSet(set);
          }
        }
      }
    } else if (blockExtraDeltas.length && bestScore >= 0.8) {
      // Skip alternate tracking deltas when role tracking (delta = 0) already found
      // a near-perfect fit (< 0.8 pts), since even half-bound tracking costs ~0.42 pts.
      const minLines = minLinesToCompete();
      const maxFinalists = bestScore < 4 ? 2 : MAX_FINE_FINALISTS;
      const competitive = finalists
        .filter(entry => !Number.isFinite(bestScore) || (upperBoundLines(entry.w0, entry.stats) >= minLines && entry.coarseScore <= bestScore + GOOD_FIT_MARGIN + 8))
        .sort((a, b) => a.coarseScore - b.coarseScore)
        .slice(0, maxFinalists);
      for (const { source } of competitive) {
        for (const delta of blockExtraDeltas) {
          for (const set of evaluateSourceAtDelta(input, source, delta, measurer, maxLines, maxUnwrapped)) {
            pushSet(set);
          }
        }
      }
    }
  }

  let chooseCandidates = fits;
  if (isTrackFill && fits.length > 1) {
    // Keep trackToFill variety well-proportioned: if any candidate naturally reaches
    // at least 50% of the measure, don't let ultra-short strings stretch absurdly.
    const wellProportioned = fits.filter(candidate => candidate.inline >= inline * 0.5);
    if (wellProportioned.length) chooseCandidates = wellProportioned;
  }
  const chosen = chooseFit(
    chooseCandidates,
    isTrackFill
      ? { pick: options.pick, seen: options.seen, margin: TRACK_FILL_VARIETY_SLACK, fillSlack: TRACK_FILL_VARIETY_SLACK }
      : { pick: options.pick, seen: options.seen },
  );
  if (!chosen) return null;
  let best = chosen;
  let trackToFill = false;
  if (isTrackFill) {
    const source = input.sources.find(candidate => candidate.id === chosen.sourceId);
    if (source && countVisibleGraphemes(source.text, input.language) >= 2) {
      best = { ...chosen, ...expandLineTrackingToFill(input, source, chosen, measurer) };
      trackToFill = true;
    }
  }
  // A bounded region's box is the one its lines define, not the current layout's.
  const fill = Math.min(1, mode === "line" ? best.inline / inline : best.block / best.availableBlock);
  return {
    ...best,
    fill,
    status: fill >= TARGET_FILL ? "filled" : "underfilled",
    lineBounds,
    ownBlock: lineBounds ? best.availableBlock : null,
    ...(trackToFill ? { trackToFill } : {}),
  };
}

/* What an uncovered region shows while the report flags its missing
   coverage: the fullest passage the browser can set inside the box at the
   role's own tracking, leading and natural spacing, or null when none is
   contained. This is a display of the gap, never a fit; no spacing rule is
   relaxed for it, and the region stays marked no-fit. */
export function containedSource(input: FitInput, measurer: Measurer, options: Omit<FitSearchOptions, "pick"> = {}): string | null {
  const { mode, size, baseTracking, baseLeading, block } = input;
  // Pretext's prediction error stays clear, so the browser cannot wrap the passage differently.
  const width = input.inline - PREDICTION_MARGIN;
  if (width <= 0 || (mode === "block" && block <= 0)) return null;
  let best: { id: string; fill: number } | null = null;
  for (const source of eligible(input, options)) {
    const request = { text: source.text, style: input.style, size, tracking: baseTracking, width, language: input.language };
    const fill = mode === "line"
      ? measurer.unwrappedWidth(request) / width
      : measurer.measureText(request).lines * size * baseLeading / block;
    if (fill <= 1 && (!best || fill > best.fill)) best = { id: source.id, fill };
  }
  return best?.id ?? null;
}
