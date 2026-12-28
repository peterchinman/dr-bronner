/* Dynamic modular flow packer, free of the DOM.
   Packs 1..N distinct-group `(title + body)` snippets separated by thin dividers
   into a fixed-height column (such as `outer-left` / `outer-right`) so their
   combined height fills the column cleanly under one shared body leading rhythm. */
import { baseSourceId, sourceGroup } from "./collection.ts";
import {
  clamp,
  coverageRules,
  FIT_TOLERANCE,
  GOOD_FIT_MARGIN,
  goodFits,
  scoreFit,
  scoringWeights,
  selectGoodFit,
  TARGET_FILL,
} from "./fit-rules.ts";
import type { FitProfile, SeenCounts } from "./fit-rules.ts";
import { candidateAt, fitCandidates, setCandidates } from "./fit-search.ts";
import type { Fit, FitInput, SetCandidate } from "./fit-search.ts";
import type { Measurer, TypeStyle } from "./text-measure.ts";

export interface FlowSource {
  readonly id: string;
  readonly group?: string;
  readonly title: string;
  readonly text: string;
}

export interface FlowHeadingSpec {
  readonly style: TypeStyle;
  readonly size: number;
  readonly baseTracking: number;
  readonly baseLeading: number;
  readonly profile: FitProfile;
  readonly language: string;
  /** Outer height of one single-line heading box (line height + vertical padding/border). */
  readonly outerHeight: number;
}

export interface FlowBodySpec {
  readonly style: TypeStyle;
  readonly size: number;
  readonly baseTracking: number;
  readonly baseLeading: number;
  readonly profile: FitProfile;
  readonly optimizeBreaks: boolean;
  readonly language: string;
  /** Vertical padding + border of one body wrapper box. */
  readonly outerEdges: number;
}

export interface FlowInput {
  readonly name: string;
  /** Content width & height of the flow container. */
  readonly inline: number;
  readonly block: number;
  /** CSS `row-gap` between direct flex children (`h`, `body`, `hr`, `h`, `body`, ...). */
  readonly gap: number;
  /** Outer height of one `<hr>` divider separating consecutive modules. */
  readonly dividerHeight: number;
  readonly heading: FlowHeadingSpec;
  readonly body: FlowBodySpec;
  readonly minItems: number;
  readonly maxItems: number;
  /** Optional explicit allowed module counts (overrides `minItems..maxItems`, e.g. `[1, 2, 4, 5]`). */
  readonly itemCounts?: readonly number[];
  readonly sources: readonly FlowSource[];
}

export interface FlowSearchOptions {
  /** Source IDs and/or version groups already shown elsewhere on the page. */
  readonly exclude?: ReadonlySet<string>;
  /** A position in [0, count) among the good fits; omitted takes the best. */
  readonly pick?: (count: number) => number;
  /** Prior-visit seen counts per version group; lesser-seen packs are prioritized. */
  readonly seen?: SeenCounts;
}

export interface FlowPackedItem {
  readonly sourceId: string;
  readonly sourceGroup: string;
  readonly title: string;
  readonly headingFit: Fit;
  readonly bodyFit: Fit;
}

export interface FlowFit {
  readonly name: string;
  readonly items: readonly FlowPackedItem[];
  readonly block: number;
  readonly used: number;
  readonly residual: number;
  readonly fill: number;
  readonly leadingPx: number;
  /** True when all modules are roughly equal in line count (always true for 1 item). */
  readonly balanced: boolean;
  readonly status: "filled" | "underfilled";
  readonly score: number;
  readonly terms: Record<string, number>;
}

/** Maximum allowed line-count spread (`max - min`) for roughly equal-sized modules.
 *  Allows e.g. ±1 line around 4–6 lines, ±2 lines around 9–12 lines, ±3 lines around 16 lines,
 *  while preventing lopsided packs like a 20-line essay paired with a 3-line stub. */
export function maxFlowLineSpread(meanLines: number): number {
  return Math.max(2, Math.round(meanLines * 0.35));
}

/** Exact vertical overhead (headings, body vertical edges, dividers, and flex gaps) for `k` modules.
 *  Direct children layout is `[h1, b1, hr, h2, b2, ...]` -> `3k - 1` children -> `3k - 2` gaps. */
