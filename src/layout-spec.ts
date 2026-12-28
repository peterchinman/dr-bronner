/* Site-agnostic declarative layout specification DSL.

   A site author defines typography roles, named text regions, composite
   containers, and ordered breakpoint recipes in one file using `defineSite`.
   This module has zero knowledge of any specific website's copy, areas, or
   breakpoints; it compiles a site spec into:
     1. Semantic HTML (with optional SVG curved ribbon paths)
     2. Responsive CSS (@media queries, grid tracks, areas, visibility,
        orientations, containment for band followers, and region rules)
     3. Typed runtime metadata for the topological composition engine. */
import type { FitMode, FitProfileName } from "./fit-rules.ts";
import { columnRules } from "./fit-rules.ts";

/** How a region lays out its text: multi-line block, single line, or curved SVG ribbon. */
export type RegionMode = FitMode | "ribbon";

/** Logical text orientation applied in canvas mode. */
export type Orientation = "horizontal" | "vertical-up" | "vertical-down";

/** Topological composition phase for a region within a recipe.
 *  - `basis`: sizes an intrinsic grid track (e.g. auto-height top intro or center panel).
 *  - `follow`: reads geometry settled by `basis` (e.g. flanking rails, side notes, wings, ribbons).
 *  - `remainder`: fills whatever `1fr` track remains after `basis` and `follow` settle. */
export type FitPhase = "basis" | "follow" | "remainder";

export interface RoleSpec {
  readonly className: string;
  readonly fontSizeVar: string;
  readonly leadingVar: string;
}

export interface RibbonShape {
  readonly d: string;
  readonly fill: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly strokeLinejoin?: string;
  readonly strokeLinecap?: string;
}

export interface RibbonGeometry {
  /** SVG viewBox ("minX minY width height"). */
  readonly viewBox: string;
  /** Width and height of the viewBox in SVG user units. */
  readonly width: number;
  readonly height: number;
  /** Decorative paths drawn behind the curved text. */
  readonly shapes: readonly RibbonShape[];
  /** Path `d` attribute followed by `<textPath>`. */
  readonly textPathD: string;
  /** Horizontal/arc inset from each end of `textPathD`, in SVG user units. */
  readonly inset: number;
  /** Optional taller compact proportions for narrow/phone viewports (< 560px wide):
   *  horizontally narrows the viewBox while keeping vertical height & stroke crisp. */
  readonly compactWidth?: number;
  readonly compactTextPathD?: string;
  readonly compactInset?: number;
  /** Base font size in SVG user units (and min/max bounds for responsive scaling). */
  readonly fontSize: number;
  readonly fontSizeRange?: readonly [number, number];
  /** Vertical band clearance inside the ribbon, in SVG user units. */
  readonly bandHeight: number;
}

export type TrackKind = "rail" | "lines" | "fr" | "minmax" | "fixed" | "intrinsic" | "fill";

export interface Track {
  readonly kind: TrackKind;
  readonly css: string;
  /** For `intrinsic(basis)`: the grid area whose content drives this track. */
  readonly basis?: string;
  /** For `linesTrack(...)`: exact line count that deterministically sizes this track. */
  readonly lineCount?: number;
  /** For `fill(...)`: minimum track size in pixels, used for basis height budgeting. */
  readonly minPx?: number;
}

/** A scaled vertical rail track (e.g. `rail(34)` -> `calc(34px * var(--text-scale, 1))`). */
export const rail = (basePx: number): Track => ({
  kind: "rail",
  css: `calc(${basePx}px * var(--text-scale, 1))`,
});

/** A deterministic track sized to an exact number of lines of a typography role plus padding.
 *  Because its width/height is fixed by CSS arithmetic, flanking basis regions know their
 *  exact width before any text fitting runs, breaking horizontal/vertical cycles cleanly. */
export const linesTrack = (count: number, role: RoleSpec, paddingPx = 8): Track => ({
  kind: "lines",
  lineCount: count,
  css: `calc(${count} * var(${role.fontSizeVar}) * var(--text-scale, 1) * var(${role.leadingVar}) + ${paddingPx}px)`,
});

/** Flexible fractional track (`minmax(min, weightfr)`). */
export const fr = (weight = 1, min = "0"): Track => ({
  kind: "fr",
  css: `minmax(${min}, ${weight}fr)`,
});

/** Bounded flexible track (`minmax(min, max)`). */
export const minmax = (min: string, max: string): Track => ({
  kind: "minmax",
  css: `minmax(${min}, ${max})`,
});

/** Fixed CSS track size (length or custom-property expression). */
export const fixed = (size: string): Track => ({
  kind: "fixed",
  css: size,
});

/** Auto track driven by a named basis area (e.g. `intrinsic("panel")`). */
export const intrinsic = (basis?: string): Track => ({
  kind: "intrinsic",
  basis,
  css: "auto",
});

/** Remainder track that absorbs leftover viewport height while preserving a minimum. */
export const fill = (minHeight: string, minPx?: number, weight = 1): Track => ({
  kind: "fill",
  minPx: minPx ?? (parseFloat(minHeight) || 0),
  css: `minmax(${minHeight}, ${weight}fr)`,
});

export interface RegionSpec {
  readonly tag: string;
  readonly className: string;
  readonly textTag?: string;
  readonly attributes?: Readonly<Record<string, string>>;
  /** Grid area name for top-level regions placed directly on the grid. */
  readonly area?: string;
  /** Content tags accepted by this region. */
  readonly tags: readonly string[];
  /** Bounded tracking/leading profile; defaults to "body". */
  readonly profile?: FitProfileName;
  /** Block, single unwrapped line, or curved SVG ribbon; defaults to "block". */
  readonly mode?: RegionMode;
  /** For single-line regions: after selecting the best-fitting passage under the
      profile's editorial bounds, expand letter-spacing across inter-character gaps
      so the line fills 100% of its available inline width edge-to-edge. */
  readonly trackToFill?: boolean;
  /** Default text orientation; recipes may override per breakpoint. */
  readonly orientation?: Orientation;
  /** Ribbon geometry when `mode === "ribbon"`. */
  readonly ribbon?: RibbonGeometry;
  /** CSS declarations scoped to `[data-fit="<name>"]`; `&` nests child rules. */
  readonly style?: string;
  /** Human-friendly section name for authoring tools (e.g. "Arched Top Ribbon"). */
  readonly label?: string;
  /** Short plain-English guidance for the author. */
  readonly description?: string;
  /** True for single-line headings/titles paired with body text, where any length
      <= available inline width is valid without being flagged as underfilled. */
  readonly flexibleWidth?: boolean;
  /** Optional explicit companion region name (e.g. a heading paired with its body). */
  readonly pairedWith?: string;
  /** When set, this single-line heading region is coupled to the named body region
      and renders the `title` front-matter field of whichever source fills that body. */
  readonly titleOf?: string;
  /** Optional in-page destination IDs that every source in this region must carry. */
  readonly requiredDestinations?: readonly string[];
}

