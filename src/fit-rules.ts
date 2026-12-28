import { baseSourceId } from "./collection.ts";
import type { BreakRules, SpacingQuality } from "./line-breaks.ts";

/* Bounds are editorial decisions, not emergency escape hatches.
   Font size belongs to the shared composition scale, never a region search.
   Tracking is an em delta.
   Leading is a delta to the role's unitless line-height. */
export interface FitProfile {
  readonly tracking: readonly [number, number];
  readonly leading: readonly [number, number];
}

export const fitProfiles = {
  body: { tracking: [-0.012, 0.012], leading: [-0.06, 0.06] },
  label: { tracking: [-0.012, 0.012], leading: [-0.07, 0.07] },
  display: { tracking: [-0.015, 0.015], leading: [0, 0] },
  rail: { tracking: [-0.015, 0.015], leading: [0, 0] },
  shout: { tracking: [-0.015, 0.015], leading: [0, 0] },
  note: { tracking: [-0.012, 0.012], leading: [-0.06, 0.06] },
  footer: { tracking: [-0.015, 0.015], leading: [0, 0] },
} as const satisfies Record<string, FitProfile>;

/** A region names its profile in src/regions.ts; a misspelling fails typecheck. */
export type FitProfileName = keyof typeof fitProfiles;

export type FitMode = "line" | "block";

/* Justified spacing is an editorial bound like size and tracking. Paragraphs
   are fully justified: every line with a space fills the measure, the last
   line included. A word space may shrink to three quarters of its natural
   width and is tight below 85%; a gap wider than half an em reads as a
   river. A hyphen at a line end costs as much as a 0.14em stretch on one
   line, so the compiler's soft hyphens are used where they clearly help, and
   every line costs as much as a 0.1em stretch, so the breaker does not add
   lines for free. Gaps above 0.75em are forbidden, and a line without word
   spaces must fill at least 75% of the measure; block fill cannot buy these
   violations with a better score. */
export const justificationRules: BreakRules = {
  minSpace: 0.75,
  tightSpace: 0.85,
  riverGap: 0.5,
  maxGap: 0.75,
  minLineFill: 0.75,
  hyphenPenalty: 300,
  linePenalty: 100,
  lastLine: "justify",
};

/** The measurements scoring needs. fit-search adds the rendering details. */
export interface FitMetrics {
  sourceId: string;
  /** Optional version-group key; defaults to `sourceId` when omitted. */
  sourceGroup?: string;
  mode: FitMode;
  inline: number;
  block: number;
  availableInline: number;
  availableBlock: number;
  trackingDelta: number;
  leading: number;
  baseLeading: number;
  /** Set when the lines were chosen by the optimal breaker. */
  spacing?: SpacingQuality;
  /** Distance in lines from a bounded region's preferred line count; 0 or omitted when none. */
  lineDistance?: number;
}

export const TARGET_FILL = 0.94;
/** How closely Pretext predicts the browser's natural line widths, in pixels. Rendering keeps this
    much clear wherever an under-prediction would otherwise paint past an edge. */
export const PREDICTION_MARGIN = 0.5;
/** A subpixel rendering tolerance on the painted box, not extra room. The
 * breaker's own 0.01px epsilon is float arithmetic slack and lives with it. */
export const FIT_TOLERANCE = 0.1;
/* Candidates within this many score points of the best are good fits; the
   caller picks one of them, once per visit, for variety. One point is one
   percent of unused fill. Variety never costs fill: a good fit also leaves no
   more than VARIETY_FILL_SLACK points of unused fill beyond the best, so the
   pick varies copy, breaks and tracking among fits that fill alike. */
export const GOOD_FIT_MARGIN = 3;
export const VARIETY_FILL_SLACK = 0.5;
/** For `trackToFill` single lines (billboard, shouts), letter-spacing expands any
    well-proportioned headline to 100% width, so candidates within 18% natural width
    of the fullest candidate compete equally for random variety on refresh. */
export const TRACK_FILL_VARIETY_SLACK = 18;