export function flowFixedOverhead(
  k: number,
  headingOuterHeight: number,
  bodyOuterEdges: number,
  dividerHeight: number,
  gap: number,
): number {
  if (k <= 0) return 0;
  return k * (headingOuterHeight + bodyOuterEdges)
    + (k - 1) * dividerHeight
    + (3 * k - 2) * gap;
}

interface MeasuredItem {
  readonly source: FlowSource;
  readonly group: string;
  readonly headingFit: Fit;
  readonly set: SetCandidate;
  readonly lines: number;
  readonly spacingScore: number;
}

const MAX_PER_LINE_COUNT = 5;
const MAX_LINE_TUPLES_PER_K = 80;
const MAX_ASSIGNMENTS_PER_TUPLE = 6;

/** Pack 1..N distinct-group `(title + body)` snippets into a fixed-height column. */
export function fitFlow(
  input: FlowInput,
  measurer: Measurer,
  { exclude = new Set<string>(), pick = () => 0, seen }: FlowSearchOptions = {},
): FlowFit | null {
  const { inline, block, gap, dividerHeight, heading, body } = input;
  const minItems = Math.max(1, input.minItems);
  const maxItems = Math.max(minItems, input.maxItems);
  const allowedCounts = input.itemCounts?.length
    ? [...new Set(input.itemCounts.filter(k => Number.isInteger(k) && k >= 1))].sort((a, b) => a - b)
    : Array.from({ length: maxItems - minItems + 1 }, (_, i) => minItems + i);
  if (inline <= 0 || block <= 0 || !input.sources.length || !allowedCounts.length) return null;
  const smallestCount = allowedCounts[0]!;
  const hasMultiOption = allowedCounts.some(k => k > 1);

  const baseLinePx = body.size * body.baseLeading;
  const lowLinePx = body.size * (body.baseLeading + body.profile.leading[0]);
  const highLinePx = body.size * (body.baseLeading + body.profile.leading[1]);
  if (lowLinePx <= 0 || highLinePx <= 0) return null;

  const maxPossibleTextBudget = block - flowFixedOverhead(smallestCount, heading.outerHeight, body.outerEdges, dividerHeight, gap);
  if (maxPossibleTextBudget < lowLinePx) return null;
  const maxSingleLines = Math.max(1, Math.floor((maxPossibleTextBudget + FIT_TOLERANCE) / lowLinePx));

  // 1. Measure each eligible source's title (must fit 1 line) and body (at role tracking delta = 0).
  const headingBaseInput: Omit<FitInput, "sources"> = {
    name: `${input.name}-heading`,
    mode: "line",
    profile: heading.profile,
    style: heading.style,
    size: heading.size,
    baseTracking: heading.baseTracking,
    baseLeading: heading.baseLeading,
    inline,
    block: heading.size * heading.baseLeading,
    lineBounds: null,
    optimizeBreaks: false,
    language: heading.language,
  };
  const bodyBaseInput: Omit<FitInput, "sources"> = {
    name: `${input.name}-body`,
    mode: "block",
    profile: body.profile,
    style: body.style,
    size: body.size,
    baseTracking: body.baseTracking,
    baseLeading: body.baseLeading,
    inline,
    block: maxPossibleTextBudget,
    lineBounds: null,
    optimizeBreaks: body.optimizeBreaks,
    language: body.language,
  };

  const byLines = new Map<number, MeasuredItem[]>();
  for (const source of input.sources) {
    const title = source.title.trim();
    if (!title || !source.text.trim()) continue;
    const group = sourceGroup(source);
    if (exclude.has(source.id) || exclude.has(group)) continue;

    const hFit = fitCandidates({ ...headingBaseInput, sources: [{ id: source.id, group, text: title }] }, measurer);
    if (!hFit || hFit.lines !== 1 || hFit.inline > inline + FIT_TOLERANCE) continue;

    const bodyFitInput: FitInput = {
      ...bodyBaseInput,
      sources: [{ id: source.id, group, text: source.text }],
    };
    const sets = [...setCandidates(bodyFitInput, measurer, { trackingDeltas: [0] }, maxSingleLines)];
    if (!sets.length) continue;

    // Keep the cleanest feasible line-count setting(s) for this source.
    for (const set of sets) {
      if (set.metrics.lines <= 0 || set.metrics.lines > maxSingleLines) continue;
      const cand = candidateAt(bodyFitInput, set, baseLinePx, set.metrics.lines * baseLinePx);
      const scored = scoreFit({ ...cand, availableBlock: cand.block });
      if (!Number.isFinite(scored.total)) continue;
      const spacingScore = scored.total - (scored.terms.fill ?? 0) - (scored.terms.leading ?? 0);
      const list = byLines.get(set.metrics.lines) ?? [];
      list.push({ source, group, headingFit: hFit, set, lines: set.metrics.lines, spacingScore });
      byLines.set(set.metrics.lines, list);
    }
  }

  if (!byLines.size) return null;

  // Keep up to MAX_PER_LINE_COUNT best-scoring distinct-group items per line count,
  // prioritizing lesser-seen items among those within GOOD_FIT_MARGIN of the bucket's best.
  const seenOf = (group: string): number => seen?.get(baseSourceId(group)) ?? 0;
  const lineCounts = [...byLines.keys()].sort((a, b) => a - b);
  for (const count of lineCounts) {
    const items = byLines.get(count)!;
    const bestSpacing = Math.min(...items.map(item => item.spacingScore));
    const sorted = items.sort((a, b) => {
      if (seen && seen.size > 0) {
        const aGood = a.spacingScore - bestSpacing <= GOOD_FIT_MARGIN;
        const bGood = b.spacingScore - bestSpacing <= GOOD_FIT_MARGIN;
        if (aGood !== bGood) return aGood ? -1 : 1;
        if (aGood && bGood) {
          const seenDiff = seenOf(a.group) - seenOf(b.group);
          if (seenDiff !== 0) return seenDiff;
        }
      }
      return a.spacingScore - b.spacingScore || a.source.id.localeCompare(b.source.id);
    });
    const pruned: MeasuredItem[] = [];
    const seenGroups = new Set<string>();
    for (const item of sorted) {
      if (seenGroups.has(item.group)) continue;
      seenGroups.add(item.group);
      pruned.push(item);
      if (pruned.length >= MAX_PER_LINE_COUNT) break;
    }
    byLines.set(count, pruned);
  }

  const minAvailLine = lineCounts[0]!;
  const maxAvailLine = lineCounts[lineCounts.length - 1]!;
  const allowancePx = coverageRules.unusedLines * baseLinePx;

  const candidatesByKey = new Map<string, FlowFit>();

  const buildFlowFit = (picked: readonly MeasuredItem[], textBudget: number, fixedOverhead: number): FlowFit | null => {
    const totalLines = picked.reduce((sum, item) => sum + item.lines, 0);
    if (totalLines * lowLinePx > textBudget + FIT_TOLERANCE) return null;
    // Reserve 0.5px of subpixel margin across k flex children so integer-rounded
    // scrollHeight never exceeds clientHeight when filling 100% of the column.
    const rawLeading = clamp(Math.max(0, textBudget - 0.5) / totalLines, lowLinePx, highLinePx);
    const leadingPx = Math.floor(rawLeading * 64) / 64;
    const totalBodyPx = totalLines * leadingPx;
    if (totalBodyPx > textBudget + FIT_TOLERANCE) return null;

    const used = fixedOverhead + totalBodyPx;
    const residual = Math.max(0, block - used);
    const fill = Math.min(1, used / block);
    const leadingPenalty = Math.abs(leadingPx / body.size - body.baseLeading) * scoringWeights.leading;
    const avgSpacing = picked.reduce((sum, item) => sum + item.spacingScore, 0) / picked.length;
    const avgHeadingTrack = picked.reduce((sum, item) => sum + (item.headingFit.terms.tracking ?? 0), 0) / picked.length;
    const fillPenalty = (1 - fill) * scoringWeights.unusedFill;

    const minL = Math.min(...picked.map(item => item.lines));
    const maxL = Math.max(...picked.map(item => item.lines));
    const meanL = totalLines / picked.length;
    const spread = maxL - minL;
    const allowedSpread = maxFlowLineSpread(meanL);
    const balanced = picked.length < 2 || spread <= allowedSpread;
    // Gently prefer equal-sized modules inside the allowed band; heavily penalize
    // any last-resort unbalanced fallback so balanced packs always win when available.
    const balancePenalty = picked.length >= 2 && meanL > 0
      ? (spread / meanL) * 8 + (balanced ? 0 : 120 + (spread - allowedSpread) * 10)
      : 0;
    // When splitting into multiple sections is allowed, prefer 2+ balanced sections
    // over a single monolithic passage whenever a multi-section pack fills cleanly.
    const singlePenalty = picked.length === 1 && hasMultiOption ? 4 : 0;

    const terms: Record<string, number> = {
      fill: fillPenalty,
      leading: leadingPenalty,
      spacing: avgSpacing,
      ...(balancePenalty > 0 ? { balance: balancePenalty } : {}),
      ...(singlePenalty > 0 ? { single: singlePenalty } : {}),
      ...(avgHeadingTrack > 0 ? { heading: avgHeadingTrack } : {}),
    };
    const score = fillPenalty + leadingPenalty + avgSpacing + balancePenalty + singlePenalty + avgHeadingTrack;

    const items: FlowPackedItem[] = picked.map(item => {
      const ownBlock = item.lines * leadingPx;
      const bodyInput: FitInput = {
        ...bodyBaseInput,
        block: ownBlock,
        sources: [{ id: item.source.id, group: item.group, text: item.source.text }],
      };
      const cand = candidateAt(bodyInput, item.set, leadingPx, ownBlock);
      const scored = scoreFit({ ...cand, availableBlock: ownBlock });
      const bodyFit: Fit = {
        ...cand,
        availableBlock: ownBlock,
        score: scored.total,
        terms: scored.terms,
        fill: 1,
        status: "filled",
        lineBounds: null,
        ownBlock,
      };
      return {
        sourceId: item.source.id,
        sourceGroup: item.group,
        title: item.source.title,
        headingFit: item.headingFit,
        bodyFit,
      };
    });

    return {
      name: input.name,
      items,
      block,
      used,
      residual,
      fill,
      leadingPx,
      balanced,
      status: fill >= TARGET_FILL && residual <= allowancePx + FIT_TOLERANCE ? "filled" : "underfilled",
      score,
      terms,
    };
  };

  // 2. Search across variable module counts k in [minItems..maxItems].
  //    First pass enforces roughly equal-sized modules (max - min <= maxFlowLineSpread(mean))
  //    so balanced packs are discovered immediately without being crowded out by lopsided tuples.
  //    If no balanced pack exists across any k, run a relaxed last-resort pass.
  const runSearchPass = (requireBalanced: boolean): void => {
    for (const k of allowedCounts) {
      const fixedOverhead = flowFixedOverhead(k, heading.outerHeight, body.outerEdges, dividerHeight, gap);
      const textBudget = block - fixedOverhead;
      if (textBudget < k * lowLinePx) break;

      const maxTotalLines = Math.floor((textBudget + FIT_TOLERANCE) / lowLinePx);
      if (maxTotalLines < k * minAvailLine) continue;

      const idealMinLines = Math.max(k * minAvailLine, Math.ceil((textBudget - allowancePx) / highLinePx));
      const idealMaxLines = maxTotalLines;
      const naturalTotal = textBudget / baseLinePx;

      // Narrow the line-count search domain around the per-module target when balanced.
      const spreadCap = maxFlowLineSpread(naturalTotal / k);
      const minLcForK = requireBalanced && k >= 2
        ? Math.max(minAvailLine, Math.floor(idealMinLines / k - spreadCap))
        : minAvailLine;
      const maxLcForK = requireBalanced && k >= 2
        ? Math.min(maxAvailLine, Math.ceil(idealMaxLines / k + spreadCap))
        : maxAvailLine;
      const scopedCounts = requireBalanced && k >= 2
        ? lineCounts.filter(lc => lc >= minLcForK && lc <= maxLcForK)
        : lineCounts;
      if (!scopedCounts.length) continue;
      const maxScopedLc = scopedCounts[scopedCounts.length - 1]!;

      const idealTuples: { tuple: number[]; total: number; spread: number; distToNatural: number }[] = [];
      const fallbackTuples: { tuple: number[]; total: number; spread: number; distToNatural: number }[] = [];
      const current: number[] = [];

      const searchTuples = (startIdx: number, remaining: number, sumSoFar: number): void => {
        if (remaining === 0) {
          const spread = current[k - 1]! - current[0]!;
          if (requireBalanced && k >= 2 && spread > maxFlowLineSpread(sumSoFar / k)) return;
          const distToNatural = Math.abs(sumSoFar - naturalTotal);
          if (sumSoFar >= idealMinLines) {
            idealTuples.push({ tuple: [...current], total: sumSoFar, spread, distToNatural });
          } else if (fallbackTuples.length < MAX_LINE_TUPLES_PER_K) {
            fallbackTuples.push({ tuple: [...current], total: sumSoFar, spread, distToNatural });
          }
          return;
        }
        const minNeeded = idealTuples.length >= MAX_LINE_TUPLES_PER_K ? idealMinLines : 0;
        if (sumSoFar + remaining * maxScopedLc < minNeeded) return;

        const firstLc = current.length > 0 ? current[0]! : null;
        for (let i = startIdx; i < scopedCounts.length; i++) {
          const lc = scopedCounts[i]!;
          if (sumSoFar + lc + (remaining - 1) * lc > idealMaxLines) break;
          // Early balance prune: since tuples are non-decreasing, max possible mean
          // from here cannot exceed (sumSoFar + remaining * maxScopedLc) / k.
          if (requireBalanced && firstLc !== null) {
            const upperMean = (sumSoFar + lc + (remaining - 1) * maxScopedLc) / k;
            if (lc - firstLc > maxFlowLineSpread(upperMean)) break;
          }
          current.push(lc);
          searchTuples(i, remaining - 1, sumSoFar + lc);
          current.pop();
          if (idealTuples.length >= MAX_LINE_TUPLES_PER_K * 3) return;
        }
      };

      searchTuples(0, k, 0);

      const chosenTuples = idealTuples.length
        ? idealTuples
          .sort((a, b) => (a.distToNatural + a.spread * 0.4) - (b.distToNatural + b.spread * 0.4))
          .slice(0, MAX_LINE_TUPLES_PER_K)
        : fallbackTuples
          .sort((a, b) => b.total - a.total || a.spread - b.spread || a.distToNatural - b.distToNatural)
          .slice(0, 20);

      for (const { tuple } of chosenTuples) {
        let emitted = 0;
        const picked: MeasuredItem[] = [];
        const usedGroups = new Set<string>();

        const assignItems = (idx: number, minChoiceIdx: number): void => {
          if (emitted >= MAX_ASSIGNMENTS_PER_TUPLE) return;
          if (idx === tuple.length) {
            const flowFit = buildFlowFit(picked, textBudget, fixedOverhead);
            if (!flowFit) return;
            const key = [...picked.map(p => p.source.id)].sort().join("\u0000");
            const existing = candidatesByKey.get(key);
            if (!existing || flowFit.score < existing.score) {
              candidatesByKey.set(key, flowFit);
            }
            emitted++;
            return;
          }
          const lc = tuple[idx]!;
          const options = byLines.get(lc)!;
          const startOption = idx > 0 && tuple[idx - 1] === lc ? minChoiceIdx : 0;
          for (let o = startOption; o < options.length; o++) {
            const item = options[o]!;
            if (usedGroups.has(item.group)) continue;
            usedGroups.add(item.group);
            picked.push(item);
            assignItems(idx + 1, o + 1);
            picked.pop();
            usedGroups.delete(item.group);
            if (emitted >= MAX_ASSIGNMENTS_PER_TUPLE) return;
          }
        };

        assignItems(0, 0);
      }
    }
  };

  runSearchPass(true);
  if (!candidatesByKey.size) runSearchPass(false);

  if (!candidatesByKey.size) return null;
  const ranked = [...candidatesByKey.values()].sort((a, b) => a.score - b.score);
  const good = goodFits(ranked);
  return selectGoodFit(good, pick, choice => choice.items.map(item => item.sourceGroup), seen);
}