export interface RegionOverride {
  /** Line-count bounds: exact integer or `[min, max]`. */
  readonly lines?: number | readonly [number, number];
  /** Preferred line count within `[min, max]` for intrinsic stacks. */
  readonly targetLines?: number;
  /** Override orientation for this recipe (applied in canvas mode). */
  readonly orientation?: Orientation;
  /** Explicit topological phase override if different from inferred phase. */
  readonly phase?: FitPhase;
  /** When true, the track already sizes this region's block axis (e.g. `linesTrack`),
   *  so rendering leaves `block-size` unset to avoid subpixel hairline seams. */
  readonly trackSized?: boolean;
  /** When true, hide this region in this recipe even if its enclosing container area is active. */
  readonly hidden?: boolean;
}

export interface GraphicShape {
  readonly tag: "path" | "rect" | "circle" | "line" | "polygon" | "text";
  readonly attributes: Readonly<Record<string, string>>;
  readonly text?: string;
}

export interface GraphicSpec {
  readonly viewBox: string;
  readonly className?: string;
  readonly label?: string;
  readonly shapes: readonly GraphicShape[];
}

export type StructureNode<
  R extends string = string,
  C extends string = string,
  S extends string = string,
  F extends string = string,
> =
  | { readonly region: R }
  | { readonly stack: S }
  | { readonly column: C }
  | { readonly flow: F }
  | { readonly site: string }
  | { readonly graphic: GraphicSpec }
  | {
    readonly tag: string;
    readonly attributes: Readonly<Record<string, string>>;
    readonly children: readonly StructureNode<R, C, S, F>[];
  };

/** A dynamic flow column packs 1..N modular `(title + body)` snippets separated
 *  by thin dividers so their combined height fills a fixed-height grid area. */
export interface FlowSpec {
  readonly tag?: string;
  readonly area: string;
  readonly className: string;
  readonly tags: readonly string[];
  readonly headingTag?: string;
  readonly headingClassName: string;
  readonly headingProfile?: FitProfileName;
  readonly bodyTag?: string;
  readonly bodyClassName: string;
  readonly bodyProfile?: FitProfileName;
  readonly dividerClassName?: string;
  readonly minItems?: number;
  readonly maxItems?: number;
  /** Optional explicit allowed module counts (overrides `minItems..maxItems`, e.g. `[1, 2, 4, 5]`). */
  readonly itemCounts?: readonly number[];
  readonly label?: string;
  readonly description?: string;
}

/** An intrinsic stack groups regions inside a basis container (like a center panel)
 *  so they choose tight, uniform-rhythm line counts together within the canvas budget
 *  with zero dead residual space between blocks. */
export interface IntrinsicStackSpec<R extends string = string> {
  readonly members: readonly R[];
  /** Grid area of the container whose height this stack drives (e.g. "panel"). */
  readonly basisArea: string;
  /** Optional class on the wrapper element; when omitted, members sit directly inside their parent. */
  readonly className?: string;
}

/** A fixed-height column distributes one definite track's height across stacked members. */
export interface ColumnSpec<R extends string = string> {
  readonly members: readonly R[];
  readonly shares: Readonly<Record<string, Readonly<Record<string, number>> | undefined>>;
  readonly shareTolerance?: number;
  /** Optional grid area owned directly by this column container (e.g. "story"). */
  readonly area?: string;
  /** Optional CSS class for the column wrapper; defaults to "label__column". */
  readonly className?: string;
}

export interface RecipeSpec<R extends string = string> {
  readonly name: string;
  /** Lower viewport width bound in px (inclusive). Width bands must be strictly ascending, starting at 0. */
  readonly minWidth: number;
  /** Optional lower viewport height bound in px (inclusive) for 2D width × height recipes; defaults to 0. */
  readonly minHeight?: number;
  /** Reference viewport dimensions for proportional `--text-scale`. */
  readonly reference: { readonly width: number; readonly height: number };
  /** Optional scale bounds override (`--text-scale-min` / `--text-scale-max`). */
  readonly scaleBounds?: readonly [number, number];
  /** Optional `max-width` on the root grid (defaults to `none`). */
  readonly maxWidth?: string;
  /** Grid column tracks. */
  readonly columns: readonly Track[];
  /** Grid row tracks (applied in canvas mode). */
  readonly rows: readonly Track[];
  /** 2D grid-template-areas matrix; visibility of every region & container is inferred from this! */
  readonly areas: readonly (readonly string[])[];
  /** Additional CSS custom properties set on the root grid for this recipe. */
  readonly tokens?: Readonly<Record<string, string>>;
  /** Per-region overrides for this recipe (line bounds, orientation, phase). */
  readonly overrides?: Readonly<Partial<Record<R, RegionOverride>>>;
}

/** Runtime site specification accepted by the engine, CSS generator, and HTML generator. */
export interface SiteSpec {
  readonly rootSelector: string;
  readonly roles: Readonly<Record<string, RoleSpec>>;
  readonly regions: Readonly<Record<string, RegionSpec>>;
  readonly columns: Readonly<Record<string, ColumnSpec>>;
  readonly stacks: Readonly<Record<string, IntrinsicStackSpec>>;
  readonly flows?: Readonly<Record<string, FlowSpec>>;
  readonly structure: StructureNode;
  readonly recipes: readonly RecipeSpec[];
}

export interface TypedSiteSpec<
  Roles extends Record<string, RoleSpec>,
  Regions extends Record<string, RegionSpec>,
  Columns extends Record<string, ColumnSpec<Extract<keyof Regions, string>>>,
  Stacks extends Record<string, IntrinsicStackSpec<Extract<keyof Regions, string>>>,
  Recipes extends readonly RecipeSpec<Extract<keyof Regions, string>>[],
  Flows extends Record<string, FlowSpec> = Record<string, FlowSpec>,
> extends SiteSpec {
  readonly roles: Roles;
  readonly regions: Regions;
  readonly columns: Columns;
  readonly stacks: Stacks;
  readonly flows?: Flows;
  readonly structure: StructureNode<
    Extract<keyof Regions, string>,
    Extract<keyof Columns, string>,
    Extract<keyof Stacks, string>,
    Extract<keyof Flows, string>
  >;
  readonly recipes: Recipes;
}

