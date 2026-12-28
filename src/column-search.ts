/* Regions stacked in one column share its height. Instead of filling fixed
   tracks one by one, the column chooses every member's lines together so
   their text fills the column, then each member takes the height of its own
   lines and the space whole lines cannot fill is shared between the blocks.

   Two editorial rules bound the choice. Each member's text keeps within the
   share tolerance of its designed share of the column (columnRules in
   fit-rules.ts, or the column's own override), so a column cannot hand one
   region the whole height. All members move their leading by the same
   factor, inside every member's profile, so the column keeps one rhythm. */
import { sourceGroup } from "./collection.ts";
import { clamp, columnRules, FIT_TOLERANCE, goodFits, scoreFit, scoringWeights, selectGoodFit, TARGET_FILL } from "./fit-rules.ts";
import type { SeenCounts } from "./fit-rules.ts";
import type { LineBounds } from "./fit-geometry.ts";
import { blockTrackingDeltas, candidateAt, setCandidates } from "./fit-search.ts";
import type { Fit, FitInput, SetCandidate } from "./fit-search.ts";
import type { Measurer } from "./text-measure.ts";

export interface ColumnMember {
  input: FitInput;
  /** The member's designed share of the column's text height; a column's shares sum to 1. */
  share: number;
}

export interface ColumnInput {
  name: string;
  /** The height the members' text may use: the column minus its gaps and the members' padding. */
  height: number;
  members: readonly ColumnMember[];
  /** How far each member's share may move from its designed share. */
  shareTolerance?: number;
}

export interface ColumnSearchOptions {
  /** Sources shown by other regions. */
  exclude?: ReadonlySet<string>;
  /** Members whose passage the reader has selected, by region name, keep it. */
  pinned?: ReadonlyMap<string, string>;
  /** A position in [0, count) among the good fits; omitted means the best. */
  pick?: (count: number) => number;
  /** Prior-visit seen counts per version group; lesser-seen good fits are prioritized. */
  seen?: SeenCounts;
}

export interface ColumnFit {
  name: string;
  height: number;
  /** Text height the members use, and what is left for the gaps between them. */
  used: number;
  residual: number;
  /** The leading factor every member shares, relative to its role's line-height. */
  leadingFactor: number;
  /** Each member's share of the column height, in member order. */
  shares: number[];
  score: number;
  /** Column-level penalties; each member's own terms are on its fit. */
  terms: Record<string, number>;
  members: Fit[];
}

/** Candidates kept per member and line count: enough for distinct sources and for variety. */
const CANDIDATES_PER_COUNT = 4;

interface Bounds {
  /** Text height the member must leave room for, and the most it may take. */
  low: number;
  high: number;
}

/** The leading factor range every member's profile allows. */
export function leadingFactorRange(members: readonly ColumnMember[]): [number, number] {
  let low = 0;
  let high = Infinity;
  for (const { input } of members) {
    low = Math.max(low, (input.baseLeading + input.profile.leading[0]) / input.baseLeading);
    high = Math.min(high, (input.baseLeading + input.profile.leading[1]) / input.baseLeading);
  }
  return [low, high];
}

export function shareBounds(column: ColumnInput): Bounds[] {
  const tolerance = column.shareTolerance ?? columnRules.shareTolerance;
  return column.members.map(({ share }) => ({
    low: Math.max(0, share - tolerance) * column.height,
    high: Math.min(1, share + tolerance) * column.height,
  }));
}

/* The fullest leading factor for a choice of line counts, or null when the
   counts cannot share the column. Every member's text stays under its upper
   share bound, and the column must still have room for each member's lower
   bound, so a short member keeps its share as space rather than giving it
   away. More leading only adds fill, so the factor is the largest allowed. */
export function columnFactor(column: ColumnInput, lines: readonly number[], bounds = shareBounds(column)): number | null {
  const [low, high] = leadingFactorRange(column.members);
  const unit = column.members.map(({ input }, index) => lines[index]! * input.size * input.baseLeading);
  let factor = Math.min(high, ...unit.map((height, index) => bounds[index]!.high / height));
  if (factor < low - 1e-9) return null;
  const needed = (f: number): number => unit.reduce((sum, height, index) => sum + Math.max(height * f, bounds[index]!.low), 0);
  if (needed(factor) > column.height + 1e-6) {
    if (needed(low) > column.height + 1e-6) return null;
    let under = low;
    let over = factor;
    for (let step = 0; step < 50; step++) {
      const middle = (under + over) / 2;
      if (needed(middle) <= column.height) under = middle;
      else over = middle;
    }
    factor = under;
  }
  return factor;
}

