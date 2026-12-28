/* The composition: one topological pass fits every visible region of the label
   at the shared text scale, in the exact order their geometry depends on each
   other, and checks the painted result:
     1. Basis phase: intrinsic top rows (`intro` / `hero-ribbon`) and the center
        white panel (`name` + intrinsic stack `topics`/`features` budgeted to
        stay within the viewport canvas) settle the exact middle-band height.
     2. Follow phase: flanking rails, side notes, shouts, and outer wings fit
        into the settled middle band (with `contain: size` ensuring they never
        push the band taller).
     3. Remainder phase: `story` (`1fr`) and `footer` fill the remaining canvas.

   startComposition owns the regions, the measurer and the page listeners;
   main.ts starts it. */
import { expandListSources, flowPool, regionPool, sourceGroup, sourceParts, sourceText } from "./collection.ts";
import type { Collection, Source } from "./collection.ts";
import { contentSize, outerBlockSize, readLineBounds } from "./fit-geometry.ts";
import { FIT_TOLERANCE, fitProfiles } from "./fit-rules.ts";
import type { FitProfileName, SeenCounts } from "./fit-rules.ts";
import { containedSource, fitCandidates } from "./fit-search.ts";
import type { Fit, FitInput } from "./fit-search.ts";
import { fitColumn, fitIntrinsicStack } from "./column-search.ts";
import type { ColumnFit, ColumnInput, IntrinsicMember } from "./column-search.ts";
import { fitFlow } from "./flow-search.ts";
import type { FlowFit, FlowInput, FlowSource } from "./flow-search.ts";
import { columnGap, regionGap } from "./coverage.ts";
import type { CoverageGap } from "./coverage.ts";
import { regionPhase } from "./layout-spec.ts";
import type { FitPhase, FlowSpec, RecipeSpec, RegionOverride, SiteSpec } from "./layout-spec.ts";
import type { SpacingQuality } from "./line-breaks.ts";
import {
  createColumn,
  createRegion,
  createStack,
  LINK_GROUP_ATTRIBUTE,
  overrideLineBounds,
  readColumnInput,
  readFitInput,
} from "./region.ts";
import type { Column, IntrinsicStack, Region, RegionSource } from "./region.ts";
import { applyFit, overflowsRegion, renderLines, restoreRegion, showPassage } from "./render.ts";
import { site as defaultSite } from "./site.ts";
import type { Measurer, MeasurementStats } from "./text-measure.ts";
import { readTextScaleRecipe, textScaleForViewport } from "./text-scale.ts";

export interface NoFitReport {
  region: string;
  status: "no-fit";
  /** The passage shown in the gap at natural spacing. */
  source: string;
  available: { inline: number; block: number };
  candidates: number;
  tags: string[];
  sourceLengths: [number, number];
  fontSize: number;
  lineBounds: [number, number] | null;
}

export interface FitReport {
  region: string;
  status: "filled" | "underfilled";
  source: string;
  /** For a column member, the column's fill. */
  fill: number;
  lastLineFill: number;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  lines: number;
  /** The recipe's line bounds when the region's size follows its fit. */
  lineBounds: [number, number] | null;
  /** The column or intrinsic stack the region shares, when composed with it. */
  column: string | null;
  /** Word-spacing quality when the optimal breaker chose the lines; null for greedy wrapping. */
  spacing: SpacingQuality | null;
  /** The total score and each penalty's share of it, in points. */
  score: number;
  terms: Record<string, number>;
}

export type RegionReport = NoFitReport | FitReport;

export interface ColumnReport {
  column: string;
  /** Composed: the members share the column. Designed: each fills exactly its designed share. */
  status: "composed" | "designed";
  height: number;
  used: number;
  /** Height whole lines leave, shared between the column's blocks. */
  residual: number;
  /** The leading factor the members share; null when designed. */
  leadingFactor: number | null;
  shares: Record<string, number>;
  designedShares: Record<string, number>;
  /** The column's own penalties; each member's are on its region report. */
  score: number | null;
  terms: Record<string, number>;
}

export interface FlowReport {
  flow: string;
  status: "composed" | "no-fit";
  height: number;
  used: number;
  residual: number;
  fill: number;
  leadingFactor: number | null;
  items: { source: string; title: string; lines: number }[];
  score: number | null;
  terms: Record<string, number>;
}

export interface CompositionReport {
  layout: string;
  complete: boolean;
  reason: string | null;
  durationMs: number;
  /** One multiplier shared by every type role, including identity and navigation. */
  textScale: number;
  cache: MeasurementStats;
  width: number;
  overflowRegions: string[];
  regions: RegionReport[];
  columns: ColumnReport[];
  flows: FlowReport[];
}

/** Unused height that copy could fill, at the last composition's geometry. */
export interface CoverageReport {
  layout: string;
  gaps: CoverageGap[];
}

/** The development API on window; debug information is never added to the normal UI. */
export interface LabelComposition {
  refit(): CompositionReport;
  report(): CompositionReport | null;
  /** Where the last composition left height that more copy could fill, and what would fill it. */
  coverage(): CoverageReport;
  /** The measurer this composition uses, for development checks. */
  readonly measurer: Measurer;
  /** Stop following resizes, font loads and selection changes. */
  stop(): void;
}

declare global {
  interface Window {
    labelComposition: LabelComposition;
  }
}

export interface CompositionOptions {
  /** The compiled collection; null keeps each region's rendered passage as its only candidate. */
  collection: Collection | null;
  measurer: Measurer;
  /** Declarative site spec driving recipes, phases, and ribbon geometry; defaults to src/site.ts. */
  site?: SiteSpec;
  /** A position in [0, count) among the good fits (optionally keyed by region name); the default takes the best. */
  pick?: (count: number, region?: string) => number;
  /** Prior-visit seen counts per version group; lesser-seen good fits are prioritized before `pick`. */
  seen?: SeenCounts;
  /** Per-visit seed for expanding list-backed sources into shuffled prefixes; defaults to 0. */
  seed?: number;
  /** Outline regions with their source and fill, and log a table per composition. */
  debug?: boolean;
}

