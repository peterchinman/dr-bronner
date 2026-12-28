/* Pure, DOM-free coverage audit and live draft-evaluation engine.

   Operates exclusively on plain `RegionGeometrySnapshot` records, the
   declarative `SiteSpec`, the compiled `Collection`, and any `Measurer`
   (real browser Pretext or Node synthetic measurer), so the exact same
   audit and live drafting logic runs in Studio, CLI, and unit tests. */
import { baseSourceId, expandListSources, sourceDestinations, sourceGroup, sourceText } from "./collection.ts";
import type { Collection } from "./collection.ts";
import { coverageRules, FIT_TOLERANCE, fitProfiles, TARGET_FILL } from "./fit-rules.ts";
import type { FitProfileName } from "./fit-rules.ts";
import { fitCandidates, maxLinesFor } from "./fit-search.ts";
import type { FitInput, FitLineBounds, FitSource } from "./fit-search.ts";
import { fitFlow } from "./flow-search.ts";
import type { FlowBodySpec, FlowHeadingSpec, FlowSource } from "./flow-search.ts";
import {
  auditViewportsForSpec,
  describeSiteCatalog,
  regionPhase,
  structureAreaMap,
} from "./layout-spec.ts";
import type {
  AuditViewport,
  FitPhase,
  Orientation,
  PairedModule,
  RegionMode,
  SiteSpec,
} from "./layout-spec.ts";
import type { Measurer, TextLayout, TypeStyle } from "./text-measure.ts";

// --- Snapshot & Audit Data Types --------------------------------------------

export interface RegionGeometrySnapshot {
  readonly recipe: string;
  readonly viewport: readonly [number, number];
  readonly region: string;
  readonly area: string | null;
  readonly tags: readonly string[];
  readonly mode: RegionMode;
  readonly flexibleWidth: boolean;
  readonly trackToFill: boolean;
  readonly style: TypeStyle;
  readonly size: number;
  readonly baseTracking: number;
  readonly baseLeading: number;
  readonly inline: number;
  readonly block: number;
  readonly lineBounds: FitLineBounds | null;
  readonly optimizeBreaks: boolean;
  readonly language: string;
  readonly profileName: FitProfileName;
  readonly orientation?: Orientation;
  readonly ribbon?: { readonly viewBoxWidth: number; readonly inset: number };
}

export interface FlowGeometrySnapshot {
  readonly recipe: string;
  readonly viewport: readonly [number, number];
  readonly flow: string;
  readonly area: string;
  readonly tags: readonly string[];
  readonly inline: number;
  readonly block: number;
  readonly gap: number;
  readonly dividerHeight: number;
  readonly heading: FlowHeadingSpec;
  readonly body: FlowBodySpec;
  readonly minItems: number;
  readonly maxItems: number;
  readonly itemCounts?: readonly number[];
}

export type SlotAuditStatus = "covered" | "underfilled" | "no-fit";

export interface SlotAuditResult {
  readonly snapshot: RegionGeometrySnapshot;
  readonly status: SlotAuditStatus;
  readonly assignedSourceId: string | null;
  readonly assignedSourceIds?: readonly string[];
  readonly assignedSourceGroup?: string | null;
  readonly assignedSourceGroups?: readonly string[];
  readonly fill: number;
  readonly lines: number;
  readonly targetLines: number | null;
  readonly estimatedTargetChars: readonly [number, number];
  readonly unusedPx: number;
  readonly unavoidablePx: number;
  readonly reason: string;
}

export interface LengthBucketSampleSlot {
  readonly recipe: string;
  readonly viewport: readonly [number, number];
  readonly region: string;
  readonly inline: number;
  readonly block: number;
  readonly status: SlotAuditStatus;
}

export interface LengthBucket {
  readonly id: string;
  readonly tag: string;
  readonly regionNames: readonly string[];
  readonly minChars: number;
  readonly maxChars: number;
  readonly targetLines: readonly [number, number] | null;
  readonly flexibleWidth: boolean;
  readonly neededCount: number;
  readonly coveredCount: number;
  readonly outstandingCount: number;
  readonly sampleSlots: readonly LengthBucketSampleSlot[];
  /** Every uncovered slot key (`recipe@WxH:region`) belonging to this bucket. */
  readonly slotKeys: readonly string[];
}

export interface BucketSuggestion {
  readonly sourceId: string;
  readonly sourceGroup: string;
  readonly chars: number;
  readonly currentTags: readonly string[];
  readonly title?: string;
  readonly closesBucketSlots: number;
  readonly closesPoolSlots: number;
}

export interface PoolExistingSource {
  readonly id: string;
  readonly group: string;
  readonly chars: number;
  readonly usedInSlots: number;
  readonly recipes: readonly string[];
}

export interface PoolAudit {
  readonly tag: string;
  readonly regions: readonly string[];
  readonly maxSimultaneous: number;
  readonly flexibleWidth: boolean;
  readonly totalSlots: number;
  readonly coveredSlots: number;
  readonly existingSources: readonly PoolExistingSource[];
  readonly buckets: readonly LengthBucket[];
}

export interface SiteAuditReport {
  readonly generatedAt: string;
  readonly viewports: readonly AuditViewport[];
  readonly totalSlots: number;
  readonly coveredSlots: number;
  readonly pools: readonly PoolAudit[];
  readonly slots: readonly SlotAuditResult[];
  readonly pairs: readonly PairedModule[];
}

export interface DraftInput {
  readonly text: string;
  /** Optional paired heading title (front-matter `title:`) for titled wing modules. */
  readonly title?: string;
  /** Optional version group key (front-matter `group:`) linking length variants of the same text. */
  readonly group?: string;
  readonly tags: readonly string[];
  readonly id?: string;
  readonly destinations?: readonly string[];
}

export type DraftSlotStatus = "fills-gap" | "fits" | "underfilled" | "too-long" | "spacing-issue" | "needs-title";

export interface DraftSlotEvaluation {
  readonly recipe: string;
  readonly viewport: readonly [number, number];
  readonly region: string;
  readonly status: DraftSlotStatus;
  readonly fill: number;
  readonly lines: number;
  readonly targetLines: number | null;
  readonly charDelta: number;
  readonly wordDelta: number;
  readonly advice: string;
  readonly layout?: TextLayout;
}

export interface DraftEvaluation {
  readonly chars: number;
  readonly words: number;
  readonly slots: readonly DraftSlotEvaluation[];
  readonly fillsGapCount: number;
  readonly fitsCount: number;
  readonly tooLongCount: number;
  readonly underfilledCount: number;
  readonly spacingIssueCount: number;
  readonly needsTitleCount: number;
  readonly bestGapBucketId: string | null;
  readonly guidance: string;
}

export interface ExtractSnapshotMeta {
  readonly spec: SiteSpec;
  readonly recipe: string;
  readonly viewport: readonly [number, number];
  readonly area?: string | null;
  readonly orientation?: Orientation;
  readonly ribbon?: { readonly viewBoxWidth: number; readonly inset: number };
}

// --- Snapshot Helpers -------------------------------------------------------

const PROBE_TEXT = "THE QUICK BROWN FOX JUMPS OVER LAZY DOGS 0123456789";

const round1 = (value: number): number => Number(value.toFixed(1));
const round3 = (value: number): number => Number(value.toFixed(3));
const visibleLength = (text: string): number => text.replaceAll("\u00AD", "").length;
const viewportKey = (recipe: string, viewport: readonly [number, number]): string => `${recipe}@${viewport[0]}x${viewport[1]}`;
const slotKey = (recipe: string, viewport: readonly [number, number], region: string): string =>
  `${recipe}@${viewport[0]}x${viewport[1]}:${region}`;

const plural = (count: number, singular: string, pluralForm = `${singular}s`): string =>
  count === 1 ? singular : pluralForm;

/** Strip `[text]{#id}` destination markup and normalize collapsible ASCII whitespace
 *  (matching HTML `white-space: normal` & Pretext) while preserving soft hyphens. */