/** The most lines a member could hold at its upper share bound and the tightest shared leading. */
export function maxMemberLines(member: ColumnMember, bound: Bounds, low: number): number {
  return Math.max(1, Math.floor((bound.high + 0.1) / (member.input.size * member.input.baseLeading * low)));
}

/** A set candidate's own quality, independent of where it sits: tracking and spacing. */
function setScore(input: FitInput, set: SetCandidate): number {
  const leading = input.size * input.baseLeading;
  return scoreFit(candidateAt(input, set, leading, set.metrics.lines * Math.floor(leading * 64) / 64)).total;
}

export function fitColumn(column: ColumnInput, measurer: Measurer, { exclude = new Set<string>(), pinned = new Map(), pick = () => 0, seen }: ColumnSearchOptions = {}): ColumnFit | null {
  const { members, height } = column;
  if (height <= 0 || !members.length) return null;
  const bounds = shareBounds(column);
  const [lowFactor] = leadingFactorRange(members);
  // Each member's best set candidates for every line count it can reach.
  const groups = members.map((member, index) => {
    const byLines = new Map<number, { set: SetCandidate; score: number }[]>();
    const only = pinned.get(member.input.name) ?? null;
    for (const set of setCandidates(member.input, measurer, { exclude, only }, maxMemberLines(member, bounds[index]!, lowFactor))) {
      const list = byLines.get(set.metrics.lines) ?? [];
      list.push({ set, score: setScore(member.input, set) });
      byLines.set(set.metrics.lines, list);
    }
    for (const [lines, list] of byLines) byLines.set(lines, list.sort((a, b) => a.score - b.score).slice(0, CANDIDATES_PER_COUNT));
    return byLines;
  });
  if (groups.some(group => !group.size)) return null;

  type Choice = { fit: ColumnFit; key: string };
  const best = new Map<string, Choice>();
  const counts = groups.map(group => [...group.keys()]);
  const tuple: number[] = [];
  const visitCounts = (index: number): void => {
    if (index < members.length) {
      for (const lines of counts[index]!) {
        tuple[index] = lines;
        visitCounts(index + 1);
      }
      return;
    }
    const factor = columnFactor(column, tuple, bounds);
    if (factor === null) return;
    const lines = [...tuple];
    const chosen: { set: SetCandidate; score: number }[] = [];
    const visitSets = (member: number): void => {
      if (member < members.length) {
        for (const option of groups[member]!.get(lines[member]!)!) {
          // A text (and any length version in its group) appears in at most one region.
          if (chosen.slice(0, member).some(other => sourceGroup(other.set.source) === sourceGroup(option.set.source))) continue;
          chosen[member] = option;
          visitSets(member + 1);
        }
        chosen.length = member;
        return;
      }
      const fits = members.map(({ input }, index) => {
        const leading = input.size * input.baseLeading * factor;
        const candidate = candidateAt(input, chosen[index]!.set, leading, 0);
        const scored = scoreFit({ ...candidate, availableBlock: candidate.block });
        return { ...candidate, availableBlock: candidate.block, score: scored.total, terms: scored.terms };
      });
      const used = fits.reduce((sum, fit) => sum + fit.block, 0);
      const shares = fits.map(fit => fit.block / height);
      const terms = {
        fill: (1 - Math.min(1, used / height)) * scoringWeights.unusedFill,
        share: shares.reduce((sum, share, index) => sum + Math.abs(share - members[index]!.share), 0) * scoringWeights.share,
      };
      const score = fits.reduce((sum, fit) => sum + fit.score, 0) + terms.fill + terms.share;
      const key = fits.map(fit => fit.sourceId).join("\u0000");
      const current = best.get(key);
      if (current && current.fit.score <= score) return;
      const fill = Math.min(1, used / height);
      best.set(key, { key, fit: {
        name: column.name, height, used, residual: Math.max(0, height - used), leadingFactor: factor, shares, score, terms,
        members: fits.map(fit => ({ ...fit, fill, status: fill >= TARGET_FILL ? "filled" : "underfilled", lineBounds: null, ownBlock: fit.block })),
      } });
    };
    visitSets(0);
  };
  visitCounts(0);

  const good = goodFits([...best.values()].map(choice => choice.fit).sort((a, b) => a.score - b.score));
  return selectGoodFit(good, pick, choice => choice.members.map(member => member.sourceGroup), seen);
}

