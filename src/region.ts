/* A region on the page: its element, its text leaf and its candidate
   sources. createRegion builds one from the compiled collection, and
   readFitInput turns its current geometry and type into the plain values the
   search works on. render.ts paints a result back into it. */
import { contentSize, outerBlockSize, readLineBounds } from "./fit-geometry.ts";
import type { ContentSize, LineBounds } from "./fit-geometry.ts";
import { clamp, fitProfiles } from "./fit-rules.ts";
import { fitCandidates } from "./fit-search.ts";
import type { Fit, FitInput, FitSearchOptions } from "./fit-search.ts";
import type { ColumnInput } from "./column-search.ts";
import type { RegionOverride, RibbonGeometry } from "./layout-spec.ts";
import { unsupportedPretextReason } from "./text-measure.ts";
import type { Measurer } from "./text-measure.ts";
import { baseSourceId, sourceGroup, sourceParts } from "./collection.ts";
import type { Part, RegionPool } from "./collection.ts";

/** One span per chosen line, drawn hyphen on broken words, final-grapheme tail, and multi-line link group ID. */
export const LINE_ATTRIBUTE = "data-fit-line";
export const HYPHEN_ATTRIBUTE = "data-fit-hyphen";
export const TAIL_ATTRIBUTE = "data-fit-tail";
export const LINK_GROUP_ATTRIBUTE = "data-fit-link-group";

export interface RegionSource {
  id: string;
  group: string;
  fragment: DocumentFragment;
  /** The fragment as text runs and in-page destinations, for measuring and re-rendering. */
  parts: Part[];
  text: string;
}

/* A region's pool is every compiled source carrying one of its tags; the
   server rendered the pool's default. `rendered` is what the DOM shows now
   and `renderedKey` which rendering of it (plain or one span per line). */
export interface Region {
  name: string;
  element: HTMLElement;
  target: Element;
  /** Present on `mode === "ribbon"` regions: the `<textPath>` and `<path>` elements inside the SVG. */
  textPath: SVGTextPathElement | null;
  ribbonPath: SVGGeometryElement | null;
  ribbon: RibbonGeometry | null;
  sources: RegionSource[];
  sourcesUniform: boolean;
  defaultId: string;
  rendered: string;
  renderedKey: string;
}

const typeProperties = [
  "fontFamily", "fontWeight", "fontStyle", "fontStretch", "fontKerning",
  "fontFeatureSettings", "fontVariationSettings", "fontOpticalSizing", "fontVariant", "textTransform", "textAlign",
  "hyphens", "wordSpacing", "wordBreak", "lineBreak", "writingMode", "textOrientation", "direction",
] as const;
const inlineProperties = [...typeProperties, "fontSize", "letterSpacing", "verticalAlign", "whiteSpace"] as const;

function fragmentFor(parts: readonly Part[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const part of parts) {
    if (part.href !== undefined) {
      const anchor = document.createElement("a");
      anchor.className = "fit-link";
      anchor.href = part.href;
      if (part.id) anchor.id = part.id;
      anchor.textContent = part.text;
      fragment.append(anchor);
    } else if (part.id) {
      const span = document.createElement("span");
      span.id = part.id;
      span.textContent = part.text;
      fragment.append(span);
    } else fragment.append(document.createTextNode(part.text));
  }
  return fragment;
}

/** Server-rendered content as parts: links and destination spans keep their metadata, everything else is text. */
function partsOf(nodes: Iterable<Node>): Part[] {
  const parts: Part[] = [];
  for (const node of nodes) {
    const text = node.textContent ?? "";
    if (node instanceof HTMLAnchorElement && node.hasAttribute("href")) {
      const part: Part = { href: node.getAttribute("href")!, text };
      if (node.id) part.id = node.id;
      parts.push(part);
    } else if (node instanceof HTMLElement && node.id) {
      parts.push({ id: node.id, text });
    } else if (text) {
      parts.push({ text });
    }
  }
  return parts;
}

function regionSource(id: string, parts: Part[], group = id): RegionSource {
  return { id, group, fragment: fragmentFor(parts), parts, text: parts.map(part => part.text).join("") };
}

const destinationsOf = (fragment: ParentNode): string =>
  [...fragment.querySelectorAll("[id]")].map(node => node.id).sort().join("|");