const round = (value: number, digits: number): number => Number(value.toFixed(digits));

/** Legacy rank ordering when no matching declarative recipe is present (e.g. ad-hoc fixtures). */
function fallbackRanks(regions: readonly Region[]): Region[][] {
  const ranks: Region[][] = [[], [], []];
  for (const region of regions) {
    const rank = region.element.dataset.fitMode === "line" ? 1 : readLineBounds(getComputedStyle(region.element)) ? 0 : 2;
    ranks[rank]!.push(region);
  }
  return ranks.filter(rank => rank.length);
}

/** Topological phases for a declarative recipe: basis -> follow -> remainder. */
function recipePhases(spec: SiteSpec, recipe: RecipeSpec, active: readonly Region[]): { phase: FitPhase; regions: Region[] }[] {
  const buckets: Record<FitPhase, Region[]> = { basis: [], follow: [], remainder: [] };
  for (const region of active) {
    const phase = regionPhase(spec, recipe, region.name);
    buckets[phase].push(region);
  }
  return (["basis", "follow", "remainder"] as const)
    .map(phase => ({ phase, regions: buckets[phase] }))
    .filter(group => group.regions.length > 0);
}

/** Compute the maximum text height an intrinsic stack may consume inside its basis area
 *  without pushing the canvas past `100svh` or squeezing `fill` rows below their minimum. */
function stackTextBudget(label: HTMLElement, recipe: RecipeSpec, basisArea: string, stack: IntrinsicStack): number {
  const canvasHeight = label.getBoundingClientRect().height;
  let reservedRows = 0;

  recipe.rows.forEach((track, rowIndex) => {
    const rowAreas = recipe.areas[rowIndex] ?? [];
    // Rows that the basis area itself occupies (including rows it spans, like `shout` + `panel`)
    // belong to the basis area's budget and must not be subtracted.
    if (rowAreas.includes(basisArea)) return;
    if (track.kind === "fill") {
      reservedRows += track.minPx ?? 0;
      return;
    }
    // Find a visible top-level area that occupies only this row to measure its settled height.
    const uniqueAreas = new Set(rowAreas);
    for (const area of uniqueAreas) {
      const spansOther = recipe.areas.some((other, otherIndex) => otherIndex !== rowIndex && other.includes(area));
      if (spansOther) continue;
      const node = label.querySelector<HTMLElement>(`[data-area="${area}"]`);
      if (node && node.getClientRects().length > 0) {
        reservedRows += node.getBoundingClientRect().height;
        return;
      }
    }
  });

  const maxBasisHeight = Math.max(0, canvasHeight - reservedRows);
  const basisEl = label.querySelector<HTMLElement>(`[data-area="${basisArea}"]`);
  if (!basisEl) return maxBasisHeight;

  const basisStyle = getComputedStyle(basisEl);
  const basisPadding = (parseFloat(basisStyle.paddingTop) || 0) + (parseFloat(basisStyle.paddingBottom) || 0)
    + (parseFloat(basisStyle.borderTopWidth) || 0) + (parseFloat(basisStyle.borderBottomWidth) || 0);
  const basisGap = parseFloat(basisStyle.rowGap) || 0;
  let siblingsHeight = 0;
  let visibleChildren = 0;
  for (const child of basisEl.children) {
    if (child.getClientRects().length === 0) continue;
    visibleChildren++;
    if (child !== stack.element) siblingsHeight += child.getBoundingClientRect().height;
  }
  const basisGaps = basisGap * Math.max(0, visibleChildren - 1);
  const stackStyle = getComputedStyle(stack.element);
  const stackGap = (parseFloat(stackStyle.rowGap) || 0) * Math.max(0, stack.members.length - 1);
  const memberEdges = stack.members.reduce((sum, member) => sum + outerBlockSize(getComputedStyle(member.element), 0), 0);

  return Math.max(0, maxBasisHeight - basisPadding - basisGaps - siblingsHeight - stackGap - memberEdges);
}

interface FlowContainer {
  readonly name: string;
  readonly element: HTMLElement;
  readonly spec: FlowSpec;
  readonly sources: readonly FlowSource[];
  readonly sourceById: ReadonlyMap<string, Source>;
  readonly initialHTML: string;
  renderedKey: string;
  renderedGroups: string[];
}

function createFlowContainer(element: HTMLElement, spec: FlowSpec, collection: Collection | null): FlowContainer {
  const name = element.dataset.fitFlow ?? "(unnamed)";
  const pool = collection?.flows?.[name] ? flowPool(collection, name) : { defaultId: "", sources: [] as Source[] };
  const sourceById = new Map<string, Source>();
  const sources: FlowSource[] = [];
  for (const source of pool.sources) {
    if (!source.title?.trim()) continue;
    const text = sourceText(source);
    if (!text.trim()) continue;
    sourceById.set(source.id, source);
    sources.push({
      id: source.id,
      group: sourceGroup(source),
      title: source.title,
      text,
    });
  }
  return { name, element, spec, sources, sourceById, initialHTML: element.innerHTML, renderedKey: "", renderedGroups: [] };
}