export interface IntrinsicMember {
  input: FitInput;
  /** Desired line-count bounds [min, max]. */
  lines: LineBounds;
  /** Preferred line count inside [min, max]; defaults to lines.max. */
  targetLines?: number;
}

export interface IntrinsicStackInput {
  name: string;
  /** Maximum total text height allowed for all members combined (e.g. viewport canvas budget). */
  maxHeight: number;
  members: readonly IntrinsicMember[];
}

export interface IntrinsicStackFit {
  name: string;
  /** Total text height used by all members; the container wraps them tightly (zero residual). */
  used: number;
  maxHeight: number;
  score: number;
  terms: Record<string, number>;
  members: Fit[];
}

const TARGET_LINE_WEIGHT = 4;
const UNDER_MIN_LINE_WEIGHT = 25;

/* Fit an intrinsic stack of regions that drive their parent container's height
   (such as `topics` + `features` inside the center white panel). Each member
   takes the exact height of its chosen lines at its role's natural leading, so
   the stack leaves ZERO dead residual whitespace while staying within the
   viewport's height budget. */
export function fitIntrinsicStack(
  stack: IntrinsicStackInput,
  measurer: Measurer,
  { exclude = new Set<string>(), pinned = new Map(), pick = () => 0, seen }: ColumnSearchOptions = {},
): IntrinsicStackFit | null {
  const { members, maxHeight } = stack;
  if (maxHeight <= 0 || !members.length) return null;

  const leadingPx = members.map(({ input }) => Math.floor(input.size * input.baseLeading * 64) / 64);
  const groups = members.map((member, index) => {
    const byLines = new Map<number, { set: SetCandidate; score: number }[]>();
    const only = pinned.get(member.input.name) ?? null;
    const maxReachable = Math.max(1, Math.min(member.lines.max, Math.floor((maxHeight + FIT_TOLERANCE) / leadingPx[index]!)));
    const record = (set: SetCandidate): void => {
      const list = byLines.get(set.metrics.lines) ?? [];
      list.push({ set, score: setScore(member.input, set) });
      byLines.set(set.metrics.lines, list);
    };
    // Coarse pass: evaluate role tracking (delta = 0) across eligible sources first.
    for (const set of setCandidates(member.input, measurer, { exclude, only, trackingDeltas: [0] }, maxReachable)) {
      record(set);
    }
    // Fine pass: expand remaining tracking deltas only for the top sources per line count
    // (or all eligible sources if coarse pass found nothing inside maxReachable).
    const extraDeltas = blockTrackingDeltas(member.input.profile).filter(d => Math.abs(d) > 1e-6);
    if (extraDeltas.length) {
      if (byLines.size) {
        const finalistIds = new Set<string>();
        for (const [lines, list] of byLines) {
          list.sort((a, b) => a.score - b.score);
          byLines.set(lines, list.slice(0, CANDIDATES_PER_COUNT));
          for (const entry of list.slice(0, CANDIDATES_PER_COUNT)) finalistIds.add(entry.set.source.id);
        }
        const narrowedInput = { ...member.input, sources: member.input.sources.filter(s => finalistIds.has(s.id)) };
        for (const set of setCandidates(narrowedInput, measurer, { exclude, only, trackingDeltas: extraDeltas }, maxReachable)) {
          record(set);
        }
      } else {
        for (const set of setCandidates(member.input, measurer, { exclude, only, trackingDeltas: extraDeltas }, maxReachable)) {
          record(set);
        }
      }
    }
    for (const [lines, list] of byLines) {
      byLines.set(lines, list.sort((a, b) => a.score - b.score).slice(0, CANDIDATES_PER_COUNT));
    }
    return byLines;
  });
  if (groups.some(group => !group.size)) return null;

  const counts = groups.map(group => [...group.keys()].sort((a, b) => a - b));
  // Collect all line-count tuples that fit within maxHeight; prefer tuples meeting every member's min.
  const withinBudget: number[][] = [];
  const meetsMin: number[][] = [];
  const tuple: number[] = [];
  const collectTuples = (index: number, usedHeight: number, allMin: boolean): void => {
    if (index === members.length) {
      if (usedHeight <= maxHeight + FIT_TOLERANCE) {
        const copy = [...tuple];
        withinBudget.push(copy);
        if (allMin) meetsMin.push(copy);
      }
      return;
    }
    for (const lines of counts[index]!) {
      tuple[index] = lines;
      collectTuples(index + 1, usedHeight + lines * leadingPx[index]!, allMin && lines >= members[index]!.lines.min);
    }
  };
  collectTuples(0, 0, true);

  // If members declare strictly increasing targets (e.g. topics < features),
  // prefer tuples that preserve that bottom-heavier hierarchy even on tight viewports.
  const prefersIncreasing = members.length > 1 && members.every((member, index) => {
    if (index === 0) return true;
    const prev = members[index - 1]!.targetLines ?? members[index - 1]!.lines.max;
    const curr = member.targetLines ?? member.lines.max;
    return curr > prev;
  });
  const keepHierarchy = (list: number[][]): number[][] => {
    if (!prefersIncreasing) return list;
    const ordered = list.filter(t => t.every((count, index) => index === 0 || count > t[index - 1]!));
    return ordered.length ? ordered : list;
  };

  // If even the shortest combination exceeds maxHeight (extreme tiny viewport), pick the shortest tuple.
  const candidateTuples = meetsMin.length ? keepHierarchy(meetsMin)
    : withinBudget.length ? keepHierarchy(withinBudget)
      : [counts.map(list => list[0]!)];

  type Choice = { fit: IntrinsicStackFit; key: string };
  const best = new Map<string, Choice>();

  for (const lines of candidateTuples) {
    const chosen: { set: SetCandidate; score: number }[] = [];
    const visitSets = (memberIndex: number): void => {
      if (memberIndex < members.length) {
        for (const option of groups[memberIndex]!.get(lines[memberIndex]!)!) {
          if (chosen.slice(0, memberIndex).some(other => sourceGroup(other.set.source) === sourceGroup(option.set.source))) continue;
          chosen[memberIndex] = option;
          visitSets(memberIndex + 1);
        }
        chosen.length = memberIndex;
        return;
      }
      const fits: Fit[] = members.map((member, index) => {
        const { input } = member;
        const ownBlock = lines[index]! * leadingPx[index]!;
        const candidate = candidateAt(input, chosen[index]!.set, leadingPx[index]!, ownBlock);
        const scored = scoreFit(candidate);
        const underMin = lines[index]! < member.lines.min;
        const fill = underMin ? lines[index]! / member.lines.min : 1;
        return {
          ...candidate,
          score: scored.total,
          terms: scored.terms,
          fill,
          status: fill >= TARGET_FILL ? "filled" : "underfilled",
          lineBounds: member.lines,
          ownBlock,
        };
      });
      const used = fits.reduce((sum, fit) => sum + fit.block, 0);
      const targetPenalty = members.reduce((sum, member, index) => {
        const target = member.targetLines ?? member.lines.max;
        return sum + Math.abs(lines[index]! - target) * TARGET_LINE_WEIGHT;
      }, 0);
      const underMinPenalty = members.reduce((sum, member, index) =>
        sum + Math.max(0, member.lines.min - lines[index]!) * UNDER_MIN_LINE_WEIGHT, 0);
      const terms = { target: targetPenalty, ...(underMinPenalty > 0 ? { underMin: underMinPenalty } : {}) };
      const score = fits.reduce((sum, fit) => sum + fit.score, 0) + targetPenalty + underMinPenalty;
      const key = fits.map(fit => fit.sourceId).join("\u0000");
      const current = best.get(key);
      if (current && current.fit.score <= score) return;
      best.set(key, {
        key,
        fit: { name: stack.name, used, maxHeight, score, terms, members: fits },
      });
    };
    visitSets(0);
  }

  const good = goodFits([...best.values()].map(choice => choice.fit).sort((a, b) => a.score - b.score));
  return selectGoodFit(good, pick, choice => choice.members.map(member => member.sourceGroup), seen);
}