/** The good fits among ranked candidates, best first: within the margin, and filling like the best. */
export function goodFits<T extends { score: number; terms: Record<string, number> }>(
  ranked: readonly T[],
  { margin = GOOD_FIT_MARGIN, fillSlack = VARIETY_FILL_SLACK }: { margin?: number; fillSlack?: number } = {},
): T[] {
  const best = ranked[0];
  if (!best) return [];
  return ranked.filter(fit => fit.score <= best.score + margin && (fit.terms.fill ?? 0) <= (best.terms.fill ?? 0) + fillSlack);
}
export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export function leadingForBox({ available, lines, size, baseLeading, profile }: {
  available: number; lines: number; size: number; baseLeading: number; profile: FitProfile;
}): number {
  return clamp(available / lines, size * (baseLeading + profile.leading[0]), size * (baseLeading + profile.leading[1]));
}

/* The editorial weights of the score, in points. Fill leads: a full block
   with open spacing beats a short one. Uneven word spacing costs points
   cubically: a paragraph whose gaps stretch 0.25em on average loses about a
   point and one at 0.5em ten, while gaps approaching an em cost more than
   any amount of unused fill, so a box is never filled by doubling its word
   spaces. A river costs 2.5 points, a cramped tight line 2, a hyphen 1.5,
   and a lone word on a line 8, so minor 1-2% fill differences never buy
   rivers, cramped word spaces, or heavy hyphenation. Type adjustments at
   their bounds cost about a point, so they decide only between candidates
   that fill alike. */
export const scoringWeights = {
  /** Points per hundred percent of unused fill. */
  unusedFill: 100,
  /** Points per em of tracking change. */
  tracking: 70,
  /** Points per unit of relative leading change. */
  leading: 12,
  /** Points when the mean stretch reaches the reference, growing cubically. */
  meanStretch: { reference: 0.5, weight: 10 },
  maxStretch: { reference: 0.75, weight: 5 },
  /** Points per justified line whose gaps exceed the river width. */
  river: 2.5,
  /** Points per justified line whose spaces shrink below tightSpace. */
  tightLine: 2,
  /** Points per hyphenated line end. */
  hyphen: 1.5,
  /** Points per line left short of the measure. */
  shortLine: 8,
  /** Gentle tie-breaker per line away from a bounded region's preferredLines. */
  linePreference: 1.5,
  /** Points per unit of a column member's departure from its designed share, summed over
      members: 0.15 away costs 1.5 points, so fill and spacing decide and the designed
      proportions only break ties. */
  share: 10,
};

/* Regions stacked in one column share its height instead of each filling a
   fixed track. Each member is allotted its designed share of the column's
   text height, plus or minus shareTolerance: 0.15 lets a member designed at
   42.5% take anywhere from 27.5% to 57.5%. Its text never takes more than its
   upper bound, and never so much that another member is left less than its
   lower bound. Text shorter than its allotment leaves the difference as
   space, which the column shares between its blocks. A column definition in
   src/regions.ts may override the tolerance. The members move their leading
   together, so the column keeps one rhythm. */
export const columnRules = {
  shareTolerance: 0.15,
};

/* Unused height that the coverage check accepts as rounding to whole lines,
   in lines of the region's own leading. More than this, beyond what the
   geometry makes unavoidable, is listed as copy to compose. */
export const coverageRules = {
  unusedLines: 0.5,
};

export const fillOf = (fit: FitMetrics): number =>
  Math.min(1, fit.mode === "line" ? fit.inline / fit.availableInline : fit.block / fit.availableBlock);

export type Penalty = (fit: FitMetrics) => number;

const cubic = (value: number, { reference, weight }: { reference: number; weight: number }): number => (value / reference) ** 3 * weight;

/** Every term of the score, by name. Add a rule here and it appears in every report. */
export const penalties: Readonly<Record<string, Penalty>> = {
  fill: fit => (1 - fillOf(fit)) * scoringWeights.unusedFill,
  tracking: fit => Math.abs(fit.trackingDelta) * scoringWeights.tracking,
  leading: fit => Math.abs(fit.leading / fit.baseLeading - 1) * scoringWeights.leading,
  meanStretch: fit => fit.spacing ? cubic(fit.spacing.meanStretch, scoringWeights.meanStretch) : 0,
  maxStretch: fit => fit.spacing ? cubic(fit.spacing.maxStretch, scoringWeights.maxStretch) : 0,
  rivers: fit => (fit.spacing?.rivers ?? 0) * scoringWeights.river,
  tightLines: fit => (fit.spacing?.tight ?? 0) * scoringWeights.tightLine,
  hyphens: fit => (fit.spacing?.hyphens ?? 0) * scoringWeights.hyphen,
  shortLines: fit => (fit.spacing?.short ?? 0) * scoringWeights.shortLine,
  linePreference: fit => (fit.lineDistance ?? 0) * scoringWeights.linePreference,
};