function readFlowInput(flow: FlowContainer): FlowInput | null {
  const containerStyle = getComputedStyle(flow.element);
  const space = contentSize(containerStyle);
  if (space.inline <= 1 || space.block <= 1) return null;
  const gap = parseFloat(containerStyle.rowGap) || 0;

  let headingEl = flow.element.querySelector<HTMLElement>("[data-fit-flow-heading]");
  let bodyEl = flow.element.querySelector<HTMLElement>("[data-fit-flow-body]");
  const tempNodes: HTMLElement[] = [];
  if (!headingEl) {
    headingEl = document.createElement(flow.spec.headingTag ?? "h2");
    headingEl.className = flow.spec.headingClassName;
    headingEl.setAttribute("data-fit-flow-heading", "");
    headingEl.innerHTML = `<p data-fit-text>H</p>`;
    flow.element.appendChild(headingEl);
    tempNodes.push(headingEl);
  }
  if (!bodyEl) {
    bodyEl = document.createElement(flow.spec.bodyTag ?? "div");
    bodyEl.className = flow.spec.bodyClassName;
    bodyEl.setAttribute("data-fit-flow-body", "");
    bodyEl.innerHTML = `<p data-fit-text>Body</p>`;
    flow.element.appendChild(bodyEl);
    tempNodes.push(bodyEl);
  }

  const hStyle = getComputedStyle(headingEl);
  const bStyle = getComputedStyle(bodyEl);
  const hSize = parseFloat(hStyle.fontSize) || 12;
  const hLineHeight = parseFloat(hStyle.lineHeight) || hSize;
  const hOuter = outerBlockSize(hStyle, hLineHeight);
  const bSize = parseFloat(bStyle.fontSize) || 10;
  const bLineHeight = parseFloat(bStyle.lineHeight) || bSize * 1.15;
  const bOuterEdges = outerBlockSize(bStyle, 0);
  const dividerEl = flow.element.querySelector<HTMLElement>(".wing-divider");
  const dividerHeight = dividerEl ? Math.max(1, dividerEl.getBoundingClientRect().height) : 1;
  const lang = flow.element.closest<HTMLElement>("[lang]")?.lang || document.documentElement.lang || "en";

  const headingProfileName: FitProfileName = flow.spec.headingProfile ?? "label";
  const bodyProfileName: FitProfileName = flow.spec.bodyProfile ?? "note";

  const input: FlowInput = {
    name: flow.name,
    inline: space.inline,
    block: space.block,
    gap,
    dividerHeight,
    heading: {
      style: { fontStyle: hStyle.fontStyle, fontWeight: hStyle.fontWeight, fontFamily: hStyle.fontFamily, textTransform: hStyle.textTransform },
      size: hSize,
      baseTracking: parseFloat(hStyle.letterSpacing) || 0,
      baseLeading: hLineHeight / hSize,
      profile: fitProfiles[headingProfileName],
      language: lang,
      outerHeight: hOuter,
    },
    body: {
      style: { fontStyle: bStyle.fontStyle, fontWeight: bStyle.fontWeight, fontFamily: bStyle.fontFamily, textTransform: bStyle.textTransform },
      size: bSize,
      baseTracking: parseFloat(bStyle.letterSpacing) || 0,
      baseLeading: bLineHeight / bSize,
      profile: fitProfiles[bodyProfileName],
      optimizeBreaks: bStyle.textAlign === "justify",
      language: lang,
      outerEdges: bOuterEdges,
    },
    minItems: flow.spec.minItems ?? 1,
    maxItems: flow.spec.maxItems ?? 5,
    ...(flow.spec.itemCounts ? { itemCounts: flow.spec.itemCounts } : {}),
    sources: flow.sources,
  };

  for (const node of tempNodes) node.remove();
  return input;
}

function applyFlowFit(flow: FlowContainer, fit: FlowFit): void {
  const key = JSON.stringify([
    fit.leadingPx,
    fit.items.map(item => [
      item.sourceId,
      item.headingFit.tracking,
      item.bodyFit.tracking,
      item.bodyFit.layout?.lines.map(l => [l.start, l.end, l.wordSpacing, l.hyphenated]),
    ]),
  ]);
  flow.element.dataset.fitFlowStatus = fit.status;
  flow.element.dataset.fitFlowItems = String(fit.items.length);
  flow.renderedGroups = fit.items.map(item => item.sourceGroup);
  if (flow.renderedKey === key) return;
  flow.renderedKey = key;

  const frag = document.createDocumentFragment();
  const hTag = flow.spec.headingTag ?? "h2";
  const bTag = flow.spec.bodyTag ?? "div";
  const dividerClass = flow.spec.dividerClassName ?? "wing-divider";

  fit.items.forEach((item, index) => {
    if (index > 0) {
      const hr = document.createElement("hr");
      hr.className = dividerClass;
      hr.setAttribute("aria-hidden", "true");
      frag.appendChild(hr);
    }

    const headingEl = document.createElement(hTag);
    headingEl.className = flow.spec.headingClassName;
    headingEl.setAttribute("data-fit-flow-heading", "");
    headingEl.dataset.fitSource = item.sourceId;
    const hText = document.createElement("p");
    hText.setAttribute("data-fit-text", "");
    hText.style.setProperty("--fit-letter-spacing", `${item.headingFit.tracking}px`);
    hText.textContent = item.title;
    headingEl.appendChild(hText);
    frag.appendChild(headingEl);

    const bodyEl = document.createElement(bTag);
    bodyEl.className = flow.spec.bodyClassName;
    bodyEl.setAttribute("data-fit-flow-body", "");
    bodyEl.dataset.fitSource = item.sourceId;
    const bText = document.createElement("p");
    bText.setAttribute("data-fit-text", "");
    bText.style.setProperty("--fit-line-height", `${fit.leadingPx}px`);
    bText.style.setProperty("--fit-letter-spacing", `${item.bodyFit.tracking}px`);

    const compiledSource = flow.sourceById.get(item.sourceId);
    const parts = compiledSource ? sourceParts(compiledSource) : [{ text: "" }];
    const plainText = parts.map(p => p.text).join("");
    if (item.bodyFit.layout) {
      const tempRegionSource: RegionSource = {
        id: item.sourceId,
        group: item.sourceGroup,
        fragment: document.createDocumentFragment(),
        parts,
        text: plainText,
      };
      bText.appendChild(renderLines(tempRegionSource, item.bodyFit.layout));
    } else {
      bText.textContent = plainText.replaceAll("\u00AD", "");
    }
    bodyEl.appendChild(bText);
    frag.appendChild(bodyEl);
  });

  flow.element.replaceChildren(frag);
}