export const regionNode = <const R extends string>(region: R): { readonly region: R } => ({ region });
export const stackNode = <const S extends string>(stack: S): { readonly stack: S } => ({ stack });
export const columnNode = <const C extends string>(column: C): { readonly column: C } => ({ column });
export const flowNode = <const F extends string>(flow: F): { readonly flow: F } => ({ flow });
export const siteText = (site: string): { readonly site: string } => ({ site });
export const graphicNode = (graphic: GraphicSpec): { readonly graphic: GraphicSpec } => ({ graphic });
export const el = <const Children extends readonly StructureNode[]>(
  tag: string,
  attributes: Readonly<Record<string, string>>,
  ...children: Children
): { readonly tag: string; readonly attributes: Readonly<Record<string, string>>; readonly children: Children } => ({
  tag,
  attributes,
  children,
});

/** Validate and return a strongly-typed site specification. */
export function defineSite<
  const Roles extends Record<string, RoleSpec>,
  const Regions extends Record<string, RegionSpec>,
  const Columns extends Record<string, ColumnSpec<Extract<keyof Regions, string>>>,
  const Stacks extends Record<string, IntrinsicStackSpec<Extract<keyof Regions, string>>>,
  const Recipes extends readonly RecipeSpec<Extract<keyof Regions, string>>[],
  const Flows extends Record<string, FlowSpec> = Record<string, never>,
>(spec: TypedSiteSpec<Roles, Regions, Columns, Stacks, Recipes, Flows>): TypedSiteSpec<Roles, Regions, Columns, Stacks, Recipes, Flows> {
  validateSite(spec);
  return spec;
}

/** Mutually exclusive 1D or 2D `@media` query string derived from ordered recipe `minWidth` and `minHeight` bounds. */
export function recipeMedia(recipes: readonly RecipeSpec[], index: number): string {
  const current = recipes[index];
  if (!current) throw new Error(`Unknown recipe index ${index}.`);
  const uniqueWidths = [...new Set(recipes.map(recipe => recipe.minWidth))].sort((a, b) => a - b);
  const widthIndex = uniqueWidths.indexOf(current.minWidth);
  const nextWidth = uniqueWidths[widthIndex + 1];

  const sameWidthHeights = recipes
    .filter(recipe => recipe.minWidth === current.minWidth)
    .map(recipe => recipe.minHeight ?? 0)
    .sort((a, b) => a - b);
  const currentHeight = current.minHeight ?? 0;
  const heightIndex = sameWidthHeights.indexOf(currentHeight);
  const nextHeight = sameWidthHeights[heightIndex + 1];

  const clauses: string[] = [];
  if (current.minWidth === 0 && nextWidth !== undefined) clauses.push(`(width < ${nextWidth}px)`);
  else if (current.minWidth > 0 && nextWidth !== undefined) clauses.push(`(width >= ${current.minWidth}px) and (width < ${nextWidth}px)`);
  else if (current.minWidth > 0) clauses.push(`(width >= ${current.minWidth}px)`);

  if (sameWidthHeights.length > 1) {
    if (currentHeight === 0 && nextHeight !== undefined) clauses.push(`(height < ${nextHeight}px)`);
    else if (currentHeight > 0 && nextHeight !== undefined) clauses.push(`(height >= ${currentHeight}px) and (height < ${nextHeight}px)`);
    else if (currentHeight > 0) clauses.push(`(height >= ${currentHeight}px)`);
  }
  return clauses.length ? clauses.join(" and ") : "all";
}

/** Unique grid area names present in a recipe's 2D `areas` matrix. */
export function recipeAreas(recipe: RecipeSpec): Set<string> {
  const areas = new Set<string>();
  for (const row of recipe.areas) {
    for (const cell of row) {
      if (cell && cell !== ".") areas.add(cell);
    }
  }
  return areas;
}

/** Collect every top-level `[data-area]` declared in the structure tree, and map each region to its enclosing area. */
export function structureAreaMap(spec: SiteSpec): {
  readonly areas: Set<string>;
  readonly regionArea: Map<string, string>;
  readonly containerAreas: Set<string>;
} {
  const areas = new Set<string>();
  const regionArea = new Map<string, string>();
  const containerAreas = new Set<string>();

  const walk = (node: StructureNode, enclosingArea?: string): void => {
    if ("site" in node || "graphic" in node) return;
    if ("region" in node) {
      const def = spec.regions[node.region];
      const area = def?.area ?? enclosingArea;
      if (def?.area) areas.add(def.area);
      if (area) regionArea.set(node.region, area);
      return;
    }
    if ("stack" in node) {
      const stack = spec.stacks[node.stack];
      if (!stack) return;
      for (const member of stack.members) walk({ region: member }, enclosingArea ?? stack.basisArea);
      return;
    }
    if ("column" in node) {
      const column = spec.columns[node.column];
      if (!column) return;
      const area = column.area ?? enclosingArea;
      if (column.area) {
        areas.add(column.area);
        containerAreas.add(column.area);
      }
      for (const member of column.members) walk({ region: member }, area);
      return;
    }
    if ("flow" in node) {
      const flow = spec.flows?.[node.flow];
      if (!flow) return;
      areas.add(flow.area);
      containerAreas.add(flow.area);
      return;
    }
    const ownArea = node.attributes["data-area"];
    if (ownArea) {
      areas.add(ownArea);
      containerAreas.add(ownArea);
    }
    for (const child of node.children) walk(child, ownArea ?? enclosingArea);
  };

  walk(spec.structure);
  for (const [, def] of Object.entries(spec.regions)) {
    if (def.area) areas.add(def.area);
  }
  for (const [, def] of Object.entries(spec.flows ?? {})) {
    areas.add(def.area);
    containerAreas.add(def.area);
  }
  return { areas, regionArea, containerAreas };
}

/** Determine which regions are visible in a given recipe by checking their grid area against `recipe.areas`. */
export function visibleRegions(spec: SiteSpec, recipeName: string): Set<string> {
  const recipe = spec.recipes.find(item => item.name === recipeName);
  if (!recipe) throw new Error(`Unknown recipe ${recipeName}.`);
  const activeAreas = recipeAreas(recipe);
  const { regionArea } = structureAreaMap(spec);
  const visible = new Set<string>();
  for (const name of Object.keys(spec.regions)) {
    if (recipe.overrides?.[name]?.hidden) continue;
    const area = regionArea.get(name);
    if (!area || activeAreas.has(area)) visible.add(name);
  }
  return visible;
}