export function createRegion(
  element: HTMLElement,
  { sources = [], defaultId }: Partial<RegionPool> = {},
  ribbon: RibbonGeometry | null = null,
): Region {
  const name = element.dataset.fit ?? "(unnamed)";
  const target = element.querySelector("[data-fit-text]");
  if (!target) throw new Error(`Missing text node for ${name}`);
  const textPath = element.querySelector<SVGTextPathElement>("[data-fit-text-path]");
  const ribbonPath = element.querySelector<SVGGeometryElement>("[data-fit-ribbon-path]");
  // Without the compiled collection, the rendered passage is the only candidate.
  // Fitted lines have lost their soft hyphens and gained drawn ones, so they cannot be read back as a source.
  if (!sources.length && target.querySelector(`[${LINE_ATTRIBUTE}]`)) {
    throw new Error(`${name}: the text is already fitted; keep using its Region instead of reading the passage back.`);
  }
  const contentHost: ParentNode = textPath ?? target;
  const candidates: RegionSource[] = sources.length
    ? sources.map(source => regionSource(source.id, sourceParts(source), sourceGroup(source)))
    : [regionSource(defaultId ?? `rendered:${name}`, partsOf(contentHost.childNodes))];
  if (new Set(candidates.map(source => source.id)).size !== candidates.length) throw new Error(`${name}: source IDs must be unique.`);
  const fallback = candidates.find(source => source.id === defaultId)
    ?? (defaultId ? candidates.find(source => baseSourceId(source.id) === defaultId) : undefined)
    ?? (sources.length ? null : candidates[0]);
  if (!fallback) throw new Error(`${name}: the default source ${defaultId} is not in its pool.`);
  const required = destinationsOf(fallback.fragment);
  for (const source of candidates) {
    if (destinationsOf(source.fragment) !== required) throw new Error(`${name}/${source.id} must carry the in-page destinations ${required || "(none)"}.`);
  }
  const sourcesUniform = !candidates.some(source => [...source.fragment.querySelectorAll("*")].some(node => {
    if (node.tagName === "SPAN") return [...node.attributes].some(attribute => attribute.name !== "id");
    if (node.tagName === "A") return [...node.attributes].some(attribute => attribute.name !== "href" && attribute.name !== "class" && attribute.name !== "id");
    return true;
  }));
  return { name, element, target, textPath, ribbonPath, ribbon, sources: candidates, sourcesUniform, defaultId: fallback.id, rendered: fallback.id, renderedKey: fallback.id };
}

export function availableSpace(element: HTMLElement): ContentSize & { style: CSSStyleDeclaration } {
  const style = getComputedStyle(element);
  return { ...contentSize(style), style };
}

function isUniformParagraph(region: Region): boolean {
  if (region.element.dataset.fitMode === "ribbon") return true;
  if (!region.sourcesUniform) return false;
  // Preserve inline destinations in the actual DOM. Flatten only plain spans
  // for measurement, and refuse custom inline markup or typography. The
  // fitter's own line spans and hyphens are expected.
  return [...region.target.querySelectorAll("*")].every(node => {
    if (node.hasAttribute(LINE_ATTRIBUTE) || node.hasAttribute(HYPHEN_ATTRIBUTE) || node.hasAttribute(TAIL_ATTRIBUTE)) return true;
    const reference = getComputedStyle(node.parentElement ?? region.target);
    const inline = getComputedStyle(node);
    return inline.display === "inline" && inlineProperties.every(property => inline[property] === reference[property]);
  });
}

const isProfileName = (name: string): name is keyof typeof fitProfiles => Object.hasOwn(fitProfiles, name);

export function overrideLineBounds(override?: RegionOverride): LineBounds | null {
  const lines = override?.lines;
  if (lines === undefined) return null;
  return typeof lines === "number"
    ? { min: lines, max: lines }
    : { min: Math.min(lines[0], lines[1]), max: Math.max(lines[0], lines[1]) };
}

/** Usable arc length along a curved SVG ribbon path, in SVG user units. */
export function ribbonUsableLength(region: Region): number {
  if (!region.ribbonPath) return 0;
  const total = region.ribbonPath.getTotalLength();
  const activeInset = parseFloat(region.element.dataset.fitRibbonInset ?? "");
  const inset = Number.isFinite(activeInset) ? activeInset : (region.ribbon?.inset ?? 20);
  return Math.max(0, total - 2 * inset);
}