/** Why a candidate cannot be shown at all, or null when it can. */
export function infeasibleReason(fit: FitMetrics): string | null {
  if (fit.inline > fit.availableInline + FIT_TOLERANCE) return "overflows the inline size";
  if (fit.block > fit.availableBlock + FIT_TOLERANCE) return "overflows the block size";
  if (fit.spacing && fit.spacing.maxGap > justificationRules.maxGap + 1e-9) return "has a word gap above the limit";
  return null;
}

export interface Score {
  /** Infinity when the candidate is infeasible. */
  total: number;
  terms: Record<string, number>;
}

/* Hard constraints first; only feasible candidates compete on aesthetics.
   Block fill is line-box height, not an assertion that every pixel is ink. */
export function scoreFit(fit: FitMetrics): Score {
  if (infeasibleReason(fit)) return { total: Infinity, terms: {} };
  const terms = Object.fromEntries(Object.entries(penalties).map(([name, penalty]) => [name, penalty(fit)]));
  return { total: Object.values(terms).reduce((sum, value) => sum + value, 0), terms };
}

export type Scored<T extends FitMetrics> = T & { score: number; terms: Record<string, number> };

/** A map from version-group ID to how many prior visits showed it. */
export type SeenCounts = ReadonlyMap<string, number>;

export interface ChooseOptions {
  /** A position in [0, count) among the good fits; the default takes the best, which keeps tests deterministic. */
  pick?: (count: number) => number;
  /** Prior-visit seen counts per version group; when provided, lesser-seen good fits are prioritized. */
  seen?: SeenCounts;
  /** Maximum score distance above the best candidate that still counts as an equally-good fit. */
  margin?: number;
  /** Maximum unused-fill penalty above the best candidate allowed for variety. */
  fillSlack?: number;
}

/** Choose from an already-filtered pool of good fits, prioritizing the candidates
 *  with the lowest mean prior-visit seen count before breaking ties via `pick`. */
export function selectGoodFit<T>(
  good: readonly T[],
  pick: (count: number) => number,
  groupsOf: (candidate: T) => readonly string[],
  seen?: SeenCounts,
): T | null {
  if (!good.length) return null;
  let pool = good;
  if (seen && seen.size > 0) {
    let minSeen = Infinity;
    const avgSeen = good.map(candidate => {
      const groups = groupsOf(candidate);
      if (!groups.length) return 0;
      let sum = 0;
      for (const group of groups) sum += seen.get(baseSourceId(group)) ?? 0;
      const avg = sum / groups.length;
      if (avg < minSeen) minSeen = avg;
      return avg;
    });
    pool = good.filter((_, index) => avgSeen[index]! <= minSeen + 1e-9);
  }
  return pool[clamp(Math.floor(pick(pool.length)), 0, pool.length - 1)] ?? null;
}

/* Keep each source's best typographic variant, then choose among the sources
   whose best is a good fit, prioritizing lesser-seen version groups. */
export function chooseFit<T extends FitMetrics>(
  fits: readonly T[],
  { pick = () => 0, seen, margin = GOOD_FIT_MARGIN, fillSlack = VARIETY_FILL_SLACK }: ChooseOptions = {},
): Scored<T> | null {
  const bestPerSource = new Map<string, Scored<T>>();
  for (const fit of fits) {
    const { total, terms } = scoreFit(fit);
    const current = bestPerSource.get(fit.sourceId);
    if (Number.isFinite(total) && (!current || total < current.score)) bestPerSource.set(fit.sourceId, { ...fit, score: total, terms });
  }
  const good = goodFits([...bestPerSource.values()].sort((a, b) => a.score - b.score), { margin, fillSlack });
  return selectGoodFit(good, pick, candidate => [candidate.sourceGroup ?? candidate.sourceId], seen);
}