function restoreFlow(flow: FlowContainer): void {
  if (flow.renderedKey) {
    flow.element.innerHTML = flow.initialHTML;
    flow.renderedKey = "";
    flow.renderedGroups = [];
  }
  delete flow.element.dataset.fitFlowStatus;
  delete flow.element.dataset.fitFlowItems;
}

function overflowsFlow(flow: FlowContainer): boolean {
  const el = flow.element;
  if (el.getClientRects().length === 0) return false;
  if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) return true;
  const hostRect = el.getBoundingClientRect();
  for (const child of el.querySelectorAll<HTMLElement>("[data-fit-flow-heading] [data-fit-text]")) {
    const r = child.getBoundingClientRect();
    if (r.width > hostRect.width + 1) return true;
  }
  return false;
}

export function startComposition(
  label: HTMLElement,
  { collection, measurer, site = defaultSite, pick, seen, seed = 0, debug = false }: CompositionOptions,
): LabelComposition {
  // Identity and navigation keep their structure. Only marked text leaves vary.
  // Each region draws from the sources carrying any of its tags.
  const regions: Region[] = [...label.querySelectorAll<HTMLElement>("[data-fit]")]
    .map(element => {
      const name = element.dataset.fit ?? "";
      const ribbon = site.regions[name]?.ribbon ?? null;
      if (!collection) return createRegion(element, {}, ribbon);
      const pool = regionPool(collection, name);
      return createRegion(element, { defaultId: pool.defaultId, sources: expandListSources(pool.sources, seed) }, ribbon);
    });
  const flows: FlowContainer[] = [...label.querySelectorAll<HTMLElement>("[data-fit-flow]")]
    .map(element => {
      const name = element.dataset.fitFlow ?? "";
      const spec = site.flows?.[name];
      return spec ? createFlowContainer(element, spec, collection) : null;
    })
    .filter((flow): flow is FlowContainer => flow !== null);
  const regionsByName = new Map(regions.map(region => [region.name, region] as const));
  const titleHeadingByBody = new Map<Region, Region>();
  const titleHeadings = new Set<Region>();
  for (const region of regions) {
    const targetName = site.regions[region.name]?.titleOf;
    if (!targetName) continue;
    const bodyRegion = regionsByName.get(targetName);
    if (!bodyRegion) continue;
    titleHeadings.add(region);
    titleHeadingByBody.set(bodyRegion, region);
  }
  const columns: Column[] = [...label.querySelectorAll<HTMLElement>("[data-fit-column]")].map(element => createColumn(element, regions));
  const stacks: IntrinsicStack[] = [...label.querySelectorAll<HTMLElement>("[data-fit-stack]")].map(element => createStack(element, regions));
  const columnOf = new Map(columns.flatMap(column => column.members.map(member => [member, column] as const)));
  const stackOf = new Map(stacks.flatMap(stack => stack.members.map(member => [member, stack] as const)));
  let lastReport: CompositionReport | null = null;
  let lastWarning: string | null = null;
  // What the last pass fitted, for the coverage report.
  let lastRegions = new Map<Region, { input: FitInput; used: number }>();
  let lastColumns = new Map<Column, { input: ColumnInput; used: number }>();
  let frame: number | undefined;
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  let lastResizeAt = -Infinity;
  let fittedSelection = false;
  let measuredWidth = label.getBoundingClientRect().width;
  let measuredHeight = label.getBoundingClientRect().height;
  if (debug) document.body.dataset.fitDebug = "";

  function selectedRegions(): Set<Region> {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return new Set();
    return new Set(regions.filter(region => selection.containsNode(region.target, true)));
  }

  function noFitReport(region: Region, input: FitInput): NoFitReport {
    const lengths = region.sources.map(source => source.text.replaceAll("­", "").length);
    return {
      region: region.name, status: "no-fit", source: region.rendered,
      available: { inline: round(input.inline, 1), block: round(input.block, 1) },
      candidates: region.sources.length, tags: collection?.regions[region.name]?.tags ?? [],
      sourceLengths: lengths.length ? [Math.min(...lengths), Math.max(...lengths)] : [0, 0],
      fontSize: round(input.size, 2),
      lineBounds: input.lineBounds ? [input.lineBounds.min, input.lineBounds.max] : null,
    };
  }

  function fitReport(region: Region, fit: Fit, column: string | null): FitReport {
    return {
      region: region.name, status: fit.status, source: fit.sourceId,
      fill: round(fit.fill, 3),
      lastLineFill: round(fit.lastLineFill, 3),
      fontSize: round(fit.size, 2),
      lineHeight: round(fit.leadingPx, 2),
      letterSpacing: round(fit.tracking, 3),
      lines: fit.lines,
      lineBounds: fit.lineBounds ? [fit.lineBounds.min, fit.lineBounds.max] : null,
      column,
      spacing: fit.layout ? {
        meanStretch: round(fit.layout.spacing.meanStretch, 3),
        maxStretch: round(fit.layout.spacing.maxStretch, 3),
        maxGap: round(fit.layout.spacing.maxGap, 3),
        rivers: fit.layout.spacing.rivers,
        short: fit.layout.spacing.short,
        hyphens: fit.layout.spacing.hyphens,
      } : null,
      score: round(fit.score, 2),
      terms: Object.fromEntries(Object.entries(fit.terms).map(([name, value]) => [name, round(value, 2)])),
    };
  }

  function columnReport(column: Column, input: ColumnInput, fit: ColumnFit | null, used: number): ColumnReport {
    const byMember = (values: readonly number[]) => Object.fromEntries(column.members.map((member, index) => [member.name, round(values[index]!, 3)]));
    return {
      column: column.name, status: fit ? "composed" : "designed",
      height: round(input.height, 1), used: round(used, 1), residual: round(Math.max(0, input.height - used), 1),
      leadingFactor: fit ? round(fit.leadingFactor, 4) : null,
      shares: byMember(fit ? fit.shares : column.members.map(member => (lastRegions.get(member)?.used ?? 0) / input.height)),
      designedShares: byMember(input.members.map(member => member.share)),
      score: fit ? round(fit.score, 2) : null,
      terms: fit ? Object.fromEntries(Object.entries(fit.terms).map(([name, value]) => [name, round(value, 2)])) : {},
    };
  }

  function refit(): CompositionReport {
    const started = performance.now();
    const results: RegionReport[] = [];
    const columnResults: ColumnReport[] = [];
    const flowResults: FlowReport[] = [];
    const selected = selectedRegions();
    fittedSelection = selected.size > 0;
    let overflowRegions: string[] = [];
    let textScale = 1;
    // CSS selects the active recipe via `@media`; look up its declarative metadata from `site`.
    const layoutName = getComputedStyle(label).getPropertyValue("--layout-name").trim();
    label.dataset.layout = layoutName;
    const activeRecipe = site.recipes.find(recipe => recipe.name === layoutName) ?? null;
    const active = regions.filter(region => region.element.getClientRects().length > 0);
    const activeFlows = flows.filter(flow => flow.element.getClientRects().length > 0);
    for (const region of regions) {
      if (!active.includes(region)) restoreRegion(region, { keepPassage: selected.has(region) });
    }
    for (const flow of flows) {
      if (!activeFlows.includes(flow)) restoreFlow(flow);
    }
    for (const column of columns) {
      if (!column.members.every(member => active.includes(member))) {
        delete column.element.dataset.fitColumnStatus;
      }
    }
    // Measure viewport scale BEFORE setting data-composition="canvas", because activating
    // nowrap on unfitted line regions (like a wide SSR footer) can transiently overflow
    // narrow mobile viewports and cause mobile browsers to zoom out window.innerWidth.
    const measureTextScale = (): number => textScaleForViewport(
      { width: window.innerWidth, height: window.innerHeight },
      readTextScaleRecipe(getComputedStyle(label)),
    );
    textScale = measureTextScale();
    label.dataset.composition = "canvas";
    label.dataset.compositionStatus = "complete";
    delete label.dataset.compositionReason;
    measurer.beginPass();
    try {
      label.style.setProperty("--text-scale", String(textScale));
      // Activating the canvas can change scrollbar space. If that changes the
      // width, discard the old measurements and fit again.
      for (let pass = 0; pass < 3; pass++) {
        const widthBefore = label.getBoundingClientRect().width;
        results.length = 0;
        columnResults.length = 0;
        flowResults.length = 0;
        lastRegions = new Map();
        lastColumns = new Map();
        // A source (and any length version sharing its group) appears in at most one region. Selected passages keep theirs.
        const groupOfRendered = (region: Region): string =>
          region.sources.find(source => source.id === region.rendered)?.group ?? region.rendered;
        const used = new Set(active.filter(region => selected.has(region)).map(groupOfRendered));

        const pickFor = (name: string): ((count: number) => number) | undefined =>
          pick ? (count: number) => pick(count, name) : undefined;

        const overrideFor = (region: Region): RegionOverride | undefined => activeRecipe?.overrides?.[region.name];

        const fitAlone = (
          region: Region,
          input: FitInput,
          { preserveGeometry, override, headingInput }: {
            preserveGeometry: boolean;
            override?: RegionOverride;
            headingInput?: { heading: Region; input: FitInput };
          },
        ): void => {
          const heading = headingInput?.heading;
          const only = selected.has(region)
            ? region.rendered
            : (heading && selected.has(heading) ? heading.rendered : null);

          let effectiveInput = input;
          const headingFits = new Map<string, Fit>();
          const headingSourcesById = new Map<string, { id: string; text: string }>();
          if (headingInput) {
            for (const source of headingInput.input.sources) {
              headingSourcesById.set(source.id, source);
            }
            // Only sources carrying a title that fits the paired heading's single-line
            // measure may fill this titled body module.
            const validBodySources = input.sources.filter(source => {
              if (only !== null ? source.id !== only : (used.has(source.id) || used.has(sourceGroup(source)))) return false;
              const hs = headingSourcesById.get(source.id);
              if (!hs) return false;
              const hFit = fitCandidates({ ...headingInput.input, sources: [hs] }, measurer);
              if (!hFit) return false;
              headingFits.set(source.id, hFit);
              return true;
            });
            effectiveInput = { ...input, sources: validBodySources };
          }

          let fit: Fit | null = null;
          // For single intrinsic line-bounded regions with a target line count, use the
          // target-aware intrinsic selector so 1px resizes stay stable instead of jittering.
          const regionPick = pickFor(region.name);
          if (effectiveInput.mode === "block" && effectiveInput.lineBounds && override?.targetLines !== undefined && effectiveInput.lineBounds.min < effectiveInput.lineBounds.max) {
            const pinned = only ? new Map([[region.name, only]]) : new Map<string, string>();
            const stacked = fitIntrinsicStack(
              { name: region.name, maxHeight: Infinity, members: [{ input: effectiveInput, lines: effectiveInput.lineBounds, targetLines: override.targetLines }] },
              measurer,
              { exclude: used, pinned, pick: regionPick, seen },
            );
            fit = stacked?.members[0] ?? null;
          } else {
            fit = fitCandidates(effectiveInput, measurer, { exclude: used, only, pick: regionPick, seen });
          }
          lastRegions.set(region, { input, used: fit?.block ?? 0 });
          if (fit) {
            applyFit(region, fit, { trackSized: override?.trackSized });
            used.add(fit.sourceGroup);
            results.push(fitReport(region, fit, null));
            if (headingInput) {
              const hFit = headingFits.get(fit.sourceId);
              if (hFit) {
                applyFit(headingInput.heading, hFit, { trackSized: overrideFor(headingInput.heading)?.trackSized });
                lastRegions.set(headingInput.heading, { input: headingInput.input, used: hFit.block });
                results.push(fitReport(headingInput.heading, hFit, null));
              } else {
                showPassage(headingInput.heading, headingSourcesById.has(fit.sourceId) ? fit.sourceId : headingInput.heading.rendered, "no-fit", { preserveGeometry: true });
                lastRegions.set(headingInput.heading, { input: headingInput.input, used: 0 });
                results.push(noFitReport(headingInput.heading, headingInput.input));
              }
            }
            return;
          }
          const fallbackId = only ?? containedSource(effectiveInput, measurer, { exclude: used }) ?? region.rendered;
          showPassage(region, fallbackId, "no-fit", { preserveGeometry });
          used.add(groupOfRendered(region));
          results.push(noFitReport(region, input));
          if (headingInput) {
            const hFit = headingFits.get(region.rendered);
            if (hFit) {
              applyFit(headingInput.heading, hFit, { trackSized: overrideFor(headingInput.heading)?.trackSized });
              lastRegions.set(headingInput.heading, { input: headingInput.input, used: hFit.block });
              results.push(fitReport(headingInput.heading, hFit, null));
            } else {
              showPassage(headingInput.heading, headingSourcesById.has(region.rendered) ? region.rendered : headingInput.heading.rendered, "no-fit", { preserveGeometry: true });
              lastRegions.set(headingInput.heading, { input: headingInput.input, used: 0 });
              results.push(noFitReport(headingInput.heading, headingInput.input));
            }
          }
        };

        const fitStackTogether = (stack: IntrinsicStack, inputs: readonly FitInput[]): void => {
          const stackSpec = site.stacks[stack.name];
          const basisArea = stackSpec?.basisArea ?? "";
          const maxHeight = activeRecipe && basisArea
            ? stackTextBudget(label, activeRecipe, basisArea, stack)
            : Infinity;
          const members: IntrinsicMember[] = stack.members.map((member, index) => {
            const input = inputs[index]!;
            const override = overrideFor(member);
            const lines = input.lineBounds ?? overrideLineBounds(override) ?? { min: 1, max: 12 };
            return { input, lines, targetLines: override?.targetLines };
          });
          const pinned = new Map(stack.members.filter(member => selected.has(member)).map(member => [member.name, member.rendered]));
          const fit = fitIntrinsicStack({ name: stack.name, maxHeight, members }, measurer, { exclude: used, pinned, pick: pickFor(stack.name), seen })
            ?? fitIntrinsicStack(
              {
                name: stack.name,
                maxHeight,
                members: members.map(member => ({ ...member, lines: { min: 1, max: member.lines.max } })),
              },
              measurer,
              { exclude: used, pinned, pick: pickFor(stack.name), seen },
            );
          if (fit) {
            stack.element.dataset.fitStackStatus = "composed";
            stack.members.forEach((member, index) => {
              const memberFit = fit.members[index]!;
              applyFit(member, memberFit);
              used.add(memberFit.sourceGroup);
              lastRegions.set(member, { input: inputs[index]!, used: memberFit.block });
              results.push(fitReport(member, memberFit, stack.name));
            });
            return;
          }
          stack.element.dataset.fitStackStatus = "no-fit";
          stack.members.forEach((member, index) => {
            fitAlone(member, inputs[index]!, { preserveGeometry: false, override: overrideFor(member) });
          });
        };

        const fitTogether = (column: Column, input: ColumnInput): void => {
          const pinned = new Map(column.members.filter(member => selected.has(member)).map(member => [member.name, member.rendered]));
          const fit = fitColumn(input, measurer, { exclude: used, pinned, pick: pickFor(column.name), seen });
          if (fit) {
            column.element.dataset.fitColumnStatus = "composed";
            column.members.forEach((member, index) => {
              const memberFit = fit.members[index]!;
              applyFit(member, memberFit);
              used.add(memberFit.sourceGroup);
              lastRegions.set(member, { input: input.members[index]!.input, used: memberFit.block });
              results.push(fitReport(member, memberFit, column.name));
            });
            lastColumns.set(column, { input, used: fit.used });
            columnResults.push(columnReport(column, input, fit, fit.used));
            return;
          }
          column.element.dataset.fitColumnStatus = "designed";
          input.members.forEach(({ input: member, share }, index) => {
            fitAlone(column.members[index]!, { ...member, block: share * input.height }, { preserveGeometry: false });
          });
          const designedUsed = column.members.reduce((sum, member) => sum + (lastRegions.get(member)?.used ?? 0), 0);
          lastColumns.set(column, { input, used: designedUsed });
          columnResults.push(columnReport(column, input, null, designedUsed));
        };

        const runGroup = (group: readonly Region[]): void => {
          // Coupled `titleOf` headings are fitted jointly with their body partner, never standalone.
          const nonStack = group.filter(region => !stackOf.has(region) && !titleHeadings.has(region));
          const stacked = group.filter(region => stackOf.has(region));

          if (nonStack.length) {
            const inputs = new Map(nonStack.map(region => [
              region,
              readFitInput(region, { override: overrideFor(region), textScale }),
            ] as const));
            const pairedHeadings = new Map<Region, { heading: Region; input: FitInput }>();
            for (const region of nonStack) {
              const heading = titleHeadingByBody.get(region);
              if (heading && active.includes(heading)) {
                pairedHeadings.set(region, {
                  heading,
                  input: readFitInput(heading, { override: overrideFor(heading), textScale }),
                });
              }
            }
            const columnInputs = new Map(columns
              .filter(column => column.members.every(member => inputs.has(member)))
              .map(column => [column, readColumnInput(column, column.members.map(member => inputs.get(member)!))] as const));
            const doneColumns = new Set<Column>();
            for (const region of nonStack) {
              const column = columnOf.get(region);
              const columnInput = column && columnInputs.get(column);
              if (column && columnInput) {
                if (!doneColumns.has(column)) fitTogether(column, columnInput);
                doneColumns.add(column);
                continue;
              }
              fitAlone(region, inputs.get(region)!, {
                preserveGeometry: true,
                override: overrideFor(region),
                headingInput: pairedHeadings.get(region),
              });
            }
          }

          if (stacked.length) {
            const inputs = new Map(stacked.map(region => [
              region,
              readFitInput(region, { override: overrideFor(region), textScale }),
            ] as const));
            const doneStacks = new Set<IntrinsicStack>();
            for (const region of stacked) {
              const stack = stackOf.get(region);
              if (stack && stack.members.every(member => inputs.has(member))) {
                if (!doneStacks.has(stack)) fitStackTogether(stack, stack.members.map(member => inputs.get(member)!));
                doneStacks.add(stack);
                continue;
              }
              fitAlone(region, inputs.get(region)!, { preserveGeometry: true, override: overrideFor(region) });
            }
          }
        };

        const runFlows = (): void => {
          if (!activeFlows.length) return;
          const flowInputs = new Map<FlowContainer, FlowInput>();
          for (const flow of activeFlows) {
            const input = readFlowInput(flow);
            if (input) flowInputs.set(flow, input);
          }
          for (const flow of activeFlows) {
            const input = flowInputs.get(flow);
            if (!input) continue;
            const fit = fitFlow(input, measurer, { exclude: used, pick: pickFor(flow.name), seen });
            if (fit) {
              applyFlowFit(flow, fit);
              for (const item of fit.items) used.add(item.sourceGroup);
              flowResults.push({
                flow: flow.name,
                status: "composed",
                height: round(fit.block, 1),
                used: round(fit.used, 1),
                residual: round(fit.residual, 1),
                fill: round(fit.fill, 3),
                leadingFactor: round(fit.leadingPx / input.body.size, 4),
                items: fit.items.map(item => ({
                  source: item.sourceId,
                  title: item.title,
                  lines: item.bodyFit.lines,
                })),
                score: round(fit.score, 2),
                terms: Object.fromEntries(Object.entries(fit.terms).map(([k, v]) => [k, round(v, 2)])),
              });
            } else {
              flow.element.dataset.fitFlowStatus = "no-fit";
              flowResults.push({
                flow: flow.name,
                status: "no-fit",
                height: round(input.block, 1),
                used: 0,
                residual: round(input.block, 1),
                fill: 0,
                leadingFactor: null,
                items: [],
                score: null,
                terms: {},
              });
            }
          }
        };

        if (activeRecipe) {
          let flowsDone = false;
          for (const { phase, regions: phaseRegions } of recipePhases(site, activeRecipe, active)) {
            if (phase === "remainder" && !flowsDone) {
              runFlows();
              flowsDone = true;
            }
            runGroup(phaseRegions);
            if (phase === "follow") {
              runFlows();
              flowsDone = true;
            }
          }
          if (!flowsDone) runFlows();
        } else {
          for (const rank of fallbackRanks(active)) runGroup(rank);
          runFlows();
        }

        const nextScale = measureTextScale();
        const scaleChanged = Math.abs(nextScale - textScale) > 1e-4;
        if (scaleChanged) {
          textScale = nextScale;
          label.style.setProperty("--text-scale", String(textScale));
        }
        if (!scaleChanged && Math.abs(label.getBoundingClientRect().width - widthBefore) <= FIT_TOLERANCE) break;
      }

      // The browser verifies the painted result; it never searches or remeasures candidates.
      overflowRegions = [
        ...active.filter(overflowsRegion).map(region => region.name),
        ...activeFlows.filter(overflowsFlow).map(flow => flow.name),
      ];
      const missing = [
        ...results.filter(result => result.status === "no-fit").map(result => result.region),
        ...flowResults.filter(flow => flow.status === "no-fit").map(flow => flow.flow),
      ];
      if (missing.length || overflowRegions.length) {
        label.dataset.compositionStatus = "incomplete";
        label.dataset.compositionReason = [
          ...(missing.length ? [`Source coverage missing for ${missing.join(", ")} in ${label.dataset.layout}. Compose source texts that fit these regions at their fixed typography in the selected content mode; see the reported tags, dimensions and source lengths.`] : []),
          ...(overflowRegions.length ? [`Painted text overflows ${overflowRegions.join(", ")} in ${label.dataset.layout}; check the Pretext adapter and region geometry.`] : []),
        ].join(" ");
      }
    } catch (error) {
      label.dataset.compositionStatus = "incomplete";
      label.dataset.compositionReason = error instanceof Error ? error.message : String(error);
      console.warn("Text composition could not complete:", error);
    }
    const finalRect = label.getBoundingClientRect();
    measuredWidth = finalRect.width;
    measuredHeight = finalRect.height;
    const report: CompositionReport = lastReport = {
      layout: label.dataset.layout ?? "",
      complete: label.dataset.compositionStatus === "complete",
      reason: label.dataset.compositionReason ?? null,
      durationMs: round(performance.now() - started, 2),
      textScale,
      cache: measurer.stats(),
      width: measuredWidth,
      overflowRegions,
      regions: results,
      columns: columnResults,
      flows: flowResults,
    };
    if (!report.complete && report.reason !== lastWarning) {
      console.warn(report.reason, report.regions.filter(region => region.status === "no-fit"));
    }
    lastWarning = report.reason;
    if (debug) console.table(results);
    label.dispatchEvent(new CustomEvent("compositionchange", { detail: report }));
    return report;
  }

  /* Explained on demand rather than at every refit: the analysis searches
     line counts the composition did not need, so it stays a development tool. */
  function coverage(): CoverageReport {
    const gaps: CoverageGap[] = [];
    for (const [, { input, used }] of lastColumns) {
      const gap = columnGap(input, used, measurer);
      if (gap) gaps.push(gap);
    }
    for (const [region, { input, used }] of lastRegions) {
      if (columnOf.has(region) && lastColumns.has(columnOf.get(region)!)) continue;
      if (stackOf.has(region)) continue;
      const gap = regionGap(input, used, measurer);
      if (gap) gaps.push(gap);
    }
    return { layout: lastReport?.layout ?? "", gaps: gaps.sort((a, b) => (b.unused - b.unavoidable) - (a.unused - a.unavoidable)) };
  }

  function schedule(): void {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      // Keep `--text-scale` tracking at 60fps on every resize frame. During a rapid
      // continuous drag burst within the SAME recipe (< 64ms between frames), coalesce
      // full refits via a short trailing timer; breakpoint crossings and isolated
      // resizes refit immediately so stale wide lines never force mobile zoom-out.
      const now = performance.now();
      const nextLayout = getComputedStyle(label).getPropertyValue("--layout-name").trim();
      const sameLayout = nextLayout !== "" && nextLayout === (label.dataset.layout ?? "");
      const inDragBurst = sameLayout && now - lastResizeAt < 64;
      lastResizeAt = now;
      if (inDragBurst) {
        try {
          const quickScale = textScaleForViewport(
            { width: window.innerWidth, height: window.innerHeight },
            readTextScaleRecipe(getComputedStyle(label)),
          );
          label.style.setProperty("--text-scale", String(quickScale));
          if (lastReport) lastReport.textScale = quickScale;
        } catch {}
        if (resizeTimer !== undefined) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          resizeTimer = undefined;
          refit();
        }, 64);
        return;
      }
      if (resizeTimer !== undefined) {
        clearTimeout(resizeTimer);
        resizeTimer = undefined;
      }
      refit();
    });
  }

  // Observe layout width and height rather than fitted text: avoids resize feedback while reacting to container resizes.
  const observer = new ResizeObserver(() => {
    const rect = label.getBoundingClientRect();
    if (Math.abs(rect.width - measuredWidth) > FIT_TOLERANCE || Math.abs(rect.height - measuredHeight) > FIT_TOLERANCE) {
      schedule();
    }
  });
  const fontsLoaded = (): void => {
    measurer.reset();
    schedule();
  };
  const selectionChanged = (): void => {
    if (fittedSelection && window.getSelection()?.isCollapsed) schedule();
  };

  // Sync hover/focus state across every line fragment of a multi-line `.fit-link`.
  let activeLinkGroup: { region: Element; group: string } | null = null;
  const setLinkGroupHovered = (next: { region: Element; group: string } | null): void => {
    if (activeLinkGroup && (!next || activeLinkGroup.region !== next.region || activeLinkGroup.group !== next.group)) {
      for (const el of activeLinkGroup.region.querySelectorAll(`[${LINK_GROUP_ATTRIBUTE}="${activeLinkGroup.group}"]`)) {
        el.classList.remove("is-hovered");
      }
    }
    activeLinkGroup = next;
    if (next) {
      for (const el of next.region.querySelectorAll(`[${LINK_GROUP_ATTRIBUTE}="${next.group}"]`)) {
        el.classList.add("is-hovered");
      }
    }
  };
  const linkGroupOf = (target: EventTarget | null): { region: Element; group: string } | null => {
    if (!(target instanceof Element)) return null;
    const anchor = target.closest<HTMLElement>(`a[${LINK_GROUP_ATTRIBUTE}]`);
    const region = anchor?.closest("[data-fit]");
    const group = anchor?.getAttribute(LINK_GROUP_ATTRIBUTE);
    return region && group ? { region, group } : null;
  };
  const onLinkEnter = (event: Event): void => {
    const next = linkGroupOf(event.target);
    if (next) setLinkGroupHovered(next);
  };
  const onLinkLeave = (event: PointerEvent | FocusEvent): void => {
    setLinkGroupHovered(linkGroupOf(event.relatedTarget));
  };

  refit();
  observer.observe(label);
  window.addEventListener("resize", schedule, { passive: true });
  document.fonts.addEventListener("loadingdone", fontsLoaded);
  document.addEventListener("selectionchange", selectionChanged);
  label.addEventListener("pointerover", onLinkEnter);
  label.addEventListener("pointerout", onLinkLeave);
  label.addEventListener("focusin", onLinkEnter);
  label.addEventListener("focusout", onLinkLeave);

  return {
    refit,
    report: () => structuredClone(lastReport),
    coverage,
    measurer,
    stop() {
      setLinkGroupHovered(null);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      document.fonts.removeEventListener("loadingdone", fontsLoaded);
      document.removeEventListener("selectionchange", selectionChanged);
      label.removeEventListener("pointerover", onLinkEnter);
      label.removeEventListener("pointerout", onLinkLeave);
      label.removeEventListener("focusin", onLinkEnter);
      label.removeEventListener("focusout", onLinkLeave);
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (resizeTimer !== undefined) clearTimeout(resizeTimer);
      frame = undefined;
      resizeTimer = undefined;
    },
  };
}
