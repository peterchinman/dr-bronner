/* Interactive clickable visual layout blueprint derived 100% from SiteSpec.
   Zero hardcoded area, region, or recipe names: automatically adapts when
   breakpoints are added, outer wings are split, or regions are renamed. */
import { recipeAreas, structureAreaMap } from "../layout-spec.ts";
import type { RecipeSpec, SiteSpec, StructureNode, Track } from "../layout-spec.ts";

export type CoverageTone = "covered" | "partial" | "missing" | "neutral";

export interface RecipeGroup {
  readonly baseName: string;
  readonly minWidth: number;
  readonly standard: RecipeSpec;
  readonly tall: RecipeSpec | null;
}

/** Group recipes into ordered width bands with optional tall variants (`minHeight > 0`). */
export function groupRecipes(spec: SiteSpec): RecipeGroup[] {
  const byWidth = new Map<number, RecipeSpec[]>();
  for (const recipe of spec.recipes) {
    const list = byWidth.get(recipe.minWidth) ?? [];
    list.push(recipe);
    byWidth.set(recipe.minWidth, list);
  }
  const groups: RecipeGroup[] = [];
  for (const [minWidth, list] of [...byWidth.entries()].sort((a, b) => a[0] - b[0])) {
    const sorted = [...list].sort((a, b) => (a.minHeight ?? 0) - (b.minHeight ?? 0));
    const standard = sorted[0]!;
    const tall = sorted.find(r => (r.minHeight ?? 0) > 0) ?? null;
    groups.push({ baseName: standard.name, minWidth, standard, tall });
  }
  return groups;
}

/** Walk `spec.structure` in visual document order to collect every region belonging to each grid area. */
function orderedRegionsByArea(spec: SiteSpec): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const { regionArea } = structureAreaMap(spec);

  const push = (regionName: string): void => {
    const area = regionArea.get(regionName);
    if (!area) return;
    const list = result.get(area) ?? [];
    if (!list.includes(regionName)) list.push(regionName);
    result.set(area, list);
  };

  const walk = (node: StructureNode): void => {
    if ("site" in node || "graphic" in node) return;
    if ("region" in node) {
      push(node.region);
      return;
    }
    if ("stack" in node) {
      const stack = spec.stacks[node.stack];
      if (stack) for (const member of stack.members) push(member);
      return;
    }
    if ("column" in node) {
      const col = spec.columns[node.column];
      if (col) for (const member of col.members) push(member);
      return;
    }
    if ("flow" in node) {
      const flow = spec.flows?.[node.flow];
      if (flow) {
        const list = result.get(flow.area) ?? [];
        if (!list.includes(node.flow)) list.push(node.flow);
        result.set(flow.area, list);
      }
      return;
    }
    for (const child of node.children) walk(child);
  };

  walk(spec.structure);
  for (const regionName of Object.keys(spec.regions)) push(regionName);
  for (const [flowName, flow] of Object.entries(spec.flows ?? {})) {
    const list = result.get(flow.area) ?? [];
    if (!list.includes(flowName)) list.push(flowName);
    result.set(flow.area, list);
  }
  return result;
}

function worstTone(tones: readonly CoverageTone[]): CoverageTone {
  if (tones.includes("missing")) return "missing";
  if (tones.includes("partial")) return "partial";
  if (tones.includes("covered")) return "covered";
  return "neutral";
}

/** Convert a recipe column track into a readable miniature blueprint proportion. */
function blueprintColumnTrack(track: Track, totalColumns: number): string {
  if (track.kind === "rail") return totalColumns >= 9 ? "16px" : "20px";
  if (track.kind === "lines") return totalColumns >= 9 ? "minmax(22px, 0.7fr)" : "minmax(26px, 0.78fr)";
  if (track.kind === "minmax") {
    const nums = [...track.css.matchAll(/(\d+(?:\.\d+)?)px/g)].map(m => Number(m[1]));
    const maxPx = nums.length ? Math.max(...nums) : 200;
    const weight = Math.max(0.95, Math.min(2.15, maxPx / 165));
    return `minmax(0, ${weight.toFixed(2)}fr)`;
  }
  if (track.kind === "fr") return "minmax(0, 1fr)";
  if (track.kind === "fixed") return "minmax(24px, 0.75fr)";
  return "minmax(0, 1fr)";
}