/** Infer a region's topological fit phase within a recipe from its row/column track and overrides. */
export function regionPhase(spec: SiteSpec, recipe: RecipeSpec, regionName: string): FitPhase {
  const override = recipe.overrides?.[regionName];
  if (override?.phase) return override.phase;
  const { regionArea } = structureAreaMap(spec);
  const area = regionArea.get(regionName);
  if (!area) return "basis";
  // Check which row indices this area occupies.
  const rowIndices: number[] = [];
  recipe.areas.forEach((row, index) => {
    if (row.includes(area)) rowIndices.push(index);
  });
  // Is this area explicitly named as the basis of an intrinsic row?
  const isBasis = rowIndices.some(index => recipe.rows[index]?.kind === "intrinsic" && recipe.rows[index]?.basis === area);
  if (isBasis) return "basis";
  // Does this area live in a remainder (`fill`) row?
  if (rowIndices.length && rowIndices.every(index => recipe.rows[index]?.kind === "fill")) return "remainder";
  // Does this area share an intrinsic row driven by another basis area? (Band follower!)
  const sharesOtherBasis = rowIndices.some(index => {
    const row = recipe.rows[index];
    return row?.kind === "intrinsic" && row.basis && row.basis !== area;
  });
  if (sharesOtherBasis) return "follow";
  // Fixed rows (like footer or ribbon) or regions with line bounds not sharing another basis:
  if (override?.lines !== undefined && !override.trackSized) return "basis";
  return "remainder";
}

/** Top-level grid areas (single regions OR composite containers) that share an intrinsic row
 *  driven by a different basis area, so they must use `contain: size` and never push that row. */
export function bandFollowerAreas(spec: SiteSpec, recipe: RecipeSpec): Set<string> {
  const followers = new Set<string>();
  const activeAreas = recipeAreas(recipe);
  for (const area of activeAreas) {
    const rowIndices: number[] = [];
    recipe.areas.forEach((row, index) => {
      if (row.includes(area)) rowIndices.push(index);
    });
    const isOwnBasis = rowIndices.some(index => recipe.rows[index]?.kind === "intrinsic" && recipe.rows[index]?.basis === area);
    if (isOwnBasis) continue;
    const sharesOtherBasis = rowIndices.some(index => {
      const row = recipe.rows[index];
      return row?.kind === "intrinsic" && row.basis && row.basis !== area;
    });
    if (sharesOtherBasis) followers.add(area);
  }
  return followers;
}

/** Regions whose area shares an intrinsic row driven by a different basis area (must not expand that row). */
export function bandFollowerRegions(spec: SiteSpec, recipe: RecipeSpec): Set<string> {
  const followers = new Set<string>();
  const followerAreas = bandFollowerAreas(spec, recipe);
  const active = visibleRegions(spec, recipe.name);
  const { regionArea } = structureAreaMap(spec);
  for (const name of active) {
    const area = regionArea.get(name);
    if (area && followerAreas.has(area)) followers.add(name);
  }
  return followers;
}

/** Validate structural and grid consistency of a `SiteSpec`. Throws descriptive errors on mismatch. */
export function validateSite(spec: SiteSpec): void {
  if (!spec.recipes.length) throw new Error("SiteSpec requires at least one recipe.");
  const seenRecipes = new Set<string>();
  const byWidth = new Map<number, number[]>();
  for (let i = 0; i < spec.recipes.length; i++) {
    const recipe = spec.recipes[i]!;
    if (seenRecipes.has(recipe.name)) throw new Error(`Duplicate recipe name "${recipe.name}".`);
    seenRecipes.add(recipe.name);
    const height = recipe.minHeight ?? 0;
    const heights = byWidth.get(recipe.minWidth) ?? [];
    if (heights.includes(height)) {
      throw new Error(`Duplicate recipe bounds (minWidth: ${recipe.minWidth}, minHeight: ${height}) on "${recipe.name}".`);
    }
    heights.push(height);
    byWidth.set(recipe.minWidth, heights);
    if (i > 0) {
      const prev = spec.recipes[i - 1]!;
      const prevHeight = prev.minHeight ?? 0;
      const ordered = recipe.minWidth > prev.minWidth || (recipe.minWidth === prev.minWidth && height > prevHeight);
      if (!ordered) {
        throw new Error(`Recipe "${recipe.name}" (${recipe.minWidth}x${height}) must come after "${prev.name}" (${prev.minWidth}x${prevHeight}).`);
      }
    }
    if (recipe.areas.length !== recipe.rows.length) {
      throw new Error(`Recipe "${recipe.name}": areas has ${recipe.areas.length} rows but rows has ${recipe.rows.length} tracks.`);
    }
    for (let r = 0; r < recipe.areas.length; r++) {
      if (recipe.areas[r]!.length !== recipe.columns.length) {
        throw new Error(`Recipe "${recipe.name}" row ${r}: ${recipe.areas[r]!.length} areas do not match ${recipe.columns.length} columns.`);
      }
    }
    for (const overrideRegion of Object.keys(recipe.overrides ?? {})) {
      if (!(overrideRegion in spec.regions)) {
        throw new Error(`Recipe "${recipe.name}": override references unknown region "${overrideRegion}".`);
      }
    }
  }
  if (!byWidth.has(0)) throw new Error(`SiteSpec must include a base recipe with minWidth: 0.`);
  for (const [width, heights] of byWidth) {
    if (!heights.includes(0)) throw new Error(`Width band minWidth=${width} must include a base recipe with minHeight: 0.`);
  }
  const { areas } = structureAreaMap(spec);
  for (const recipe of spec.recipes) {
    for (const area of recipeAreas(recipe)) {
      if (!areas.has(area)) throw new Error(`Recipe "${recipe.name}": grid area "${area}" is not declared by any region or container.`);
    }
  }
  for (const [name, region] of Object.entries(spec.regions)) {
    if (region.mode === "ribbon" && !region.ribbon) {
      throw new Error(`Region "${name}" has mode "ribbon" but no ribbon geometry.`);
    }
    if (region.pairedWith !== undefined && !(region.pairedWith in spec.regions)) {
      throw new Error(`Region "${name}" has pairedWith "${region.pairedWith}", which is not a declared region.`);
    }
    if (region.titleOf !== undefined) {
      if (!(region.titleOf in spec.regions)) {
        throw new Error(`Region "${name}" has titleOf "${region.titleOf}", which is not a declared region.`);
      }
      if (region.mode !== "line") {
        throw new Error(`Region "${name}" has titleOf "${region.titleOf}" and must use mode "line".`);
      }
    }
  }
  for (const [name, flow] of Object.entries(spec.flows ?? {})) {
    if (!flow.tags.length) throw new Error(`Flow "${name}" must declare at least one content tag.`);
    if ((flow.minItems ?? 1) < 1) throw new Error(`Flow "${name}" minItems must be >= 1.`);
    if (flow.maxItems !== undefined && flow.maxItems < (flow.minItems ?? 1)) {
      throw new Error(`Flow "${name}" maxItems must be >= minItems.`);
    }
  }
}