/** Sync the ribbon SVG between compact taller phone proportions (< 560px) and full desktop proportions. */
function syncRibbonGeometry(region: Region): { viewBoxWidth: number; inset: number } {
  const { element, ribbon, ribbonPath } = region;
  const svg = element.querySelector<SVGSVGElement>("[data-fit-ribbon]");
  const art = element.querySelector<SVGGElement>("[data-fit-ribbon-art]");
  const hostWidth = element.getBoundingClientRect().width;
  const useCompact = Boolean(ribbon?.compactWidth && ribbon?.compactTextPathD && hostWidth > 0 && hostWidth < 560);
  const viewBoxWidth = useCompact ? ribbon!.compactWidth! : (ribbon?.width ?? 627);
  const viewBoxHeight = ribbon?.height ?? 86.2193;
  const inset = useCompact ? (ribbon?.compactInset ?? ribbon?.inset ?? 15) : (ribbon?.inset ?? 20);
  if (svg && ribbon) {
    svg.setAttribute("viewBox", `0 0 ${viewBoxWidth} ${viewBoxHeight}`);
    svg.style.aspectRatio = `${viewBoxWidth} / ${viewBoxHeight}`;
  }
  if (art && ribbon) {
    if (useCompact) art.setAttribute("transform", `scale(${(viewBoxWidth / ribbon.width).toFixed(6)} 1)`);
    else art.removeAttribute("transform");
  }
  if (ribbonPath && ribbon) {
    ribbonPath.setAttribute("d", useCompact ? ribbon.compactTextPathD! : ribbon.textPathD);
  }
  element.dataset.fitRibbonInset = String(inset);
  return { viewBoxWidth, inset };
}

/** Read a curved SVG ribbon region into a standard single-line FitInput in SVG user coordinates. */
function readRibbonFitInput(region: Region, textScale: number): FitInput {
  const { element, name, target, ribbon } = region;
  const profileName = element.dataset.fitProfile ?? "label";
  if (!isProfileName(profileName)) throw new Error(`${name}: unknown fitting profile ${profileName}.`);
  const { viewBoxWidth } = syncRibbonGeometry(region);
  const svg = element.querySelector<SVGSVGElement>("[data-fit-ribbon]");
  // Clear prior fitted inline font-size/letter-spacing so getComputedStyle reads
  // the authored CSS baseline (.ribbon__text) rather than accumulating drift across resizes.
  const targetStyle = (target as SVGElement).style;
  targetStyle.removeProperty("font-size");
  targetStyle.removeProperty("letter-spacing");
  const svgStyle = getComputedStyle(target);
  const baseFontSize = ribbon?.fontSize ?? (parseFloat(svgStyle.fontSize) || 21);
  const [minSize, maxSize] = ribbon?.fontSizeRange ?? [baseFontSize * 0.8, baseFontSize * 1.15];
  const renderedWidth = svg?.getBoundingClientRect().width ?? 0;
  // Keep on-screen ribbon text harmonious with --text-scale while staying comfortably inside the white band.
  const svgScale = renderedWidth > 0 ? renderedWidth / viewBoxWidth : 1;
  const size = clamp((baseFontSize * textScale) / svgScale, minSize, maxSize);
  const cssSize = parseFloat(svgStyle.fontSize) || baseFontSize;
  const cssTracking = parseFloat(svgStyle.letterSpacing) || 0;
  const baseTracking = (cssTracking / cssSize) * size;
  const { fontStyle, fontWeight, fontFamily, textTransform } = svgStyle;
  return {
    name,
    mode: "line",
    profile: fitProfiles[profileName],
    style: { fontStyle, fontWeight, fontFamily, textTransform },
    size,
    baseTracking,
    baseLeading: 1,
    inline: ribbonUsableLength(region),
    block: ribbon?.bandHeight ?? 36,
    lineBounds: null,
    optimizeBreaks: false,
    language: element.closest<HTMLElement>("[lang]")?.lang || document.documentElement.lang || "en",
    sources: region.sources.filter(source => source.text.trim().length > 0).map(source => ({ id: source.id, group: source.group, text: source.text })),
  };
}

export interface ReadFitOptions {
  /** Declarative recipe override for this region; falls back to `--fit-lines` CSS property when omitted. */
  override?: RegionOverride;
  /** Shared composition text scale, used by SVG ribbon regions to size text in SVG user coordinates. */
  textScale?: number;
}

/* Everything the search needs about a region right now, as plain values.
   Geometry and typography come from the page's computed styles; line bounds
   come directly from the active recipe in src/site.ts (falling back to CSS
   `--fit-lines` for standalone fixtures). */