/** Convert a recipe row track into a compact vertical proportion for the blueprint. */
function blueprintRowTrack(track: Track, rowAreas: readonly string[], regionsByArea: ReadonlyMap<string, readonly string[]>): string {
  if (track.kind === "fixed") return "22px";
  if (track.kind === "fill") {
    const min = track.minPx ?? 100;
    return min < 85 ? "minmax(26px, 0.65fr)" : "minmax(38px, 1fr)";
  }
  if (track.kind === "intrinsic") {
    const basis = track.basis;
    const basisMembers = basis ? (regionsByArea.get(basis)?.length ?? 1) : 1;
    // Rows hosting multi-region stacks (like a center panel) deserve taller height.
    if (basisMembers >= 2 && rowAreas.some(a => a !== basis)) {
      return "minmax(108px, 2.2fr)";
    }
    return "minmax(28px, auto)";
  }
  return "minmax(26px, auto)";
}

function shortRegionLabel(fullLabel: string, fallbackName: string, compact = false): string {
  const raw = fullLabel.trim() || fallbackName;
  // Strip verbose parenthetical notes for miniature blueprint boxes.
  const withoutParens = raw.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
  // Prefer the concise segment after an em-dash if it keeps the label clear.
  const dashIdx = withoutParens.indexOf("—");
  let concise = withoutParens;
  if (dashIdx > 0 && (compact || withoutParens.length > 16)) {
    const tail = withoutParens.slice(dashIdx + 1).trim();
    if (tail.length >= 3) concise = tail;
  }
  if (compact) {
    const words = concise.split(/\s+/).filter(Boolean);
    if (words.length >= 2 && concise.length > 10) {
      // Keep the distinctive short keyword (e.g. "Upper", "Lower", "Title", "Body", "Callout")
      const last = words[words.length - 1]!;
      const first = words[0]!;
      if (/^(title|heading|body|callout|note)$/i.test(last)) return last;
      if (first.length <= 7) return first;
    }
  }
  return concise;
}

export interface BlueprintRenderOptions {
  readonly container: HTMLElement;
  readonly spec: SiteSpec;
  readonly recipeName: string;
  readonly regionLabels: ReadonlyMap<string, string>;
  readonly regionTones: ReadonlyMap<string, CoverageTone>;
  readonly selectedRegion: string | null;
  readonly selectedTags: ReadonlySet<string>;
  readonly onSelectRegion: (regionName: string) => void;
}

interface AreaBounds {
  readonly area: string;
  readonly rowStart: number;
  readonly rowEnd: number;
  readonly colStart: number;
  readonly colEnd: number;
}

function computeAreaBounds(recipe: RecipeSpec): AreaBounds[] {
  const map = new Map<string, { r1: number; r2: number; c1: number; c2: number }>();
  recipe.areas.forEach((row, r) => {
    row.forEach((cell, c) => {
      if (!cell || cell === ".") return;
      const prev = map.get(cell);
      if (!prev) {
        map.set(cell, { r1: r + 1, r2: r + 2, c1: c + 1, c2: c + 2 });
      } else {
        prev.r1 = Math.min(prev.r1, r + 1);
        prev.r2 = Math.max(prev.r2, r + 2);
        prev.c1 = Math.min(prev.c1, c + 1);
        prev.c2 = Math.max(prev.c2, c + 2);
      }
    });
  });
  return [...map.entries()].map(([area, b]) => ({
    area,
    rowStart: b.r1,
    rowEnd: b.r2,
    colStart: b.c1,
    colEnd: b.c2,
  }));
}