// --- Site-Agnostic Authoring Introspection ----------------------------------

export interface PairedModule {
  readonly containerArea: string;
  readonly heading: string;
  readonly body: string;
}

export interface AuditViewport {
  readonly recipe: string;
  readonly width: number;
  readonly height: number;
  readonly label: string;
}

export interface RegionCatalogEntry {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly area: string | null;
  readonly tags: readonly string[];
  readonly mode: RegionMode;
  readonly flexibleWidth: boolean;
  readonly trackToFill: boolean;
  readonly pairedWith: string | null;
  readonly titleOf: string | null;
  readonly recipes: readonly string[];
  readonly requiredDestinations?: readonly string[];
}

export interface PoolCatalogEntry {
  readonly tag: string;
  readonly regions: readonly string[];
  readonly maxSimultaneous: number;
  readonly maxSimultaneousRecipe: string;
  readonly flexibleWidth: boolean;
  readonly mode: RegionMode;
  /** Paired heading regions driven by `title` front matter for body regions in this pool. */
  readonly pairedHeadingRegions: readonly string[];
  /** Whether every region, some regions, or no regions in this pool require a snippet `title`. */
  readonly requiresTitle: "all" | "some" | "none";
}

export interface FlowCatalogEntry {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly area: string;
  readonly tags: readonly string[];
  readonly minItems: number;
  readonly maxItems: number;
  readonly recipes: readonly string[];
}

export interface SiteCatalog {
  readonly regions: RegionCatalogEntry[];
  readonly flows: FlowCatalogEntry[];
  readonly pools: PoolCatalogEntry[];
  readonly pairs: PairedModule[];
}

