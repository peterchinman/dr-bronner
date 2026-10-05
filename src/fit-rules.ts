import type { BreakRules, SpacingQuality } from "./line-breaks.ts";

/* Bounds are editorial decisions, not emergency escape hatches.
   Scale is relative to the CSS type role; tracking is an em delta.
   Leading is a delta to the role's unitless line-height. */
export interface FitProfile {
  scale: [number, number];
  tracking: [number, number];
  leading: [number, number];
  minSize: number;
}

export const fitProfiles: Record<string, FitProfile> = {
  body: { scale: [0.95, 1.05], tracking: [-0.012, 0.012], leading: [-0.06, 0.06], minSize: 15 },
  label: { scale: [0.95, 1.05], tracking: [-0.012, 0.012], leading: [-0.07, 0.07], minSize: 15 },
  display: { scale: [0.88, 1.06], tracking: [-0.015, 0.015], leading: [0, 0], minSize: 28 },
  rail: { scale: [0.94, 1.1], tracking: [-0.015, 0.015], leading: [0, 0], minSize: 12 },
  shout: { scale: [0.94, 1.06], tracking: [-0.015, 0.015], leading: [0, 0], minSize: 12 },
  note: { scale: [0.95, 1.05], tracking: [-0.012, 0.012], leading: [-0.06, 0.06], minSize: 11.4 },
  footer: { scale: [0.94, 1.06], tracking: [-0.015, 0.015], leading: [0, 0], minSize: 14 },
};

export type FitMode = "line" | "block";

/* Justified spacing is an editorial bound like size and tracking. Paragraphs
   are fully justified: every line with a space fills the measure, the last
   line included. A word space may shrink to three quarters of its natural
   width and is tight below 85%; a gap wider than half an em reads as a
   river. A hyphen at a line end costs as much as a 0.14em stretch on one
   line, so the compiler's soft hyphens are used where they clearly help, and
   every line costs as much as a 0.1em stretch, so the breaker does not add
   lines for free. */
export const justificationRules: BreakRules = {
  minSpace: 0.75,
  tightSpace: 0.85,
  riverGap: 0.5,
  hyphenPenalty: 300,
  linePenalty: 100,
  lastLine: "justify",
};

/** The measurements scoring needs. text-fit adds the rendering details. */
export interface FitMetrics {
  sourceId: string;
  mode: FitMode;
  inline: number;
  block: number;
  availableInline: number;
  availableBlock: number;
  scale: number;
  trackingDelta: number;
  leading: number;
  baseLeading: number;
  lines: number;
  lastLineFill: number;
  /** Set when the lines were chosen by the optimal breaker. */
  spacing?: SpacingQuality;
}

export type Scored<T extends FitMetrics> = T & { score: number };

export const TARGET_FILL = 0.94;
export const FIT_TOLERANCE = 0.1; // Only a subpixel rendering tolerance, not extra room.
/* Candidates within this many score points of the best are all good fits.
   The previously shown source wins inside that band, so resizing does not
   churn; otherwise the caller may pick any of them for variety. One point is
   one percent of unused fill or a tenth of a missing last line. */
export const GOOD_FIT_MARGIN = 3;
export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export function sampleRange([min, max]: readonly [number, number], ideal: number): number[] {
  return [...new Set([ideal, (min + ideal) / 2, (max + ideal) / 2, min, max])];
}

export function leadingForBox({ available, lines, size, baseLeading, profile }: {
  available: number; lines: number; size: number; baseLeading: number; profile: FitProfile;
}): number {
  return clamp(available / lines, size * (baseLeading + profile.leading[0]), size * (baseLeading + profile.leading[1]));
}

/* Uneven word spacing costs score points like a type adjustment does, but
   cubically: a paragraph whose gaps stretch 0.25em on average loses about a
   point and one at 0.5em ten, while gaps approaching an em cost more than
   any amount of unused fill, so a box is never filled by doubling its word
   spaces. A river costs one point and a lone word on a line eight, as much
   as eight percent of unused fill. Fill leads for modest stretch: a full
   block with open spacing beats a short one, and evenness decides between
   candidates that fill alike. */
export function spacingPenalty(spacing: SpacingQuality | undefined): number {
  if (!spacing) return 0;
  const mean = (spacing.meanStretch / 0.5) ** 3 * 10;
  const worst = (spacing.maxStretch / 0.75) ** 3 * 5;
  return mean + worst + spacing.rivers + spacing.short * 8;
}

/* Hard constraints first; only feasible candidates compete on aesthetics.
   Block fill is line-box height, not an assertion that every pixel is ink.
   A short final line is penalized separately from unused vertical space. */
export function scoreFit(fit: FitMetrics): number {
  if (fit.inline > fit.availableInline + FIT_TOLERANCE || fit.block > fit.availableBlock + FIT_TOLERANCE) return Infinity;
  const fill = fit.mode === "line" ? fit.inline / fit.availableInline : fit.block / fit.availableBlock;
  const lastLinePenalty = fit.mode === "line" ? 0 : (1 - fit.lastLineFill) * 10 + (fit.lines > 1 && fit.lastLineFill < 0.3 ? 12 : 0);
  const typePenalty = Math.abs(fit.scale - 1) * 35 + Math.abs(fit.trackingDelta) * 70 + Math.abs(fit.leading / fit.baseLeading - 1) * 12;
  return (1 - Math.min(1, fill)) * 100 + lastLinePenalty + typePenalty + spacingPenalty(fit.spacing);
}

/* Keep each source's best typographic variant, then choose among the sources
   whose best is a good fit. pick(count) returns a position in [0, count);
   the default always takes the best, which keeps verification deterministic. */
export function chooseFit<T extends FitMetrics>(
  fits: readonly T[],
  previousSource: string | null = null,
  pick: (count: number) => number = () => 0,
): Scored<T> | null {
  const bestPerSource = new Map<string, Scored<T>>();
  for (const fit of fits) {
    const score = scoreFit(fit);
    const current = bestPerSource.get(fit.sourceId);
    if (Number.isFinite(score) && (!current || score < current.score)) bestPerSource.set(fit.sourceId, { ...fit, score });
  }
  const ranked = [...bestPerSource.values()].sort((a, b) => a.score - b.score);
  const best = ranked[0];
  if (!best) return null;
  const good = ranked.filter(fit => fit.score <= best.score + GOOD_FIT_MARGIN);
  return good.find(fit => fit.sourceId === previousSource) ?? good[clamp(Math.floor(pick(good.length)), 0, good.length - 1)] ?? best;
}