function stripDestinationMarkup(text: string): string {
  return text
    .replace(/\[([^[\]]*)\]\{#([\w-]+)\}/g, "$1")
    .replace(/[ \t\r\n]+/g, " ");
}

/** Build a plain, serializable `RegionGeometrySnapshot` from a region's `FitInput` and `SiteSpec` metadata. */
export function extractSnapshotFromRegion(
  region: string | { readonly name: string },
  input: FitInput,
  meta: ExtractSnapshotMeta,
): RegionGeometrySnapshot {
  const regionName = typeof region === "string" ? region : region.name;
  const def = meta.spec.regions[regionName];
  const area = meta.area !== undefined
    ? meta.area
    : (structureAreaMap(meta.spec).regionArea.get(regionName) ?? def?.area ?? null);
  const recipeSpec = meta.spec.recipes.find(item => item.name === meta.recipe);
  const override = recipeSpec?.overrides?.[regionName];
  const mode: RegionMode = def?.mode ?? input.mode;
  const profileName: FitProfileName = def?.profile ?? (mode === "ribbon" ? "label" : "body");
  const orientation = meta.orientation ?? override?.orientation ?? def?.orientation;

  let lineBounds: FitLineBounds | null = input.lineBounds ? { ...input.lineBounds } : null;
  if (lineBounds && lineBounds.preferredLines === undefined && override?.targetLines !== undefined) {
    lineBounds = { ...lineBounds, preferredLines: override.targetLines };
  }

  const ribbon = meta.ribbon
    ?? (mode === "ribbon" && def?.ribbon ? { viewBoxWidth: def.ribbon.width, inset: def.ribbon.inset } : undefined);

  return {
    recipe: meta.recipe,
    viewport: [meta.viewport[0], meta.viewport[1]],
    region: regionName,
    area,
    tags: def ? [...def.tags] : [],
    mode,
    flexibleWidth: Boolean(def?.flexibleWidth),
    trackToFill: Boolean(def?.trackToFill ?? input.trackToFill),
    style: {
      fontStyle: input.style.fontStyle,
      fontWeight: input.style.fontWeight,
      fontFamily: input.style.fontFamily,
      textTransform: input.style.textTransform,
    },
    size: input.size,
    baseTracking: input.baseTracking,
    baseLeading: input.baseLeading,
    inline: input.inline,
    block: input.block,
    lineBounds,
    optimizeBreaks: input.optimizeBreaks,
    language: input.language,
    profileName,
    ...(orientation ? { orientation } : {}),
    ...(ribbon ? { ribbon } : {}),
  };
}

/** Reconstruct a `FitInput` from a captured `RegionGeometrySnapshot` and any candidate source list. */
export function snapshotToFitInput(snapshot: RegionGeometrySnapshot, sources: readonly FitSource[]): FitInput {
  return {
    name: snapshot.region,
    mode: snapshot.mode === "block" ? "block" : "line",
    profile: fitProfiles[snapshot.profileName],
    style: snapshot.style,
    size: snapshot.size,
    baseTracking: snapshot.baseTracking,
    baseLeading: snapshot.baseLeading,
    inline: snapshot.inline,
    block: snapshot.block,
    lineBounds: snapshot.lineBounds,
    optimizeBreaks: snapshot.optimizeBreaks,
    ...(snapshot.trackToFill ? { trackToFill: true } : {}),
    language: snapshot.language,
    sources,
  };
}

// --- Geometry & Typographic Estimators --------------------------------------

function estimatePxPerChar(
  snapshot: RegionGeometrySnapshot,
  sources: readonly FitSource[],
  measurer: Measurer,
): number {
  let totalWidth = 0;
  let totalChars = 0;
  const sampleLimit = Math.min(sources.length, 12);
  for (let i = 0; i < sampleLimit; i++) {
    const source = sources[i]!;
    const chars = visibleLength(source.text);
    if (chars <= 0) continue;
    const width = measurer.unwrappedWidth({
      text: source.text,
      style: snapshot.style,
      size: snapshot.size,
      tracking: snapshot.baseTracking,
      width: snapshot.inline,
      language: snapshot.language,
    });
    if (width > 0) {
      totalWidth += width;
      totalChars += chars;
    }
  }
  if (totalWidth > 0 && totalChars > 0) return totalWidth / totalChars;

  const probeWidth = measurer.unwrappedWidth({
    text: PROBE_TEXT,
    style: snapshot.style,
    size: snapshot.size,
    tracking: snapshot.baseTracking,
    width: snapshot.inline,
    language: snapshot.language,
  });
  if (probeWidth > 0) return probeWidth / PROBE_TEXT.length;
  return Math.max(1, snapshot.size * 0.45);
}

interface FixedBlockReach {
  bestLines: number;
  bestReach: number;
  unavoidablePx: number;
  allowancePx: number;
  maxLines: number;
}

function fixedBlockReach(snapshot: RegionGeometrySnapshot, input: FitInput): FixedBlockReach {
  const profile = fitProfiles[snapshot.profileName];
  const low = snapshot.size * (snapshot.baseLeading + profile.leading[0]);
  const high = snapshot.size * (snapshot.baseLeading + profile.leading[1]);
  const maxLines = maxLinesFor(input);
  let bestReach = 0;
  let bestLines = 1;
  for (let n = 1; n <= maxLines; n++) {
    const reach = n * low <= snapshot.block + FIT_TOLERANCE ? Math.min(n * high, snapshot.block) : 0;
    if (reach > bestReach + 1e-6) {
      bestReach = reach;
      bestLines = n;
    }
  }
  const unavoidablePx = Math.max(0, snapshot.block - bestReach);
  const allowancePx = coverageRules.unusedLines * snapshot.size * snapshot.baseLeading;
  return { bestLines, bestReach, unavoidablePx, allowancePx, maxLines };
}

function singleLineMeetsFill(snapshot: RegionGeometrySnapshot, fittedInline: number, fill: number): boolean {
  if (snapshot.flexibleWidth) return fittedInline <= snapshot.inline + FIT_TOLERANCE;
  if (snapshot.trackToFill) return true;
  return fill >= TARGET_FILL || snapshot.inline - fittedInline <= snapshot.size * 0.6;
}

// --- Full-Site Coverage Audit -----------------------------------------------

const PHASE_ORDER: Record<FitPhase, number> = { basis: 0, follow: 1, remainder: 2 };

function auditSingleSlot(
  snapshot: RegionGeometrySnapshot,
  eligibleSources: readonly FitSource[],
  used: Set<string>,
  measurer: Measurer,
): SlotAuditResult {
  const input = snapshotToFitInput(snapshot, eligibleSources);
  const pxPerChar = estimatePxPerChar(snapshot, eligibleSources, measurer);
  const fit = fitCandidates(input, measurer, { exclude: used });
  const unusedEligibleCount = eligibleSources.filter(source => !used.has(source.id) && !used.has(sourceGroup(source))).length;

  // 1. Flexible-width single-line regions (e.g. wing/outer titles paired with body copy):
  //    any feasible 1-line fit <= available inline width is covered regardless of fill %.
  if (snapshot.flexibleWidth && snapshot.mode !== "block") {
    const maxChars = Math.max(1, Math.floor(snapshot.inline / pxPerChar));
    if (fit && fit.lines === 1 && fit.inline <= snapshot.inline + FIT_TOLERANCE) {
      used.add(fit.sourceGroup);
      return {
        snapshot,
        status: "covered",
        assignedSourceId: fit.sourceId,
        assignedSourceGroup: fit.sourceGroup,
        fill: round3(fit.fill),
        lines: 1,
        targetLines: 1,
        estimatedTargetChars: [1, maxChars],
        unusedPx: 0,
        unavoidablePx: 0,
        reason: `Covered (flexible-width title fits at ${Math.round(fit.fill * 100)}% width)`,
      };
    }
    const reason = unusedEligibleCount === 0
      ? `Need another distinct title (up to ~${maxChars} chars) — all existing titles are used in sibling slots`
      : `No unused title fits within ${round1(snapshot.inline)}px (write up to ~${maxChars} chars)`;
    return {
      snapshot,
      status: "no-fit",
      assignedSourceId: null,
      fill: 0,
      lines: 0,
      targetLines: 1,
      estimatedTargetChars: [1, maxChars],
      unusedPx: round1(snapshot.inline),
      unavoidablePx: 0,
      reason,
    };
  }

  // 2. Fixed-width single-line and curved ribbon regions.
  if (snapshot.mode !== "block") {
    const targetChars = Math.max(1, Math.round(snapshot.inline / pxPerChar));
    // Regions with `trackToFill` (e.g. billboard, shouts) expand inter-letter
    // spacing to span 100% width, so shorter headlines cleanly cover wider slots too.
    const minRatio = snapshot.trackToFill ? 0.45 : 0.88;
    const minChars = Math.max(snapshot.trackToFill ? 2 : 1, Math.round(targetChars * minRatio));
    const maxChars = Math.max(minChars, Math.round(targetChars * 1.03));
    if (!fit) {
      const reason = unusedEligibleCount === 0
        ? `Need another distinct line (~${minChars}–${maxChars} chars) — all existing texts are already used in sibling slots`
        : `No unused text fits ${round1(snapshot.inline)}px cleanly (target ~${minChars}–${maxChars} chars)`;
      return {
        snapshot,
        status: "no-fit",
        assignedSourceId: null,
        fill: 0,
        lines: 0,
        targetLines: 1,
        estimatedTargetChars: [minChars, maxChars],
        unusedPx: round1(snapshot.inline),
        unavoidablePx: 0,
        reason,
      };
    }
    used.add(fit.sourceGroup);
    const covered = singleLineMeetsFill(snapshot, fit.inline, fit.fill);
    const unusedPx = Math.max(0, snapshot.inline - fit.inline);
    return {
      snapshot,
      status: covered ? "covered" : "underfilled",
      assignedSourceId: fit.sourceId,
      assignedSourceGroup: fit.sourceGroup,
      fill: round3(fit.fill),
      lines: fit.lines,
      targetLines: 1,
      estimatedTargetChars: [minChars, maxChars],
      unusedPx: covered ? 0 : round1(unusedPx),
      unavoidablePx: 0,
      reason: covered
        ? `Covered (${Math.round(fit.fill * 100)}% width)`
        : `Underfilled (${Math.round(fit.fill * 100)}% of ${round1(snapshot.inline)}px; target ~${minChars}–${maxChars} chars)`,
    };
  }

  // 3a. Line-bounded multi-line blocks (e.g. intro, topics, features, vertical notes).
  if (snapshot.lineBounds) {
    const { min, max, preferredLines } = snapshot.lineBounds;
    const targetLines = preferredLines ?? min;
    const charsPerLine = snapshot.inline / pxPerChar;
    const minChars = Math.max(1, Math.round(min * charsPerLine * 0.88));
    const maxChars = Math.max(minChars, Math.round(max * charsPerLine * 1.03));
    if (!fit) {
      const lineDesc = min === max ? `${min} ${plural(min, "line")}` : `${min}–${max} lines`;
      const reason = unusedEligibleCount === 0
        ? `Need another distinct passage (~${minChars}–${maxChars} chars for ${lineDesc}) — all existing texts are used in sibling slots`
        : `No unused passage fits ${lineDesc} at ${round1(snapshot.inline)}px (target ~${minChars}–${maxChars} chars)`;
      return {
        snapshot,
        status: "no-fit",
        assignedSourceId: null,
        fill: 0,
        lines: 0,
        targetLines,
        estimatedTargetChars: [minChars, maxChars],
        unusedPx: round1(targetLines * snapshot.size * snapshot.baseLeading),
        unavoidablePx: 0,
        reason,
      };
    }
    used.add(fit.sourceGroup);
    if (fit.lines < min) {
      const unusedPx = Math.max(0, (min - fit.lines) * fit.leadingPx);
      return {
        snapshot,
        status: "underfilled",
        assignedSourceId: fit.sourceId,
        assignedSourceGroup: fit.sourceGroup,
        fill: round3(fit.fill),
        lines: fit.lines,
        targetLines: min,
        estimatedTargetChars: [minChars, maxChars],
        unusedPx: round1(unusedPx),
        unavoidablePx: 0,
        reason: `Underfilled: ${fit.lines} ${plural(fit.lines, "line")} below minimum ${min} lines (target ~${minChars}–${maxChars} chars)`,
      };
    }
    return {
      snapshot,
      status: "covered",
      assignedSourceId: fit.sourceId,
      assignedSourceGroup: fit.sourceGroup,
      fill: round3(fit.fill),
      lines: fit.lines,
      targetLines,
      estimatedTargetChars: [minChars, maxChars],
      unusedPx: 0,
      unavoidablePx: 0,
      reason: `Covered (${fit.lines} ${plural(fit.lines, "line")})`,
    };
  }

  // 3b. Fixed-track multi-line blocks (e.g. story, story-lead, wing/outer bodies).
  const reach = fixedBlockReach(snapshot, input);
  const profile = fitProfiles[snapshot.profileName];
  const lowLinePx = snapshot.size * (snapshot.baseLeading + profile.leading[0]);
  const highLinePx = snapshot.size * (snapshot.baseLeading + profile.leading[1]);
  let minAcceptableLines = reach.bestLines;
  for (let n = 1; n <= reach.bestLines; n++) {
    const r = n * lowLinePx <= snapshot.block + FIT_TOLERANCE ? Math.min(n * highLinePx, snapshot.block) : 0;
    if (r >= reach.bestReach - reach.allowancePx - 1e-6) {
      minAcceptableLines = n;
      break;
    }
  }
  const charsPerLine = snapshot.inline / pxPerChar;
  const minChars = Math.max(1, Math.round(minAcceptableLines * charsPerLine * 0.90));
  const maxChars = Math.max(minChars, Math.round(reach.bestLines * charsPerLine * 1.03));
  if (!fit) {
    const reason = unusedEligibleCount === 0
      ? `Need another distinct passage (~${minChars}–${maxChars} chars for ${reach.bestLines} ${plural(reach.bestLines, "line")}) — all existing texts are used in sibling slots`
      : `No unused passage fits ${round1(snapshot.inline)}×${round1(snapshot.block)}px (target ~${minChars}–${maxChars} chars, ${reach.bestLines} ${plural(reach.bestLines, "line")})`;
    return {
      snapshot,
      status: "no-fit",
      assignedSourceId: null,
      fill: 0,
      lines: 0,
      targetLines: reach.bestLines,
      estimatedTargetChars: [minChars, maxChars],
      unusedPx: round1(snapshot.block),
      unavoidablePx: round1(reach.unavoidablePx),
      reason,
    };
  }

  used.add(fit.sourceGroup);
  const unusedPx = Math.max(0, snapshot.block - fit.block);
  const underfilled = unusedPx - reach.unavoidablePx > reach.allowancePx;
  return {
    snapshot,
    status: underfilled ? "underfilled" : "covered",
    assignedSourceId: fit.sourceId,
    assignedSourceGroup: fit.sourceGroup,
    fill: round3(fit.fill),
    lines: fit.lines,
    targetLines: reach.bestLines,
    estimatedTargetChars: [minChars, maxChars],
    unusedPx: round1(unusedPx),
    unavoidablePx: round1(reach.unavoidablePx),
    reason: underfilled
      ? `Underfilled: ${fit.lines} of ${reach.bestLines} ${plural(reach.bestLines, "line")} (${round1(unusedPx)}px unused, ${round1(reach.unavoidablePx)}px unavoidable; target ~${minChars}–${maxChars} chars)`
      : `Covered (${fit.lines} ${plural(fit.lines, "line")}, ${Math.round(fit.fill * 100)}% fill)`,
  };
}

// --- Gap Clustering into Actionable Length Buckets --------------------------

function sampleRepresentativeSlots(slots: readonly SlotAuditResult[], limit = 6): LengthBucketSampleSlot[] {
  const picked: SlotAuditResult[] = [];
  const seenKey = new Set<string>();
  // First pass: prefer distinct (recipe, region) combinations.
  for (const slot of slots) {
    const key = `${slot.snapshot.recipe}:${slot.snapshot.region}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    picked.push(slot);
    if (picked.length >= limit) break;
  }
  if (picked.length < limit) {
    for (const slot of slots) {
      if (picked.includes(slot)) continue;
      picked.push(slot);
      if (picked.length >= limit) break;
    }
  }
  return picked.map(slot => ({
    recipe: slot.snapshot.recipe,
    viewport: [slot.snapshot.viewport[0], slot.snapshot.viewport[1]],
    region: slot.snapshot.region,
    inline: round1(slot.snapshot.inline),
    block: round1(slot.snapshot.block),
    status: slot.status,
  }));
}

function buildPoolBuckets(
  tag: string,
  flexibleWidth: boolean,
  mode: RegionMode,
  poolSlots: readonly SlotAuditResult[],
): LengthBucket[] {
  const gapSlots = poolSlots.filter(slot => slot.status !== "covered");
  if (!gapSlots.length) return [];

  // Flexible-width pools (e.g. wing headings): any title <= narrowest maxChars covers all gap slots.
  if (flexibleWidth) {
    const maxChars = Math.min(...gapSlots.map(slot => slot.estimatedTargetChars[1]));
    const uncoveredByVp = new Map<string, number>();
    const coveredByVp = new Map<string, number>();
    for (const slot of poolSlots) {
      const vp = viewportKey(slot.snapshot.recipe, slot.snapshot.viewport);
      if (slot.status === "covered") coveredByVp.set(vp, (coveredByVp.get(vp) ?? 0) + 1);
      else uncoveredByVp.set(vp, (uncoveredByVp.get(vp) ?? 0) + 1);
    }
    let peakUncovered = 1;
    let peakCovered = 0;
    for (const [vp, uncovered] of uncoveredByVp) {
      const covered = coveredByVp.get(vp) ?? 0;
      if (uncovered > peakUncovered || (uncovered === peakUncovered && covered > peakCovered)) {
        peakUncovered = uncovered;
        peakCovered = covered;
      }
    }
    const regionNames = [...new Set(gapSlots.map(slot => slot.snapshot.region))];
    return [{
      id: `${tag}-bucket-1`,
      tag,
      regionNames,
      minChars: 1,
      maxChars: Math.max(1, maxChars),
      targetLines: null,
      flexibleWidth: true,
      neededCount: peakCovered + peakUncovered,
      coveredCount: peakCovered,
      outstandingCount: peakUncovered,
      sampleSlots: sampleRepresentativeSlots(gapSlots),
      slotKeys: gapSlots.map(slot => slotKey(slot.snapshot.recipe, slot.snapshot.viewport, slot.snapshot.region)),
    }];
  }

  // Non-flexible pools: exact minimum interval-piercing (greedy right-endpoint cover).
  // Sorting by right endpoint `hi` ascending and requiring a strict non-empty
  // intersection (with ZERO artificial chain-merge slack) guarantees that:
  //   1. Incompatible width bands NEVER collapse into a fake single bucket, and
  //   2. Writing one text inside [minChars, maxChars] actually covers EVERY slot in the bucket.
  const sorted = [...gapSlots].sort((a, b) =>
    a.estimatedTargetChars[1] - b.estimatedTargetChars[1]
    || a.estimatedTargetChars[0] - b.estimatedTargetChars[0],
  );

  interface Cluster {
    interLo: number;
    interHi: number;
    slots: SlotAuditResult[];
  }

  const clusters: Cluster[] = [];
  for (const slot of sorted) {
    const [lo, hi] = slot.estimatedTargetChars;
    const current = clusters.at(-1);
    if (!current) {
      clusters.push({ interLo: lo, interHi: hi, slots: [slot] });
      continue;
    }
    const nextInterLo = Math.max(current.interLo, lo);
    const nextInterHi = Math.min(current.interHi, hi);
    // Require a practical authoring overlap window (at least 2 chars, or exact
    // overlap for very short <= 4-char ranges) so a real phrase can land inside it.
    const minWindow = Math.min(2, Math.max(0, hi - lo), Math.max(0, current.interHi - current.interLo));
    if (nextInterHi - nextInterLo >= minWindow) {
      current.interLo = nextInterLo;
      current.interHi = nextInterHi;
      current.slots.push(slot);
    } else {
      clusters.push({ interLo: lo, interHi: hi, slots: [slot] });
    }
  }

  return clusters.map((cluster, index) => {
    const minChars = Math.max(1, Math.round(cluster.interLo));
    const maxChars = Math.max(minChars, Math.round(cluster.interHi));
    const center = Math.round((minChars + maxChars) / 2);

    const uncoveredByVp = new Map<string, number>();
    for (const slot of cluster.slots) {
      const vp = viewportKey(slot.snapshot.recipe, slot.snapshot.viewport);
      uncoveredByVp.set(vp, (uncoveredByVp.get(vp) ?? 0) + 1);
    }

    // Count sibling covered slots in the same viewport whose target range overlaps this bucket
    // (captures multiplicity like 2 rails where 1 is covered and 1 is missing).
    let peakUncovered = 1;
    let peakCovered = 0;
    for (const [vp, uncovered] of uncoveredByVp) {
      let coveredSameRange = 0;
      for (const slot of poolSlots) {
        if (slot.status !== "covered") continue;
        if (viewportKey(slot.snapshot.recipe, slot.snapshot.viewport) !== vp) continue;
        const [sLo, sHi] = slot.estimatedTargetChars;
        if (Math.max(sLo, minChars) <= Math.min(sHi, maxChars) + Math.max(8, center * 0.1)) {
          coveredSameRange++;
        }
      }
      if (uncovered > peakUncovered || (uncovered === peakUncovered && coveredSameRange > peakCovered)) {
        peakUncovered = uncovered;
        peakCovered = coveredSameRange;
      }
    }

    const lineTargets = cluster.slots
      .map(slot => slot.targetLines)
      .filter((lines): lines is number => lines !== null && lines > 0);
    const targetLines: readonly [number, number] | null = mode === "block" && lineTargets.length
      ? [Math.min(...lineTargets), Math.max(...lineTargets)]
      : null;

    return {
      id: `${tag}-bucket-${index + 1}`,
      tag,
      regionNames: [...new Set(cluster.slots.map(slot => slot.snapshot.region))],
      minChars,
      maxChars,
      targetLines,
      flexibleWidth: false,
      neededCount: peakCovered + peakUncovered,
      coveredCount: peakCovered,
      outstandingCount: peakUncovered,
      sampleSlots: sampleRepresentativeSlots(cluster.slots),
      slotKeys: cluster.slots.map(slot => slotKey(slot.snapshot.recipe, slot.snapshot.viewport, slot.snapshot.region)),
    };
  });
}

/** Run a full multi-viewport coverage audit against captured region & flow geometry snapshots. */
export function runSiteAudit(
  spec: SiteSpec,
  snapshots: readonly RegionGeometrySnapshot[],
  collection: Collection,
  measurer: Measurer,
  flowSnapshots: readonly FlowGeometrySnapshot[] = [],
): SiteAuditReport {
  const catalog = describeSiteCatalog(spec);
  const specViewports = auditViewportsForSpec(spec);
  const specViewportByKey = new Map<string, AuditViewport>(
    specViewports.map(vp => [viewportKey(vp.recipe, [vp.width, vp.height]), vp]),
  );
  const recipeByName = new Map(spec.recipes.map(recipe => [recipe.name, recipe]));

  // Pre-build plain FitSource lists per tag from the compiled collection
  // (expanding any list-backed sources into shuffled truncated prefixes).
  const allFitSources = expandListSources(collection.sources, 0).map(source => ({
    id: source.id,
    group: sourceGroup(source),
    tags: source.tags,
    title: source.title ?? "",
    text: sourceText(source),
  }));

  const headingByBody = new Map<string, string>();
  const titleHeadingRegions = new Set<string>();
  for (const [regionName, def] of Object.entries(spec.regions)) {
    if (def.titleOf) {
      headingByBody.set(def.titleOf, regionName);
      titleHeadingRegions.add(regionName);
    }
  }

  const eligibleForSlot = (
    snapshot: RegionGeometrySnapshot,
    headingSnapshot: RegionGeometrySnapshot | undefined,
  ): FitSource[] =>
    allFitSources
      .filter(source => {
        if (!source.tags.some(tag => snapshot.tags.includes(tag))) return false;
        if (!headingSnapshot) return true;
        if (!source.title.trim()) return false;
        const hInput = snapshotToFitInput(headingSnapshot, [{ id: source.id, group: source.group, text: source.title }]);
        return fitCandidates(hInput, measurer) !== null;
      })
      .map(source => ({ id: source.id, group: source.group, text: source.text }));

  // Group snapshots by (recipe, viewport) so each viewport simulates true simultaneous assignment.
  const groups = new Map<string, { viewport: AuditViewport; items: RegionGeometrySnapshot[] }>();
  for (const snapshot of snapshots) {
    const key = viewportKey(snapshot.recipe, snapshot.viewport);
    let group = groups.get(key);
    if (!group) {
      const matched = specViewportByKey.get(key);
      group = {
        viewport: matched ?? {
          recipe: snapshot.recipe,
          width: snapshot.viewport[0],
          height: snapshot.viewport[1],
          label: `${snapshot.recipe} · ${snapshot.viewport[0]}×${snapshot.viewport[1]}`,
        },
        items: [],
      };
      groups.set(key, group);
    }
    group.items.push(snapshot);
  }

  const flowSnapsByVp = new Map<string, FlowGeometrySnapshot[]>();
  for (const flowSnap of flowSnapshots) {
    const key = viewportKey(flowSnap.recipe, flowSnap.viewport);
    if (!groups.has(key)) {
      const matched = specViewportByKey.get(key);
      groups.set(key, {
        viewport: matched ?? {
          recipe: flowSnap.recipe,
          width: flowSnap.viewport[0],
          height: flowSnap.viewport[1],
          label: `${flowSnap.recipe} · ${flowSnap.viewport[0]}×${flowSnap.viewport[1]}`,
        },
        items: [],
      });
    }
    const list = flowSnapsByVp.get(key) ?? [];
    list.push(flowSnap);
    flowSnapsByVp.set(key, list);
  }

  const slots: SlotAuditResult[] = [];
  const auditedViewports: AuditViewport[] = [];

  for (const [vpKey, { viewport, items }] of groups.entries()) {
    auditedViewports.push(viewport);
    const recipe = recipeByName.get(viewport.recipe);
    const snapByRegion = new Map(items.map(snap => [snap.region, snap] as const));
    const ordered = items
      .map((snapshot, originalIndex) => ({
        snapshot,
        originalIndex,
        phaseRank: recipe && snapshot.region in spec.regions
          ? PHASE_ORDER[regionPhase(spec, recipe, snapshot.region)]
          : 1,
      }))
      .filter(({ snapshot }) => !titleHeadingRegions.has(snapshot.region))
      .sort((a, b) => a.phaseRank - b.phaseRank || a.originalIndex - b.originalIndex);

    const used = new Set<string>();
    const groupResults: { originalIndex: number; result: SlotAuditResult }[] = [];
    const followFlows = flowSnapsByVp.get(vpKey) ?? [];
    let flowsAudited = false;

    const auditFlowsForVp = (): void => {
      if (flowsAudited || !followFlows.length) return;
      flowsAudited = true;
      for (const flowSnap of followFlows) {
        const flowSources: FlowSource[] = allFitSources
          .filter(src => Boolean(src.title.trim()) && src.tags.some(tag => flowSnap.tags.includes(tag)))
          .map(src => ({ id: src.id, group: src.group, title: src.title, text: src.text }));
        const fit = fitFlow(
          {
            name: flowSnap.flow,
            inline: flowSnap.inline,
            block: flowSnap.block,
            gap: flowSnap.gap,
            dividerHeight: flowSnap.dividerHeight,
            heading: flowSnap.heading,
            body: flowSnap.body,
            minItems: flowSnap.minItems,
            maxItems: flowSnap.maxItems,
            ...(flowSnap.itemCounts ? { itemCounts: flowSnap.itemCounts } : {}),
            sources: flowSources,
          },
          measurer,
          { exclude: used },
        );
        const syntheticSnap: RegionGeometrySnapshot = {
          recipe: flowSnap.recipe,
          viewport: flowSnap.viewport,
          region: flowSnap.flow,
          area: flowSnap.area,
          tags: flowSnap.tags,
          mode: "block",
          flexibleWidth: false,
          trackToFill: false,
          style: flowSnap.body.style,
          size: flowSnap.body.size,
          baseTracking: flowSnap.body.baseTracking,
          baseLeading: flowSnap.body.baseLeading,
          inline: flowSnap.inline,
          block: flowSnap.block,
          lineBounds: null,
          optimizeBreaks: flowSnap.body.optimizeBreaks,
          language: flowSnap.body.language,
          profileName: "note",
        };
        if (fit) {
          for (const item of fit.items) used.add(item.sourceGroup);
          const ids = fit.items.map(item => item.sourceId);
          const groupsUsed = fit.items.map(item => item.sourceGroup);
          const totalLines = fit.items.reduce((sum, item) => sum + item.bodyFit.lines, 0);
          groupResults.push({
            originalIndex: 10_000 + groupResults.length,
            result: {
              snapshot: syntheticSnap,
              status: fit.status === "filled" ? "covered" : "underfilled",
              assignedSourceId: ids.join("+"),
              assignedSourceIds: ids,
              assignedSourceGroup: groupsUsed[0] ?? null,
              assignedSourceGroups: groupsUsed,
              fill: round3(fit.fill),
              lines: totalLines,
              targetLines: null,
              // When a modular flow stack underfills, suggest adding a normal-sized titled module (not a monolith).
              estimatedTargetChars: [220, 560],
              unusedPx: round1(fit.residual),
              unavoidablePx: 0,
              reason: fit.status === "filled"
                ? `Covered by ${fit.items.length} packed module${fit.items.length === 1 ? "" : "s"} (${Math.round(fit.fill * 100)}% fill)`
                : `Underfilled (${fit.items.length} module${fit.items.length === 1 ? "" : "s"}, ${round1(fit.residual)}px remaining — add 1–2 short/medium titled wing snippets)`,
            },
          });
        } else {
          groupResults.push({
            originalIndex: 10_000 + groupResults.length,
            result: {
              snapshot: syntheticSnap,
              status: "no-fit",
              assignedSourceId: null,
              assignedSourceIds: [],
              fill: 0,
              lines: 0,
              targetLines: null,
              estimatedTargetChars: [220, 560],
              unusedPx: round1(flowSnap.block),
              unavoidablePx: 0,
              reason: `No unused titled wing snippets available to pack into ${flowSnap.flow} (${round1(flowSnap.inline)}×${round1(flowSnap.block)}px)`,
            },
          });
        }
      }
    };

    for (const { snapshot, originalIndex, phaseRank } of ordered) {
      if (phaseRank >= PHASE_ORDER.remainder) auditFlowsForVp();
      const headingName = headingByBody.get(snapshot.region);
      const headingSnapshot = headingName ? snapByRegion.get(headingName) : undefined;
      const eligible = eligibleForSlot(snapshot, headingSnapshot);
      const result = auditSingleSlot(snapshot, eligible, used, measurer);
      groupResults.push({ originalIndex, result });
    }
    auditFlowsForVp();
    // Restore input order within each viewport for deterministic reporting.
    groupResults.sort((a, b) => a.originalIndex - b.originalIndex);
    for (const { result } of groupResults) slots.push(result);
  }

  const pools: PoolAudit[] = catalog.pools.map(pool => {
    const poolSlots = slots.filter(slot => slot.snapshot.tags.includes(pool.tag));
    const coveredSlots = poolSlots.filter(slot => slot.status === "covered").length;
    const poolSources = collection.sources.filter(source => source.tags.includes(pool.tag));
    const existingSources: PoolExistingSource[] = poolSources.map(source => {
      const assigned = poolSlots.filter(slot =>
        (slot.assignedSourceId !== null && baseSourceId(slot.assignedSourceId) === source.id)
        || (slot.assignedSourceIds?.some(id => baseSourceId(id) === source.id) ?? false),
      );
      return {
        id: source.id,
        group: sourceGroup(source),
        chars: visibleLength(sourceText(source)),
        usedInSlots: assigned.length,
        recipes: [...new Set(assigned.map(slot => slot.snapshot.recipe))],
      };
    });
    const buckets = buildPoolBuckets(pool.tag, pool.flexibleWidth, pool.mode, poolSlots);
    return {
      tag: pool.tag,
      regions: [...pool.regions],
      maxSimultaneous: pool.maxSimultaneous,
      flexibleWidth: pool.flexibleWidth,
      totalSlots: poolSlots.length,
      coveredSlots,
      existingSources,
      buckets,
    };
  });

  const coveredSlots = slots.filter(slot => slot.status === "covered").length;

  return {
    generatedAt: new Date().toISOString(),
    viewports: auditedViewports,
    totalSlots: slots.length,
    coveredSlots,
    pools,
    slots,
    pairs: catalog.pairs,
  };
}

// --- Live Draft Evaluation --------------------------------------------------

function evaluateDraftForSnapshot(
  measureText: string,
  draftId: string,
  chars: number,
  words: number,
  snapshot: RegionGeometrySnapshot,
  isGapSlot: boolean,
  measurer: Measurer,
): DraftSlotEvaluation {
  const source: FitSource = { id: draftId, text: measureText };
  const input = snapshotToFitInput(snapshot, [source]);
  const w0 = measurer.unwrappedWidth({
    text: measureText,
    style: snapshot.style,
    size: snapshot.size,
    tracking: snapshot.baseTracking,
    width: snapshot.inline,
    language: snapshot.language,
  });
  const pxPerChar = w0 > 0 && chars > 0 ? w0 / chars : estimatePxPerChar(snapshot, [source], measurer);
  const charsPerWord = words > 0 ? Math.max(3, chars / words) : 5.5;
  const fit = fitCandidates(input, measurer);

  // Feasible fit found!
  if (fit) {
    if (snapshot.flexibleWidth && snapshot.mode !== "block") {
      return {
        recipe: snapshot.recipe,
        viewport: [snapshot.viewport[0], snapshot.viewport[1]],
        region: snapshot.region,
        status: isGapSlot ? "fills-gap" : "fits",
        fill: round3(fit.fill),
        lines: fit.lines,
        targetLines: 1,
        charDelta: 0,
        wordDelta: 0,
        advice: isGapSlot
          ? `Fills gap cleanly (${Math.round(fit.fill * 100)}% width)`
          : `Fits cleanly (${Math.round(fit.fill * 100)}% width)`,
        ...(fit.layout ? { layout: fit.layout } : {}),
      };
    }

    if (snapshot.mode !== "block") {
      const covered = singleLineMeetsFill(snapshot, fit.inline, fit.fill);
      if (covered) {
        return {
          recipe: snapshot.recipe,
          viewport: [snapshot.viewport[0], snapshot.viewport[1]],
          region: snapshot.region,
          status: isGapSlot ? "fills-gap" : "fits",
          fill: round3(fit.fill),
          lines: fit.lines,
          targetLines: 1,
          charDelta: 0,
          wordDelta: 0,
          advice: isGapSlot
            ? `Fills gap cleanly (${Math.round(fit.fill * 100)}% width)`
            : `Fits cleanly (${Math.round(fit.fill * 100)}% width)`,
          ...(fit.layout ? { layout: fit.layout } : {}),
        };
      }
      const missingPx = Math.max(pxPerChar, snapshot.inline * TARGET_FILL - fit.inline);
      const charDelta = Math.max(1, Math.round(missingPx / pxPerChar));
      const wordDelta = Math.max(1, Math.round(charDelta / charsPerWord));
      return {
        recipe: snapshot.recipe,
        viewport: [snapshot.viewport[0], snapshot.viewport[1]],
        region: snapshot.region,
        status: "underfilled",
        fill: round3(fit.fill),
        lines: fit.lines,
        targetLines: 1,
        charDelta,
        wordDelta,
        advice: `Add ~${charDelta} chars (~${wordDelta} ${plural(wordDelta, "word")}) to fill ${round1(snapshot.inline)}px`,
        ...(fit.layout ? { layout: fit.layout } : {}),
      };
    }

    // Block mode with lineBounds.
    if (snapshot.lineBounds) {
      const targetLines = snapshot.lineBounds.preferredLines ?? snapshot.lineBounds.min;
      if (fit.lines < snapshot.lineBounds.min) {
        const missingLines = snapshot.lineBounds.min - fit.lines;
        const charDelta = Math.max(1, Math.round(missingLines * (snapshot.inline / pxPerChar)));
        const wordDelta = Math.max(1, Math.round(charDelta / charsPerWord));
        return {
          recipe: snapshot.recipe,
          viewport: [snapshot.viewport[0], snapshot.viewport[1]],
          region: snapshot.region,
          status: "underfilled",
          fill: round3(fit.fill),
          lines: fit.lines,
          targetLines: snapshot.lineBounds.min,
          charDelta,
          wordDelta,
          advice: `Add ~${charDelta} chars (~${wordDelta} ${plural(wordDelta, "word")}) to reach ${snapshot.lineBounds.min} ${plural(snapshot.lineBounds.min, "line")}`,
          ...(fit.layout ? { layout: fit.layout } : {}),
        };
      }
      return {
        recipe: snapshot.recipe,
        viewport: [snapshot.viewport[0], snapshot.viewport[1]],
        region: snapshot.region,
        status: isGapSlot ? "fills-gap" : "fits",
        fill: round3(fit.fill),
        lines: fit.lines,
        targetLines,
        charDelta: 0,
        wordDelta: 0,
        advice: isGapSlot
          ? `Fills gap cleanly (${fit.lines} ${plural(fit.lines, "line")})`
          : `Fits cleanly (${fit.lines} ${plural(fit.lines, "line")})`,
        ...(fit.layout ? { layout: fit.layout } : {}),
      };
    }

    // Fixed-track block mode.
    const reach = fixedBlockReach(snapshot, input);
    const unusedPx = Math.max(0, snapshot.block - fit.block);
    const underfilled = unusedPx - reach.unavoidablePx > reach.allowancePx;
    if (!underfilled) {
      return {
        recipe: snapshot.recipe,
        viewport: [snapshot.viewport[0], snapshot.viewport[1]],
        region: snapshot.region,
        status: isGapSlot ? "fills-gap" : "fits",
        fill: round3(fit.fill),
        lines: fit.lines,
        targetLines: reach.bestLines,
        charDelta: 0,
        wordDelta: 0,
        advice: isGapSlot
          ? `Fills gap cleanly (${fit.lines} ${plural(fit.lines, "line")}, ${Math.round(fit.fill * 100)}%)`
          : `Fits cleanly (${fit.lines} ${plural(fit.lines, "line")}, ${Math.round(fit.fill * 100)}%)`,
        ...(fit.layout ? { layout: fit.layout } : {}),
      };
    }
    const missingLines = Math.max(1, reach.bestLines - fit.lines);
    const charDelta = Math.max(1, Math.round(missingLines * (snapshot.inline / pxPerChar)));
    const wordDelta = Math.max(1, Math.round(charDelta / charsPerWord));
    return {
      recipe: snapshot.recipe,
      viewport: [snapshot.viewport[0], snapshot.viewport[1]],
      region: snapshot.region,
      status: "underfilled",
      fill: round3(fit.fill),
      lines: fit.lines,
      targetLines: reach.bestLines,
      charDelta,
      wordDelta,
      advice: `Add ~${charDelta} chars (~${wordDelta} ${plural(wordDelta, "word")}) to fill ${reach.bestLines} ${plural(reach.bestLines, "line")}`,
      ...(fit.layout ? { layout: fit.layout } : {}),
    };
  }

  // No feasible fit: diagnose whether too-long, underfilled, or justified spacing-issue.
  if (snapshot.mode !== "block") {
    if (w0 > snapshot.inline + FIT_TOLERANCE) {
      const excessPx = w0 - snapshot.inline;
      const charDelta = -Math.max(1, Math.ceil(excessPx / pxPerChar));
      const wordDelta = -Math.max(1, Math.round(Math.abs(charDelta) / charsPerWord));
      return {
        recipe: snapshot.recipe,
        viewport: [snapshot.viewport[0], snapshot.viewport[1]],
        region: snapshot.region,
        status: "too-long",
        fill: round3(Math.min(2, w0 / Math.max(1, snapshot.inline))),
        lines: 1,
        targetLines: 1,
        charDelta,
        wordDelta,
        advice: `Trim ~${Math.abs(charDelta)} chars (~${Math.abs(wordDelta)} ${plural(Math.abs(wordDelta), "word")}) to fit on 1 line`,
      };
    }
    if (snapshot.optimizeBreaks) {
      const ratio = w0 / Math.max(1, snapshot.inline);
      if (words <= 1 || ratio < 0.72) {
        const missingPx = Math.max(pxPerChar, snapshot.inline * 0.92 - w0);
        const charDelta = Math.max(1, Math.round(missingPx / pxPerChar));
        const wordDelta = Math.max(1, Math.round(charDelta / charsPerWord));
        return {
          recipe: snapshot.recipe,
          viewport: [snapshot.viewport[0], snapshot.viewport[1]],
          region: snapshot.region,
          status: "underfilled",
          fill: round3(Math.min(1, ratio)),
          lines: 1,
          targetLines: 1,
          charDelta,
          wordDelta,
          advice: words <= 1
            ? `Add at least one more word (~${charDelta} chars) to justify across ${round1(snapshot.inline)}px`
            : `Add ~${charDelta} chars (~${wordDelta} ${plural(wordDelta, "word")}) to fill ${round1(snapshot.inline)}px without wide gaps`,
        };
      }
      const missingPx = Math.max(pxPerChar, snapshot.inline * 0.94 - w0);
      const charDelta = Math.max(1, Math.round(missingPx / pxPerChar));
      const wordDelta = Math.max(1, Math.round(charDelta / charsPerWord));
      return {
        recipe: snapshot.recipe,
        viewport: [snapshot.viewport[0], snapshot.viewport[1]],
        region: snapshot.region,
        status: "spacing-issue",
        fill: round3(Math.min(1, ratio)),
        lines: 1,
        targetLines: 1,
        charDelta,
        wordDelta,
        advice: `Word gaps exceed justified limit; add ~${charDelta} chars or adjust phrasing`,
      };
    }
    return {
      recipe: snapshot.recipe,
      viewport: [snapshot.viewport[0], snapshot.viewport[1]],
      region: snapshot.region,
      status: "too-long",
      fill: round3(Math.min(2, w0 / Math.max(1, snapshot.inline))),
      lines: 1,
      targetLines: 1,
      charDelta: -1,
      wordDelta: -1,
      advice: "Trim ~1 char to fit cleanly on 1 line",
    };
  }

  // Block mode failed to fit.
  const greedy = measurer.measureText({
    text: measureText,
    style: snapshot.style,
    size: snapshot.size,
    tracking: snapshot.baseTracking,
    width: snapshot.inline,
    language: snapshot.language,
  });
  const maxLines = maxLinesFor(input);
  const reach = snapshot.lineBounds ? null : fixedBlockReach(snapshot, input);
  const targetLines = snapshot.lineBounds
    ? (snapshot.lineBounds.preferredLines ?? snapshot.lineBounds.min)
    : reach!.bestLines;

  if (greedy.lines > maxLines || w0 > maxLines * snapshot.inline * 1.05) {
    const excessPx = Math.max(pxPerChar, w0 - maxLines * snapshot.inline * 0.96);
    const charDelta = -Math.max(1, Math.ceil(excessPx / pxPerChar));
    const wordDelta = -Math.max(1, Math.round(Math.abs(charDelta) / charsPerWord));
    return {
      recipe: snapshot.recipe,
      viewport: [snapshot.viewport[0], snapshot.viewport[1]],
      region: snapshot.region,
      status: "too-long",
      fill: round3(Math.min(2, greedy.lines / Math.max(1, maxLines))),
      lines: greedy.lines,
      targetLines: maxLines,
      charDelta,
      wordDelta,
      advice: `Trim ~${Math.abs(charDelta)} chars (~${Math.abs(wordDelta)} ${plural(Math.abs(wordDelta), "word")}) to fit ${maxLines} ${plural(maxLines, "line")}`,
    };
  }

  if (snapshot.lineBounds && snapshot.lineBounds.min === snapshot.lineBounds.max && greedy.lines < snapshot.lineBounds.min) {
    const missingPx = Math.max(pxPerChar, snapshot.lineBounds.min * snapshot.inline * 0.94 - w0);
    const charDelta = Math.max(1, Math.round(missingPx / pxPerChar));
    const wordDelta = Math.max(1, Math.round(charDelta / charsPerWord));
    return {
      recipe: snapshot.recipe,
      viewport: [snapshot.viewport[0], snapshot.viewport[1]],
      region: snapshot.region,
      status: "underfilled",
      fill: round3(Math.min(1, greedy.lines / Math.max(1, snapshot.lineBounds.min))),
      lines: greedy.lines,
      targetLines: snapshot.lineBounds.min,
      charDelta,
      wordDelta,
      advice: `Add ~${charDelta} chars (~${wordDelta} ${plural(wordDelta, "word")}) to reach ${snapshot.lineBounds.min} ${plural(snapshot.lineBounds.min, "line")}`,
    };
  }

  return {
    recipe: snapshot.recipe,
    viewport: [snapshot.viewport[0], snapshot.viewport[1]],
    region: snapshot.region,
    status: "spacing-issue",
    fill: round3(Math.min(1, greedy.lines / Math.max(1, targetLines))),
    lines: greedy.lines,
    targetLines,
    charDelta: 0,
    wordDelta: 0,
    advice: "Word spacing exceeds justified bounds (try shortening long words or rephrasing)",
  };
}

/** Evaluate a live draft against every audited slot matching its tags using real Pretext fitting. */
export function evaluateDraft(
  draft: DraftInput,
  snapshots: readonly RegionGeometrySnapshot[],
  audit: SiteAuditReport,
  measurer: Measurer,
): DraftEvaluation {
  const measureText = stripDestinationMarkup(draft.text).trim();
  const visible = measureText.replaceAll("\u00AD", "");
  const chars = visible.length;
  const words = visible ? visible.split(/\s+/).length : 0;

  const matchingSnapshots = snapshots.filter(snapshot =>
    snapshot.tags.some(tag => draft.tags.includes(tag)),
  );

  if (!chars || !matchingSnapshots.length) {
    return {
      chars,
      words,
      slots: [],
      fillsGapCount: 0,
      fitsCount: 0,
      tooLongCount: 0,
      underfilledCount: 0,
      spacingIssueCount: 0,
      needsTitleCount: 0,
      bestGapBucketId: null,
      guidance: !chars
        ? "Start typing to measure how this draft fits across the layout."
        : "Select a section tag to evaluate this draft against layout slots.",
    };
  }

  const auditSlotMap = new Map<string, SlotAuditResult>();
  const groupUsageByViewport = new Map<string, Map<string, string>>();
  for (const slot of audit.slots) {
    auditSlotMap.set(slotKey(slot.snapshot.recipe, slot.snapshot.viewport, slot.snapshot.region), slot);
    const assignedGroup = slot.assignedSourceGroup ?? slot.assignedSourceId;
    if (assignedGroup) {
      const vpKey = viewportKey(slot.snapshot.recipe, slot.snapshot.viewport);
      let usedMap = groupUsageByViewport.get(vpKey);
      if (!usedMap) {
        usedMap = new Map();
        groupUsageByViewport.set(vpKey, usedMap);
      }
      usedMap.set(assignedGroup, slot.snapshot.region);
    }
  }

  // Locate coupled `titleOf` heading snapshots (identifiable by `tags.length === 0` in `audit.pairs`).
  const snapshotByKey = new Map<string, RegionGeometrySnapshot>();
  for (const snap of snapshots) {
    snapshotByKey.set(slotKey(snap.recipe, snap.viewport, snap.region), snap);
  }
  const headingRegionByBody = new Map<string, string>();
  for (const pair of audit.pairs) {
    headingRegionByBody.set(pair.body, pair.heading);
  }
  const trimmedTitle = (draft.title ?? "").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  const draftId = draft.id ?? "__draft__";
  const draftGroup = (draft.group ?? "").trim() || draftId;

  const slots: DraftSlotEvaluation[] = matchingSnapshots.map(snapshot => {
    const auditSlot = auditSlotMap.get(slotKey(snapshot.recipe, snapshot.viewport, snapshot.region));
    const isGapSlot = auditSlot ? auditSlot.status !== "covered" : false;
    const bodyEval = evaluateDraftForSnapshot(measureText, draftId, chars, words, snapshot, isGapSlot, measurer);

    const headingRegion = headingRegionByBody.get(snapshot.region);
    const headingSnap = headingRegion
      ? snapshotByKey.get(slotKey(snapshot.recipe, snapshot.viewport, headingRegion))
      : undefined;
    // Only enforce coupled title checks for `titleOf` headings (those without their own independent tag pool).
    if (headingSnap && headingSnap.tags.length === 0) {
      if (!trimmedTitle) {
        const headingChars = Math.max(8, Math.floor(headingSnap.inline / Math.max(4, headingSnap.size * 0.48)));
        return {
          ...bodyEval,
          status: "needs-title",
          advice: bodyEval.status === "fills-gap" || bodyEval.status === "fits"
            ? `Body fits! Add a title (up to ~${headingChars} chars) for ${headingSnap.region}`
            : `Needs a title (up to ~${headingChars} chars). ${bodyEval.advice}`,
        };
      }
      const titleInput = snapshotToFitInput(headingSnap, [{ id: draftId, text: trimmedTitle }]);
      const titleFit = fitCandidates(titleInput, measurer);
      if (!titleFit) {
        const titleW = measurer.unwrappedWidth({
          text: trimmedTitle,
          style: headingSnap.style,
          size: headingSnap.size,
          tracking: headingSnap.baseTracking,
          width: headingSnap.inline,
          language: headingSnap.language,
        });
        const pxPerChar = Math.max(4, titleW / Math.max(1, trimmedTitle.length));
        const trimChars = Math.max(1, Math.ceil((titleW - headingSnap.inline) / pxPerChar));
        return {
          ...bodyEval,
          status: "too-long",
          charDelta: -trimChars,
          wordDelta: -Math.max(1, Math.round(trimChars / 5)),
          advice: `Title is ~${trimChars} chars too wide for ${headingSnap.region} (${Math.round(headingSnap.inline)}px) — shorten title`,
        };
      }
    }

    // If another region in this same viewport already shows a version from the same group,
    // this variant cannot simultaneously close a sibling gap in that viewport.
    if (bodyEval.status === "fills-gap") {
      const vpKey = viewportKey(snapshot.recipe, snapshot.viewport);
      const otherRegion = groupUsageByViewport.get(vpKey)?.get(draftGroup);
      if (otherRegion && otherRegion !== snapshot.region) {
        return {
          ...bodyEval,
          status: "fits",
          advice: `Fits, but another version of "${draftGroup}" is already shown in ${otherRegion} at this viewport (only 1 version displays at once)`,
        };
      }
    }

    return bodyEval;
  });

  const fillsGapCount = slots.filter(slot => slot.status === "fills-gap").length;
  const fitsCount = slots.filter(slot => slot.status === "fits").length;
  const tooLongCount = slots.filter(slot => slot.status === "too-long").length;
  const underfilledCount = slots.filter(slot => slot.status === "underfilled").length;
  const spacingIssueCount = slots.filter(slot => slot.status === "spacing-issue").length;
  const needsTitleCount = slots.filter(slot => slot.status === "needs-title").length;

  // Match the best outstanding bucket for this draft's tags.
  const matchingBuckets = audit.pools
    .filter(pool => draft.tags.includes(pool.tag))
    .flatMap(pool => pool.buckets);
  let bestBucket: LengthBucket | null = null;
  if (matchingBuckets.length) {
    const fillsGapKeys = new Set(
      slots.filter(slot => slot.status === "fills-gap").map(slot => slotKey(slot.recipe, slot.viewport, slot.region)),
    );
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const bucket of matchingBuckets) {
      let coveredSamples = 0;
      for (const sample of bucket.sampleSlots) {
        if (fillsGapKeys.has(slotKey(sample.recipe, sample.viewport, sample.region))) coveredSamples++;
      }
      const inRange = chars >= bucket.minChars && chars <= bucket.maxChars;
      const distance = inRange ? 0 : Math.min(Math.abs(chars - bucket.minChars), Math.abs(chars - bucket.maxChars));
      const score = coveredSamples * 1000 + (inRange ? 200 : 0) - distance;
      if (score > bestScore) {
        bestScore = score;
        bestBucket = bucket;
      }
    }
  }

  const allFlexible = matchingSnapshots.every(snapshot => snapshot.flexibleWidth && snapshot.mode !== "block");
  let guidance: string;

  if (allFlexible) {
    if (tooLongCount === 0) {
      let narrowestIdx = 0;
      for (let i = 1; i < matchingSnapshots.length; i++) {
        if (matchingSnapshots[i]!.inline < matchingSnapshots[narrowestIdx]!.inline) narrowestIdx = i;
      }
      const narrowestSnap = matchingSnapshots[narrowestIdx]!;
      const narrowestEval = slots[narrowestIdx]!;
      const pct = Math.round(narrowestEval.fill * 100);
      guidance = fillsGapCount > 0
        ? `Fills ${fillsGapCount} outstanding ${plural(fillsGapCount, "gap")} — fits 100% of columns (narrowest ${narrowestSnap.viewport[0]}px uses ${pct}% width).`
        : `Fits 100% of columns (narrowest ${narrowestSnap.viewport[0]}px uses ${pct}% width).`;
    } else {
      const worst = slots
        .filter(slot => slot.status === "too-long")
        .sort((a, b) => a.charDelta - b.charDelta)[0]!;
      const trimChars = Math.abs(worst.charDelta);
      const trimWords = Math.abs(worst.wordDelta);
      guidance = `Trim ~${trimChars} chars (~${trimWords} ${plural(trimWords, "word")}) to fit the narrowest column (${worst.region} at ${worst.viewport[0]}×${worst.viewport[1]}).`;
    }
  } else if (fillsGapCount > 0) {
    guidance = fitsCount > 0
      ? `Fits ${fillsGapCount} outstanding ${plural(fillsGapCount, "gap")} cleanly! (Also fits ${fitsCount} covered ${plural(fitsCount, "slot")}.)`
      : `Fits ${fillsGapCount} outstanding ${plural(fillsGapCount, "gap")} cleanly!`;
  } else if (fitsCount > 0) {
    if (bestBucket) {
      const nudge = chars < bestBucket.minChars
        ? `add ~${bestBucket.minChars - chars} chars`
        : chars > bestBucket.maxChars
          ? `trim ~${chars - bestBucket.maxChars} chars`
          : `adjust phrasing`;
      guidance = `Fits ${fitsCount} already-covered ${plural(fitsCount, "slot")}; ${nudge} to hit the nearest gap (${bestBucket.minChars}–${bestBucket.maxChars} chars).`;
    } else {
      guidance = `Fits ${fitsCount} of ${slots.length} ${plural(slots.length, "slot")} cleanly!`;
    }
  } else if (needsTitleCount > 0 && fillsGapCount === 0 && fitsCount === 0) {
    const firstNeedsTitle = slots.find(slot => slot.status === "needs-title")!;
    guidance = firstNeedsTitle.advice;
  } else {
    const actionable = slots.filter(slot => slot.status === "too-long" || slot.status === "underfilled");
    const closest = actionable.length
      ? actionable.sort((a, b) => Math.abs(a.charDelta) - Math.abs(b.charDelta))[0]!
      : slots[0]!;
    if (closest.status === "too-long") {
      const trimChars = Math.abs(closest.charDelta);
      const trimWords = Math.abs(closest.wordDelta);
      const targetDesc = closest.targetLines ? `${closest.targetLines} ${plural(closest.targetLines, "line")}` : closest.region;
      guidance = closest.advice.startsWith("Title ")
        ? closest.advice
        : `Trim ~${trimChars} chars (~${trimWords} ${plural(trimWords, "word")}) to fit ${targetDesc} at ${closest.viewport[0]}×${closest.viewport[1]}.`;
    } else if (closest.status === "underfilled") {
      const targetDesc = closest.targetLines ? `${closest.targetLines} ${plural(closest.targetLines, "line")}` : closest.region;
      guidance = `Add ~${closest.charDelta} chars (~${closest.wordDelta} ${plural(closest.wordDelta, "word")}) to fill ${targetDesc} at ${closest.viewport[0]}×${closest.viewport[1]}.`;
    } else if (closest.status === "needs-title") {
      guidance = closest.advice;
    } else {
      guidance = `Adjust phrasing to resolve justified word spacing (${closest.region} at ${closest.viewport[0]}×${closest.viewport[1]}).`;
    }
  }

  return {
    chars,
    words,
    slots,
    fillsGapCount,
    fitsCount,
    tooLongCount,
    underfilledCount,
    spacingIssueCount,
    needsTitleCount,
    bestGapBucketId: bestBucket?.id ?? null,
    guidance,
  };
}

// --- Cross-Site Snippet Compatibility Evaluation ----------------------------

export type SnippetSectionStatus = "fills-gaps" | "fits" | "close" | "needs-links" | "needs-title" | "no-fit";

export interface SnippetSectionMatch {
  readonly tag: string;
  readonly label: string;
  readonly regions: readonly string[];
  readonly mode: RegionMode;
  readonly flexibleWidth: boolean;
  readonly requiresTitle: "all" | "some" | "none";
  readonly pairedHeadingRegions: readonly string[];
  readonly allowed: boolean;
  readonly status: SnippetSectionStatus;
  readonly fillsGapCount: number;
  readonly fitsCount: number;
  readonly totalSlots: number;
  readonly bestFill: number;
  readonly missingDestinations: readonly string[];
  readonly guidance: string;
  readonly evaluation: DraftEvaluation;
}

export interface CrossSiteSnippetEvaluation {
  readonly chars: number;
  readonly words: number;
  readonly matches: readonly SnippetSectionMatch[];
  readonly allowedFillsGapCount: number;
  readonly allowedFitsCount: number;
  readonly totalPotentialGapCount: number;
  readonly recommendedTags: readonly string[];
}

export interface CrossSiteSnippetInput {
  /** Raw draft text (may include `[text]{#id}` destination markup). */
  readonly text: string;
  /** Optional paired heading title (front-matter `title:`) for titled wing modules. */
  readonly title?: string;
  /** Optional version group key (front-matter `group:`) linking length variants of the same text. */
  readonly group?: string;
  /** Optional soft-hyphenated version of `text` (used for multi-line block pools). */
  readonly hyphenatedText?: string;
  /** Sections/tags the author currently allows this snippet to occupy. */
  readonly allowedTags?: readonly string[];
  readonly id?: string;
  /** Optional custom display labels per tag (falls back to region catalog labels). */
  readonly poolLabels?: Readonly<Record<string, string>>;
}

function extractDestinations(rawText: string): Set<string> {
  const found = new Set<string>();
  for (const match of rawText.matchAll(/\[([^[\]]+)\]\{#([\w-]+)\}/g)) {
    if (match[2]) found.add(match[2]);
  }
  return found;
}

function sectionMatchRank(status: SnippetSectionStatus): number {
  switch (status) {
    case "fills-gaps": return 0;
    case "fits": return 1;
    case "needs-title": return 2;
    case "needs-links": return 3;
    case "close": return 4;
    case "no-fit": return 5;
  }
}

/** Evaluate a single text snippet against EVERY content pool in `spec`, reporting
 *  which sections it covers (and which outstanding gaps it closes) so the author can
 *  freely write text first and select which sections it is allowed to occupy. */
export function evaluateSnippetAcrossSite(
  input: CrossSiteSnippetInput,
  spec: SiteSpec,
  snapshots: readonly RegionGeometrySnapshot[],
  audit: SiteAuditReport,
  measurer: Measurer,
): CrossSiteSnippetEvaluation {
  const catalog = describeSiteCatalog(spec);
  const regionByName = new Map(catalog.regions.map(region => [region.name, region]));
  const allowedSet = new Set(input.allowedTags ?? []);
  const destinationsFound = extractDestinations(input.text);
  const plain = stripDestinationMarkup(input.text).trim();
  const visible = plain.replaceAll("\u00AD", "");
  const chars = visible.length;
  const words = visible ? visible.split(/\s+/).length : 0;

  const matches: SnippetSectionMatch[] = [];

  for (const pool of catalog.pools) {
    // Protect single-identity `name` pool unless explicitly selected on this snippet.
    if (pool.tag === "name" && !allowedSet.has("name")) continue;

    const poolRegions = pool.regions
      .map(name => regionByName.get(name))
      .filter((r): r is NonNullable<typeof r> => r !== undefined);
    const label = input.poolLabels?.[pool.tag]
      ?? (poolRegions.length === 1 ? poolRegions[0]!.label : pool.tag.split("-").map(p => p[0]!.toUpperCase() + p.slice(1)).join(" "));

    const requiredDestinations = [...new Set(poolRegions.flatMap(r => r.requiredDestinations ?? []))];
    const missingDestinations = requiredDestinations.filter(dest => !destinationsFound.has(dest));

    const textForPool = pool.mode === "block" && input.hyphenatedText !== undefined
      ? input.hyphenatedText
      : input.text;

    const evaluation = evaluateDraft(
      { text: textForPool, title: input.title, group: input.group, tags: [pool.tag], id: input.id, destinations: [...destinationsFound] },
      snapshots,
      audit,
      measurer,
    );

    const bestFill = evaluation.slots.length
      ? Math.max(...evaluation.slots.map(slot => (slot.status === "fills-gap" || slot.status === "fits" ? slot.fill : Math.min(1, slot.fill))))
      : 0;

    let status: SnippetSectionStatus;
    let guidance = evaluation.guidance;

    if (!chars) {
      status = "no-fit";
      guidance = "Type or paste text to test fit.";
    } else if (missingDestinations.length > 0 && (evaluation.fillsGapCount > 0 || evaluation.fitsCount > 0)) {
      status = "needs-links";
      guidance = `Length fits, but needs ${missingDestinations.map(d => `[...]{#${d}}`).join(", ")} links.`;
    } else if (missingDestinations.length > 0) {
      status = "needs-links";
      guidance = `Needs ${missingDestinations.map(d => `[...]{#${d}}`).join(", ")} links. ${evaluation.guidance}`;
    } else if (evaluation.fillsGapCount > 0) {
      status = "fills-gaps";
    } else if (evaluation.fitsCount > 0) {
      status = "fits";
    } else if (evaluation.needsTitleCount > 0) {
      status = "needs-title";
    } else {
      // Check if any slot is within ~25% (or <= 12 chars) of fitting cleanly.
      const near = evaluation.slots.some(slot => {
        if (slot.status !== "too-long" && slot.status !== "underfilled") return false;
        const absDelta = Math.abs(slot.charDelta);
        return absDelta <= Math.max(12, Math.round(chars * 0.25));
      });
      status = near ? "close" : "no-fit";
    }

    matches.push({
      tag: pool.tag,
      label,
      regions: pool.regions,
      mode: pool.mode,
      flexibleWidth: pool.flexibleWidth,
      requiresTitle: pool.requiresTitle,
      pairedHeadingRegions: pool.pairedHeadingRegions,
      allowed: allowedSet.has(pool.tag),
      status,
      fillsGapCount: missingDestinations.length > 0 ? 0 : evaluation.fillsGapCount,
      fitsCount: missingDestinations.length > 0 ? 0 : evaluation.fitsCount,
      totalSlots: evaluation.slots.length,
      bestFill: round3(bestFill),
      missingDestinations,
      guidance,
      evaluation,
    });
  }

  matches.sort((a, b) => {
    const rankDiff = sectionMatchRank(a.status) - sectionMatchRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    if (b.fillsGapCount !== a.fillsGapCount) return b.fillsGapCount - a.fillsGapCount;
    if (b.fitsCount !== a.fitsCount) return b.fitsCount - a.fitsCount;
    if (a.allowed !== b.allowed) return a.allowed ? -1 : 1;
    return a.label.localeCompare(b.label);
  });

  const allowedMatches = matches.filter(m => m.allowed);
  const allowedFillsGapCount = allowedMatches.reduce((sum, m) => sum + m.fillsGapCount, 0);
  const allowedFitsCount = allowedMatches.reduce((sum, m) => sum + m.fillsGapCount + m.fitsCount, 0);
  const totalPotentialGapCount = matches.reduce((sum, m) => sum + m.fillsGapCount, 0);
  const recommendedTags = matches.filter(m => m.status === "fills-gaps").map(m => m.tag);

  return {
    chars,
    words,
    matches,
    allowedFillsGapCount,
    allowedFitsCount,
    totalPotentialGapCount,
    recommendedTags,
  };
}

/** Find existing snippets NOT yet tagged with `poolTag` that already fit and close
 *  uncovered slots in each outstanding length bucket of `poolTag` (respecting required
 *  destinations, coupled `titleOf` heading widths, and same-viewport version-group limits). */
export function suggestSourcesForPoolBuckets(
  poolTag: string,
  spec: SiteSpec,
  snapshots: readonly RegionGeometrySnapshot[],
  audit: SiteAuditReport,
  collection: Collection,
  measurer: Measurer,
): Map<string, BucketSuggestion[]> {
  const byBucket = new Map<string, BucketSuggestion[]>();
  const poolAudit = audit.pools.find(pool => pool.tag === poolTag);
  if (!poolAudit || !poolAudit.buckets.length) return byBucket;
  for (const bucket of poolAudit.buckets) byBucket.set(bucket.id, []);

  const catalog = describeSiteCatalog(spec);
  const regionByName = new Map(catalog.regions.map(region => [region.name, region]));
  const poolMeta = catalog.pools.find(pool => pool.tag === poolTag);
  const poolRegions = (poolMeta?.regions ?? poolAudit.regions)
    .map(name => regionByName.get(name))
    .filter((r): r is NonNullable<typeof r> => r !== undefined);
  const requiredDestinations = [...new Set(poolRegions.flatMap(r => r.requiredDestinations ?? []))];

  const uncoveredKeys = new Set<string>();
  for (const bucket of poolAudit.buckets) {
    for (const key of bucket.slotKeys) uncoveredKeys.add(key);
  }
  if (!uncoveredKeys.size) return byBucket;

  // Include both the uncovered body/line snapshots and their paired `titleOf` heading snapshots.
  const headingByBody = new Map<string, string>();
  for (const pair of audit.pairs) headingByBody.set(pair.body, pair.heading);
  const snapByKey = new Map<string, RegionGeometrySnapshot>();
  for (const snap of snapshots) {
    snapByKey.set(slotKey(snap.recipe, snap.viewport, snap.region), snap);
  }

  const evalSnaps: RegionGeometrySnapshot[] = [];
  const addedSnapKeys = new Set<string>();
  let anyTrackToFill = false;
  for (const key of uncoveredKeys) {
    const snap = snapByKey.get(key);
    if (!snap) continue;
    if (snap.trackToFill) anyTrackToFill = true;
    if (!addedSnapKeys.has(key)) {
      addedSnapKeys.add(key);
      evalSnaps.push(snap);
    }
    const headingName = headingByBody.get(snap.region);
    if (headingName) {
      const hKey = slotKey(snap.recipe, snap.viewport, headingName);
      const hSnap = snapByKey.get(hKey);
      if (hSnap && !addedSnapKeys.has(hKey)) {
        addedSnapKeys.add(hKey);
        evalSnaps.push(hSnap);
      }
    }
  }
  if (!evalSnaps.length) return byBucket;

  const poolMinChars = Math.min(...poolAudit.buckets.map(b => b.minChars));
  const poolMaxChars = Math.max(...poolAudit.buckets.map(b => b.maxChars));
  const skipLengthPreFilter = poolAudit.flexibleWidth || anyTrackToFill;

  for (const source of collection.sources) {
    if (source.tags.includes(poolTag)) continue;
    if (poolTag !== "name" && source.tags.includes("name")) continue;
    if (requiredDestinations.length > 0) {
      const dests = new Set(sourceDestinations(source));
      if (requiredDestinations.some(req => !dests.has(req))) continue;
    }

    const text = sourceText(source);
    const chars = visibleLength(text);
    if (!chars) continue;
    if (!skipLengthPreFilter && (chars < poolMinChars * 0.45 - 8 || chars > poolMaxChars * 1.65 + 12)) {
      continue;
    }

    const group = sourceGroup(source);
    let evaluation: DraftEvaluation;
    try {
      evaluation = evaluateDraft(
        {
          text,
          ...(source.title ? { title: source.title } : {}),
          group,
          tags: [poolTag],
          id: source.id,
        },
        evalSnaps,
        audit,
        measurer,
      );
    } catch {
      continue;
    }

    const filledKeys = new Set<string>();
    for (const slot of evaluation.slots) {
      if (slot.status === "fills-gap") {
        filledKeys.add(slotKey(slot.recipe, slot.viewport, slot.region));
      }
    }
    if (!filledKeys.size) continue;

    for (const bucket of poolAudit.buckets) {
      let closesBucketSlots = 0;
      for (const key of bucket.slotKeys) {
        if (filledKeys.has(key)) closesBucketSlots++;
      }
      if (closesBucketSlots > 0) {
        byBucket.get(bucket.id)!.push({
          sourceId: source.id,
          sourceGroup: group,
          chars,
          currentTags: [...source.tags],
          ...(source.title ? { title: source.title } : {}),
          closesBucketSlots,
          closesPoolSlots: filledKeys.size,
        });
      }
    }
  }

  for (const list of byBucket.values()) {
    list.sort((a, b) =>
      b.closesBucketSlots - a.closesBucketSlots
      || b.closesPoolSlots - a.closesPoolSlots
      || a.currentTags.length - b.currentTags.length
      || a.sourceId.localeCompare(b.sourceId),
    );
  }

  return byBucket;
}