function humanizeRegionName(name: string): string {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map(part => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

/** Walk `spec.structure` and explicit `pairedWith` declarations to automatically
 *  discover heading + body module pairs within shared containers/areas. */
export function inferPairedModules(spec: SiteSpec): PairedModule[] {
  const { regionArea } = structureAreaMap(spec);
  const pairs: PairedModule[] = [];
  const seen = new Set<string>();

  const addPair = (containerArea: string, heading: string, body: string): void => {
    const key = `${heading}\0${body}`;
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push({ containerArea, heading, body });
  };

  const walk = (node: StructureNode, enclosingArea?: string): void => {
    if ("site" in node || "graphic" in node || "region" in node || "stack" in node || "column" in node || "flow" in node) return;
    const area = node.attributes["data-area"] ?? enclosingArea;
    for (let i = 0; i < node.children.length - 1; i++) {
      const current = node.children[i]!;
      const next = node.children[i + 1]!;
      if ("region" in current && "region" in next) {
        const defA = spec.regions[current.region];
        const defB = spec.regions[next.region];
        if (!defA || !defB) continue;
        const areaA = defA.area ?? area;
        const areaB = defB.area ?? area;
        const modeA: RegionMode = defA.mode ?? "block";
        const modeB: RegionMode = defB.mode ?? "block";
        if (areaA && areaA === areaB && modeA === "line" && modeB === "block") {
          addPair(areaA, current.region, next.region);
        }
      }
    }
    for (const child of node.children) walk(child, area);
  };

  walk(spec.structure);

  for (const [name, def] of Object.entries(spec.regions)) {
    if (def.titleOf && def.titleOf in spec.regions) {
      const containerArea = regionArea.get(name) ?? regionArea.get(def.titleOf) ?? "";
      addPair(containerArea, name, def.titleOf);
    }
    if (!def.pairedWith) continue;
    const other = spec.regions[def.pairedWith];
    if (!other) continue;
    const modeSelf: RegionMode = def.mode ?? "block";
    const modeOther: RegionMode = other.mode ?? "block";
    const [heading, body] = modeSelf === "block" && modeOther === "line"
      ? [def.pairedWith, name]
      : [name, def.pairedWith];
    const containerArea = regionArea.get(heading) ?? regionArea.get(body) ?? "";
    addPair(containerArea, heading, body);
  }

  return pairs;
}

/** Derive a representative 2D `(width × height)` viewport matrix directly from `spec.recipes`,
 *  covering narrow, reference/typical, and wide widths across standard and tall height regimes. */
export function auditViewportsForSpec(spec: SiteSpec): AuditViewport[] {
  const uniqueWidths = [...new Set(spec.recipes.map(recipe => recipe.minWidth))].sort((a, b) => a - b);
  const viewports: AuditViewport[] = [];

  for (const recipe of spec.recipes) {
    const widthIndex = uniqueWidths.indexOf(recipe.minWidth);
    const nextWidth = uniqueWidths[widthIndex + 1];
    const maxW = nextWidth !== undefined ? nextWidth - 1 : Number.POSITIVE_INFINITY;

    const sameWidthHeights = [...new Set(
      spec.recipes
        .filter(item => item.minWidth === recipe.minWidth)
        .map(item => item.minHeight ?? 0),
    )].sort((a, b) => a - b);
    const minH = recipe.minHeight ?? 0;
    const heightIndex = sameWidthHeights.indexOf(minH);
    const nextH = sameWidthHeights[heightIndex + 1];
    const maxH = nextH !== undefined ? nextH - 1 : Number.POSITIVE_INFINITY;

    const refW = Math.min(maxW, Math.max(recipe.minWidth, Math.round(recipe.reference.width)));
    const narrowW = recipe.minWidth > 0
      ? recipe.minWidth
      : Math.min(refW, Math.max(320, Math.round(refW * 0.85)));
    const wideW = nextWidth !== undefined
      ? Math.min(maxW, Math.max(refW, nextWidth - Math.min(20, Math.max(1, Math.floor((nextWidth - recipe.minWidth) * 0.08)))))
      : Math.round(Math.max(1840, refW * 1.45, recipe.minWidth + 560));

    // Subdivide any wide ratio jump (> 1.22x) with geometric midpoints so continuous
    // width ranges (e.g. mobile 334->620px or poster 1180->1840px) have no hidden gaps.
    const anchorWidths = [...new Set([narrowW, refW, wideW])].sort((a, b) => a - b);
    const sampledWidths: number[] = [];
    for (let i = 0; i < anchorWidths.length; i++) {
      const a = anchorWidths[i]!;
      sampledWidths.push(a);
      const b = anchorWidths[i + 1];
      if (b !== undefined && b / a > 1.22) {
        const steps = Math.ceil(Math.log(b / a) / Math.log(1.22));
        for (let step = 1; step < steps; step++) {
          const mid = Math.round(a * Math.pow(b / a, step / steps));
          if (mid > a && mid < b) sampledWidths.push(mid);
        }
      }
    }

    let lowH: number;
    let midH: number;
    let highH: number;
    if (sameWidthHeights.length > 1) {
      if (nextH !== undefined) {
        const lowRatio = recipe.minWidth === 0 ? 0.78 : 0.85;
        lowH = Math.min(maxH, Math.max(minH, Math.round(recipe.reference.height * lowRatio)));
        midH = Math.min(maxH, Math.max(minH, Math.round(recipe.reference.height)));
        highH = Math.min(maxH, Math.max(midH, nextH - Math.min(20, Math.max(1, Math.floor((nextH - minH) * 0.05)))));
      } else {
        lowH = minH + 40;
        midH = Math.max(minH + 160, Math.round(recipe.reference.height * 1.28));
        highH = Math.max(minH + 420, Math.round(recipe.reference.height * 1.6));
      }
    } else {
      lowH = Math.max(540, Math.round(recipe.reference.height * 0.78));
      midH = Math.round(recipe.reference.height);
      highH = Math.round(recipe.reference.height * 1.35);
    }

    const candidates: { width: number; height: number; tag: string }[] = sampledWidths.map((w, idx) => {
      const t = sampledWidths.length > 1 ? idx / (sampledWidths.length - 1) : 0.5;
      const height = t <= 0.2 ? lowH : t >= 0.8 ? highH : midH;
      const tag = w === narrowW ? "narrow"
        : w === wideW ? "wide"
          : w === refW ? (minH === 0 ? "reference" : "typical")
            : "mid";
      return { width: w, height, tag };
    });
    // Complete the opposite 2D corners (narrow+tall and wide+short) for every recipe
    // so both extreme textScale / box-aspect-ratio combinations are audited.
    if (highH > lowH) {
      candidates.push({ width: narrowW, height: highH, tag: "narrow-tall" });
      candidates.push({ width: wideW, height: lowH, tag: "wide-short" });
    }

    const seenDims = new Set<string>();
    for (const candidate of candidates) {
      const width = Math.max(recipe.minWidth, Math.min(maxW, Math.round(candidate.width)));
      const height = Math.max(minH, Math.min(maxH, Math.round(candidate.height)));
      const key = `${width}x${height}`;
      if (seenDims.has(key)) continue;
      seenDims.add(key);
      viewports.push({
        recipe: recipe.name,
        width,
        height,
        label: `${recipe.name} · ${width}×${height} (${candidate.tag})`,
      });
    }
  }

  return viewports;
}

/** Build a complete, site-agnostic authoring catalog of every region, tag pool,
 *  maximum simultaneous multiplicity per recipe, and paired heading+body modules. */
export function describeSiteCatalog(spec: SiteSpec): SiteCatalog {
  const { regionArea } = structureAreaMap(spec);
  const pairs = inferPairedModules(spec);
  const pairedPartner = new Map<string, string>();
  for (const pair of pairs) {
    if (!pairedPartner.has(pair.heading)) pairedPartner.set(pair.heading, pair.body);
    if (!pairedPartner.has(pair.body)) pairedPartner.set(pair.body, pair.heading);
  }

  const visibleByRecipe = new Map<string, Set<string>>();
  for (const recipe of spec.recipes) {
    visibleByRecipe.set(recipe.name, visibleRegions(spec, recipe.name));
  }

  const regions: RegionCatalogEntry[] = Object.entries(spec.regions).map(([name, def]) => {
    const activeRecipes = spec.recipes
      .filter(recipe => visibleByRecipe.get(recipe.name)?.has(name))
      .map(recipe => recipe.name);
    return {
      name,
      label: def.label ?? humanizeRegionName(name),
      description: def.description ?? "",
      area: regionArea.get(name) ?? def.area ?? null,
      tags: [...def.tags],
      mode: def.mode ?? "block",
      flexibleWidth: Boolean(def.flexibleWidth),
      trackToFill: Boolean(def.trackToFill),
      pairedWith: def.pairedWith ?? def.titleOf ?? pairedPartner.get(name) ?? null,
      titleOf: def.titleOf ?? null,
      recipes: activeRecipes,
      ...(def.requiredDestinations?.length ? { requiredDestinations: [...def.requiredDestinations] } : {}),
    };
  });

  const flows: FlowCatalogEntry[] = Object.entries(spec.flows ?? {}).map(([name, def]) => {
    const activeRecipes = spec.recipes
      .filter(recipe => recipeAreas(recipe).has(def.area))
      .map(recipe => recipe.name);
    return {
      name,
      label: def.label ?? humanizeRegionName(name),
      description: def.description ?? "",
      area: def.area,
      tags: [...def.tags],
      minItems: def.minItems ?? 1,
      maxItems: def.maxItems ?? 5,
      recipes: activeRecipes,
    };
  });

  const tagOrder: string[] = [];
  const tagRegions = new Map<string, RegionCatalogEntry[]>();
  const tagFlows = new Map<string, FlowCatalogEntry[]>();
  for (const entry of regions) {
    for (const tag of entry.tags) {
      let list = tagRegions.get(tag);
      if (!list) {
        list = [];
        tagRegions.set(tag, list);
        tagOrder.push(tag);
      }
      list.push(entry);
    }
  }
  for (const flow of flows) {
    for (const tag of flow.tags) {
      if (!tagOrder.includes(tag)) tagOrder.push(tag);
      let list = tagFlows.get(tag);
      if (!list) {
        list = [];
        tagFlows.set(tag, list);
      }
      list.push(flow);
    }
  }

  const pools: PoolCatalogEntry[] = tagOrder.map(tag => {
    const members = tagRegions.get(tag) ?? [];
    const flowMembers = tagFlows.get(tag) ?? [];
    const memberNames = [...members.map(member => member.name), ...flowMembers.map(flow => flow.name)];
    let maxSimultaneous = 0;
    let maxSimultaneousRecipe = "";
    for (const recipe of spec.recipes) {
      const visible = visibleRegions(spec, recipe.name);
      const activeAreas = recipeAreas(recipe);
      let count = 0;
      for (const member of members) {
        if (visible.has(member.name)) count++;
      }
      for (const flow of flowMembers) {
        if (activeAreas.has(flow.area)) count += flow.minItems;
      }
      if (count > maxSimultaneous) {
        maxSimultaneous = count;
        maxSimultaneousRecipe = recipe.name;
      }
    }
    const modes = new Set<RegionMode>(members.map(member => member.mode));
    if (flowMembers.length) modes.add("block");
    const mode: RegionMode = modes.size === 1
      ? [...modes][0]!
      : modes.has("block") ? "block" : modes.has("ribbon") ? "ribbon" : "line";
    const headingByBody = new Map<string, string>();
    for (const [hName, hDef] of Object.entries(spec.regions)) {
      if (hDef.titleOf) headingByBody.set(hDef.titleOf, hName);
    }
    const pairedHeadingRegions = members
      .map(member => headingByBody.get(member.name))
      .filter((h): h is string => Boolean(h));
    const titledCount = pairedHeadingRegions.length + flowMembers.length;
    const totalCount = members.length + flowMembers.length;
    const requiresTitle: "all" | "some" | "none" = titledCount === 0
      ? "none"
      : titledCount === totalCount
        ? "all"
        : "some";
    return {
      tag,
      regions: memberNames,
      maxSimultaneous,
      maxSimultaneousRecipe,
      flexibleWidth: members.length > 0 && flowMembers.length === 0 && members.every(member => member.flexibleWidth),
      mode,
      pairedHeadingRegions,
      requiresTitle,
    };
  });

  return { regions, flows, pools, pairs };
}

// --- CSS & HTML Generators --------------------------------------------------

function indent(style: string, spaces = 2): string {
  const pad = " ".repeat(spaces);
  return style.trim().split("\n").map(line => `${pad}${line.trim()}`).join("\n");
}

function orientationDeclarations(orientation: Orientation): string[] {
  if (orientation === "vertical-up") {
    return ["writing-mode: vertical-rl;", "text-orientation: sideways;", "transform: rotate(180deg);"];
  }
  if (orientation === "vertical-down") {
    return ["writing-mode: vertical-rl;", "text-orientation: sideways;", "transform: none;"];
  }
  return ["writing-mode: horizontal-tb;", "text-orientation: mixed;", "transform: none;"];
}

const formatLineBounds = (lines: number | readonly [number, number]): string =>
  typeof lines === "number" ? String(lines) : `${lines[0]} ${lines[1]}`;

/** Compile a `SiteSpec` into a complete stylesheet (`regions.css`): grid areas,
 *  region styles, column tolerances, and mutually-exclusive `@media` recipe rules. */
export function renderSiteCSS(spec: SiteSpec): string {
  const blocks: string[] = [
    "/* Generated from the declarative site specification (src/site.ts + src/layout-spec.ts). Edit those. */",
  ];
  const { areas, containerAreas } = structureAreaMap(spec);
  blocks.push([...areas].map(area => `[data-area="${area}"] { grid-area: ${area}; }`).join("\n"));

  for (const [name, def] of Object.entries(spec.regions)) {
    const lines: string[] = [];
    if (def.style) lines.push(indent(def.style));
    // Default orientation for single-line rails applies immediately (even before canvas).
    if (def.orientation && def.orientation !== "horizontal" && def.mode === "line") {
      lines.push(...orientationDeclarations(def.orientation).map(line => `  ${line}`));
    }
    if (lines.length) blocks.push(`[data-fit="${name}"] {\n${lines.join("\n")}\n}`);
  }

  for (const [name, col] of Object.entries(spec.columns)) {
    blocks.push(`[data-fit-column="${name}"] { --fit-share-tolerance: ${col.shareTolerance ?? columnRules.shareTolerance}; }`);
  }

  spec.recipes.forEach((recipe, index) => {
    const media = recipeMedia(spec.recipes, index);
    const activeAreas = recipeAreas(recipe);
    const visible = visibleRegions(spec, recipe.name);
    const followerAreas = bandFollowerAreas(spec, recipe);
    const followers = bandFollowerRegions(spec, recipe);

    const rootProps: string[] = [
      `--layout-name: ${recipe.name};`,
      `--text-reference-width: ${recipe.reference.width};`,
      `--text-reference-height: ${recipe.reference.height};`,
      ...(recipe.scaleBounds ? [`--text-scale-min: ${recipe.scaleBounds[0]};`, `--text-scale-max: ${recipe.scaleBounds[1]};`] : []),
      ...Object.entries(recipe.tokens ?? {}).map(([k, v]) => `${k}: ${v};`),
      `--canvas-rows: ${recipe.rows.map(track => track.css).join(" ")};`,
      `max-width: ${recipe.maxWidth ?? "none"};`,
      `grid-template-columns: ${recipe.columns.map(track => track.css).join(" ")};`,
      `grid-template-areas:\n${recipe.areas.map(row => `      "${row.join(" ")}"`).join("\n")};`,
    ];

    const rules: string[] = [
      `  ${spec.rootSelector} {\n${rootProps.map(line => `    ${line}`).join("\n")}\n  }`,
    ];

    // Hide top-level container areas that are absent from this recipe's grid,
    // and contain top-level container band followers so they never expand basis rows.
    for (const area of containerAreas) {
      if (!activeAreas.has(area)) rules.push(`  ${spec.rootSelector} [data-area="${area}"] { display: none; }`);
      else if (followerAreas.has(area)) {
        rules.push(`  ${spec.rootSelector}[data-composition="canvas"] [data-area="${area}"] { contain: size; height: 0; min-height: 100%; align-self: stretch; justify-self: stretch; }`);
      }
    }

    // Region visibility, line bounds, orientation, and band-follower containment.
    for (const [name, def] of Object.entries(spec.regions)) {
      if (!visible.has(name)) {
        rules.push(`  ${spec.rootSelector} [data-fit="${name}"] { display: none; }`);
        continue;
      }
      const override = recipe.overrides?.[name];
      if (override?.lines !== undefined) {
        rules.push(`  [data-fit="${name}"] { --fit-lines: ${formatLineBounds(override.lines)}; }`);
      }
      // Multi-line vertical orientation activates only in canvas mode so no-JS stays readable horizontal text.
      const orientation = override?.orientation ?? (def.mode !== "line" ? def.orientation : undefined);
      if (orientation && orientation !== "horizontal") {
        rules.push(`  ${spec.rootSelector}[data-composition="canvas"] [data-fit="${name}"] { ${orientationDeclarations(orientation).join(" ")} }`);
      }
      if (followers.has(name) && regionPhase(spec, recipe, name) === "follow") {
        rules.push(`  ${spec.rootSelector}[data-composition="canvas"] [data-fit="${name}"] { contain: size; height: 0; min-height: 100%; align-self: stretch; justify-self: stretch; }`);
      }
    }

    // Fixed-height column shares (for any classic `columns` defined in the spec).
    for (const [, col] of Object.entries(spec.columns)) {
      const shares = col.shares[recipe.name] as Record<string, number> | undefined;
      for (const [member, share] of Object.entries(shares ?? {})) {
        rules.push(`  [data-fit="${member}"] { --fit-share: ${share}; }`);
      }
    }

    blocks.push(`@media ${media} {\n${rules.join("\n")}\n}`);
  });

  return `${blocks.join("\n\n")}\n`;
}

const escapeAttribute = (value: string): string => value.replace(/[&<>"']/g,
  char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function renderElement(tag: string, attributes: Readonly<Record<string, string>>, content: string): string {
  const attrs = Object.entries(attributes).map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`).join("");
  return `<${tag}${attrs}>${content}</${tag}>`;
}

function renderRibbonSVG(regionName: string, ribbon: RibbonGeometry): string {
  const pathId = `ribbon-path-${regionName}`;
  const shapes = ribbon.shapes.map(shape => {
    const attrs: Record<string, string> = { d: shape.d, fill: shape.fill };
    if (shape.stroke) {
      attrs.stroke = shape.stroke;
      attrs["vector-effect"] = "non-scaling-stroke";
    }
    if (shape.strokeWidth !== undefined) attrs["stroke-width"] = String(shape.strokeWidth);
    if (shape.strokeLinejoin) attrs["stroke-linejoin"] = shape.strokeLinejoin;
    if (shape.strokeLinecap) attrs["stroke-linecap"] = shape.strokeLinecap;
    return renderElement("path", attrs, "");
  }).join("\n");
  const art = renderElement("g", { "data-fit-ribbon-art": "" }, shapes);
  const defs = renderElement("defs", {}, renderElement("path", { id: pathId, d: ribbon.textPathD, "data-fit-ribbon-path": "" }, ""));
  const textPath = renderElement("textPath", {
    href: `#${pathId}`,
    startOffset: "50%",
    "text-anchor": "middle",
    "data-fit-text-path": "",
  }, `{{ region.${regionName} }}`);
  const text = renderElement("text", {
    class: "ribbon__text",
    "data-fit-text": "",
  }, textPath);
  return renderElement("svg", {
    class: "ribbon__svg",
    viewBox: ribbon.viewBox,
    preserveAspectRatio: "xMidYMid meet",
    "data-fit-ribbon": "",
    role: "img",
  }, `${defs}\n${art}\n${text}`);
}

function renderGraphicSVG(graphic: GraphicSpec): string {
  const inner = graphic.shapes.map(shape =>
    renderElement(shape.tag, shape.attributes, shape.text ?? ""),
  ).join("\n");
  const attrs: Record<string, string> = {
    viewBox: graphic.viewBox,
    preserveAspectRatio: "xMidYMid meet",
    ...(graphic.className ? { class: graphic.className } : {}),
    ...(graphic.label ? { role: "img", "aria-label": graphic.label } : { "aria-hidden": "true" }),
  };
  return renderElement("svg", attrs, inner);
}

/** Generate a copy-free HTML template from a `SiteSpec` (slots filled by scripts/compile.ts). */
export function renderSiteHTML(spec: SiteSpec, node: StructureNode = spec.structure): string {
  if ("site" in node) return `{{ site.${node.site} }}`;
  if ("graphic" in node) return renderGraphicSVG(node.graphic);
  if ("stack" in node) {
    const stack = spec.stacks[node.stack];
    if (!stack) throw new Error(`Unknown stack "${node.stack}".`);
    const members = stack.members.map(name => renderSiteHTML(spec, { region: name })).join("\n");
    return renderElement("div", {
      class: stack.className ?? "label__stack",
      "data-fit-stack": node.stack,
    }, members);
  }
  if ("column" in node) {
    const col = spec.columns[node.column];
    if (!col) throw new Error(`Unknown column "${node.column}".`);
    const members = col.members.map(name => renderSiteHTML(spec, { region: name })).join("\n");
    return renderElement("div", {
      class: col.className ?? "label__column",
      ...(col.area ? { "data-area": col.area } : {}),
      "data-fit-column": node.column,
    }, members);
  }
  if ("flow" in node) {
    const flow = spec.flows?.[node.flow];
    if (!flow) throw new Error(`Unknown flow "${node.flow}".`);
    const hTag = flow.headingTag ?? "h2";
    const bTag = flow.bodyTag ?? "div";
    const headingEl = renderElement(
      hTag,
      { class: flow.headingClassName, "data-fit-flow-heading": "" },
      `<p data-fit-text>{{ flow.${node.flow}.title }}</p>`,
    );
    const bodyEl = renderElement(
      bTag,
      { class: flow.bodyClassName, "data-fit-flow-body": "" },
      `<p data-fit-text>{{ flow.${node.flow}.body }}</p>`,
    );
    return renderElement(
      flow.tag ?? "aside",
      { class: flow.className, "data-area": flow.area, "data-fit-flow": node.flow },
      `${headingEl}\n${bodyEl}`,
    );
  }
  if ("region" in node) {
    const def = spec.regions[node.region];
    if (!def) throw new Error(`Unknown region "${node.region}".`);
    const attributes: Record<string, string> = { ...def.attributes, class: def.className, "data-fit": node.region };
    if (def.area) attributes["data-area"] = def.area;
    if (def.profile) attributes["data-fit-profile"] = def.profile;
    if (def.mode) attributes["data-fit-mode"] = def.mode;
    if (def.trackToFill) attributes["data-fit-track-fill"] = "";
    if (def.mode === "ribbon" && def.ribbon) {
      return renderElement(def.tag, attributes, renderRibbonSVG(node.region, def.ribbon));
    }
    const textTag = def.textTag ?? "p";
    return renderElement(def.tag, attributes, `<${textTag} data-fit-text>{{ region.${node.region} }}</${textTag}>`);
  }
  return renderElement(node.tag, node.attributes, node.children.map(child => renderSiteHTML(spec, child)).join("\n"));
}