export function readFitInput(region: Region, { override, textScale = 1 }: ReadFitOptions = {}): FitInput {
  if (region.element.dataset.fitMode === "ribbon") return readRibbonFitInput(region, textScale);
  const { element, name } = region;
  const space = availableSpace(element);
  const mode = element.dataset.fitMode === "line" ? "line" : "block";
  const profileName = element.dataset.fitProfile ?? "body";
  if (!isProfileName(profileName)) throw new Error(`${name}: unknown fitting profile ${profileName}.`);
  const unsupported = unsupportedPretextReason(space.style);
  if (unsupported) throw new Error(`${name}: ${unsupported}`);
  if (!isUniformParagraph(region)) throw new Error(`${name}: mixed inline typography is outside the Pretext adapter.`);
  const size = parseFloat(space.style.fontSize);
  const lineHeight = parseFloat(space.style.lineHeight);
  if (!Number.isFinite(lineHeight)) throw new Error(`${name}: line-height is ${space.style.lineHeight}; give the type role a length or number so leading is defined.`);
  const { fontStyle, fontWeight, fontFamily, textTransform } = space.style;
  const specBounds = overrideLineBounds(override);
  return {
    name, mode, profile: fitProfiles[profileName],
    style: { fontStyle, fontWeight, fontFamily, textTransform },
    size,
    baseTracking: parseFloat(space.style.letterSpacing) || 0,
    baseLeading: lineHeight / size,
    inline: space.inline,
    block: space.block,
    // A line-bounded region is at least min and at most max lines high: its
    // block size follows the fit, and text with fewer lines than min underfills it.
    lineBounds: mode === "block" ? (specBounds ?? readLineBounds(space.style)) : null,
    optimizeBreaks: space.style.textAlign === "justify",
    ...(element.hasAttribute("data-fit-track-fill") ? { trackToFill: true } : {}),
    language: element.closest<HTMLElement>("[lang]")?.lang || document.documentElement.lang || "en",
    sources: region.sources.filter(source => source.text.trim().length > 0).map(source => ({ id: source.id, group: source.group, text: source.text })),
  };
}

/** A column on the page: its element and its member regions, top to bottom. */
export interface Column {
  name: string;
  element: HTMLElement;
  members: Region[];
}

export function createColumn(element: HTMLElement, regions: readonly Region[]): Column {
  const name = element.dataset.fitColumn ?? "(unnamed)";
  const members = [...element.children].map(child => regions.find(region => region.element === child));
  if (!members.length || members.some(member => !member)) throw new Error(`Column ${name} must hold only its member regions.`);
  return { name, element, members: members as Region[] };
}

/** An intrinsic stack on the page: its wrapper element and member regions, top to bottom. */
export interface IntrinsicStack {
  name: string;
  element: HTMLElement;
  members: Region[];
}

export function createStack(element: HTMLElement, regions: readonly Region[]): IntrinsicStack {
  const name = element.dataset.fitStack ?? "(unnamed)";
  const members = [...element.children].map(child => regions.find(region => region.element === child));
  if (!members.length || members.some(member => !member)) throw new Error(`Stack ${name} must hold only its member regions.`);
  return { name, element, members: members as Region[] };
}

/* The height a column's members may give their text, and each member's
   designed share in the active recipe, from the page. The column's own box
   does not depend on its content, so this holds whether the members are
   composed or at their designed shares. This only reads the page. */
export function readColumnInput(column: Column, inputs: readonly FitInput[]): ColumnInput {
  const style = getComputedStyle(column.element);
  const members = column.members.map((region, index) => {
    const input = inputs[index]!;
    const memberStyle = getComputedStyle(region.element);
    if (input.mode !== "block" || input.lineBounds || /^(vertical|sideways)-/.test(memberStyle.writingMode)) {
      throw new Error(`${column.name}: ${region.name} must be a horizontal block region without line bounds to share the column.`);
    }
    const share = parseFloat(memberStyle.getPropertyValue("--fit-share"));
    if (!(share > 0)) throw new Error(`${column.name}: ${region.name} has no designed share in this recipe; add one to the column in src/site.ts.`);
    return { input, share, edges: outerBlockSize(memberStyle, 0) };
  });
  const total = members.reduce((sum, member) => sum + member.share, 0);
  if (Math.abs(total - 1) > 1e-6) throw new Error(`${column.name}: the designed shares sum to ${total}, not 1.`);
  const gaps = (parseFloat(style.rowGap) || 0) * (members.length - 1);
  const tolerance = parseFloat(style.getPropertyValue("--fit-share-tolerance"));
  return {
    name: column.name,
    height: contentSize(style).block - gaps - members.reduce((sum, member) => sum + member.edges, 0),
    members: members.map(({ input, share }) => ({ input, share })),
    ...(Number.isFinite(tolerance) ? { shareTolerance: tolerance } : {}),
  };
}

/** Read a region and search its pool in one step. The composition batches the reads itself. */
export function fitRegion(region: Region, measurer: Measurer, options: FitSearchOptions = {}): Fit | null {
  return fitCandidates(readFitInput(region), measurer, options);
}