/** Render the interactive 2D layout blueprint for `recipeName` into `container`. */
export function renderBlueprint(options: BlueprintRenderOptions): void {
  const { container, spec, recipeName, regionLabels, regionTones, selectedRegion, selectedTags, onSelectRegion } = options;
  const recipe = spec.recipes.find(r => r.name === recipeName) ?? spec.recipes[0];
  if (!recipe) {
    container.replaceChildren();
    return;
  }

  const regionsByArea = orderedRegionsByArea(spec);
  const activeAreas = recipeAreas(recipe);
  const boundsList = computeAreaBounds(recipe);

  const frame = document.createElement("div");
  frame.className = "bp-frame";

  const grid = document.createElement("div");
  grid.className = "bp-grid";
  grid.style.gridTemplateColumns = recipe.columns.map(col => blueprintColumnTrack(col, recipe.columns.length)).join(" ");
  grid.style.gridTemplateRows = recipe.rows
    .map((track, idx) => blueprintRowTrack(track, recipe.areas[idx] ?? [], regionsByArea))
    .join(" ");

  for (const bounds of boundsList) {
    if (!activeAreas.has(bounds.area)) continue;
    const members = (regionsByArea.get(bounds.area) ?? []).filter(name => name in spec.regions || Boolean(spec.flows?.[name]));
    const colSpan = bounds.colEnd - bounds.colStart;
    const rowSpan = bounds.rowEnd - bounds.rowStart;
    const isNarrowVertical = colSpan === 1 && (
      recipe.columns[bounds.colStart - 1]?.kind === "rail" ||
      (recipe.columns[bounds.colStart - 1]?.kind === "lines" && recipe.rows[bounds.rowStart - 1]?.kind !== "fixed")
    );

    if (members.length <= 1) {
      const regionName = members[0];
      const def = regionName ? spec.regions[regionName] : undefined;
      const flowDef = regionName ? spec.flows?.[regionName] : undefined;
      const fullLabel = regionName ? (regionLabels.get(regionName) ?? flowDef?.label ?? regionName) : bounds.area;
      const tone: CoverageTone = regionName ? (regionTones.get(regionName) ?? "neutral") : "neutral";
      const isExact = Boolean(regionName && selectedRegion === regionName);
      const effectiveTags = def ? def.tags : (flowDef ? flowDef.tags : []);
      const isSibling = Boolean(!isExact && effectiveTags.some(t => selectedTags.has(t)));

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "bp-area";
      if (isNarrowVertical) btn.classList.add("bp-area--vertical");
      if (isExact) btn.classList.add("is-selected");
      else if (isSibling) btn.classList.add("is-sibling");
      btn.dataset.tone = tone;
      btn.dataset.area = bounds.area;
      if (regionName) btn.dataset.region = regionName;
      btn.style.gridColumn = `${bounds.colStart} / ${bounds.colEnd}`;
      btn.style.gridRow = `${bounds.rowStart} / ${bounds.rowEnd}`;
      btn.title = regionName ? `${fullLabel} (${regionName})` : bounds.area;

      const isCompactSingle = colSpan === 1 && rowSpan === 1 && recipe.columns.length >= 5;
      const text = document.createElement("span");
      text.className = "bp-area__label";
      text.textContent = shortRegionLabel(fullLabel, regionName ?? bounds.area, isCompactSingle);
      btn.appendChild(text);

      if (regionName) {
        btn.addEventListener("click", () => onSelectRegion(regionName));
      } else {
        btn.disabled = true;
      }
      grid.appendChild(btn);
      continue;
    }

    // Multi-region container area (e.g. center panel, arched hero banner, stacked wings, outer columns)
    const box = document.createElement("div");
    box.className = "bp-area bp-area--container";
    box.dataset.area = bounds.area;
    box.dataset.tone = worstTone(members.map(m => regionTones.get(m) ?? "neutral"));
    box.style.gridColumn = `${bounds.colStart} / ${bounds.colEnd}`;
    box.style.gridRow = `${bounds.rowStart} / ${bounds.rowEnd}`;

    for (const regionName of members) {
      const def = spec.regions[regionName];
      const fullLabel = regionLabels.get(regionName) ?? regionName;
      const tone: CoverageTone = regionTones.get(regionName) ?? "neutral";
      const isExact = selectedRegion === regionName;
      const partnerTags = def?.titleOf ? (spec.regions[def.titleOf]?.tags ?? []) : [];
      const effectiveTags = def ? [...def.tags, ...partnerTags] : [];
      const isSibling = !isExact && effectiveTags.some(t => selectedTags.has(t));

      const slotBtn = document.createElement("button");
      slotBtn.type = "button";
      slotBtn.className = "bp-slot";
      if (isExact) slotBtn.classList.add("is-selected");
      else if (isSibling) slotBtn.classList.add("is-sibling");
      if (def?.mode === "line" || def?.mode === "ribbon") slotBtn.dataset.compact = "true";
      slotBtn.dataset.tone = tone;
      slotBtn.dataset.region = regionName;
      slotBtn.title = `${fullLabel} (${regionName})`;
      const isNarrowContainer = colSpan === 1 && recipe.columns.length >= 7;
      slotBtn.textContent = shortRegionLabel(fullLabel, regionName, isNarrowContainer);
      slotBtn.addEventListener("click", () => onSelectRegion(regionName));
      box.appendChild(slotBtn);
    }

    grid.appendChild(box);
  }

  frame.appendChild(grid);

  const meta = document.createElement("div");
  meta.className = "bp-meta";
  const heightNote = recipe.minHeight ? ` · height ≥ ${recipe.minHeight}px` : "";
  meta.innerHTML = `<span>${recipe.name} (${recipe.columns.length} cols × ${recipe.rows.length} rows)</span><span>width ≥ ${recipe.minWidth}px${heightNote}</span>`;

  container.replaceChildren(frame, meta);
}
