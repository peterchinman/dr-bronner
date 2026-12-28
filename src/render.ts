/* Painting a fit or a plain passage into a region, and checking the painted result. */
import { containsInline, inlineBounds, outerBlockSize } from "./fit-geometry.ts";
import { availableSpace, HYPHEN_ATTRIBUTE, LINE_ATTRIBUTE, LINK_GROUP_ATTRIBUTE, ribbonUsableLength, TAIL_ATTRIBUTE } from "./region.ts";
import type { Region, RegionSource } from "./region.ts";
import type { Fit } from "./fit-search.ts";
import { graphemeSegmenter } from "./text-measure.ts";
import type { TextLayout, TextLine } from "./text-measure.ts";
import { PREDICTION_MARGIN } from "./fit-rules.ts";
import { preservingSelection } from "./text-selection.ts";

const fitProperties = ["--fit-line-height", "--fit-letter-spacing"];
type EdgeProperty = "paddingTop" | "paddingBottom" | "paddingLeft" | "paddingRight"
  | "borderTopWidth" | "borderBottomWidth" | "borderLeftWidth" | "borderRightWidth";
const SOFT_HYPHENS = /­/g;

/* A justified line is set PREDICTION_MARGIN short of its measure, shrinking
   its spaces as far as needed, and the browser's justification, which only
   ever widens spaces, closes the rest exactly. A line Pretext predicted a
   hair narrow can then never paint past its edge. The result is the CSS
   word-spacing to write, rounded down to the browser's 1/64px unit; zero
   when the line already falls short by the margin. */
export function renderedWordSpacing(line: Pick<TextLine, "justified" | "spaces" | "natural" | "width">): number {
  if (!line.justified || !line.spaces) return 0;
  return Math.min(0, Math.floor((line.width - PREDICTION_MARGIN - line.natural) / line.spaces * 64) / 64);
}

/* One inline-block span per chosen line. The browser justifies each span to
   the measure; a line whose spaces shrink carries the negative word-spacing
   that brings it to the measure. A space between spans keeps copied text
   intact; a line broken inside a word gets an unselectable hyphen instead
   (inside the anchor when a linked word breaks across lines). Soft hyphens
   never reach the DOM. A destination that runs over several lines keeps its
   ID on its first fragment; multi-line links share `data-fit-link-group` so
   hover/focus highlights every line together. */
export function renderLines(source: RegionSource, layout: TextLayout): DocumentFragment {
  const fragment = document.createDocumentFragment();
  let offset = 0;
  const parts = source.parts.map((part, partIndex) => {
    const range = { ...part, partIndex, start: offset, end: offset + part.text.length };
    offset += part.text.length;
    return range;
  });
  const placed = new Set<string>();
  const placedLinks = new Set<number>();
  layout.lines.forEach((line, index) => {
    const wrapper = document.createElement("span");
    wrapper.setAttribute(LINE_ATTRIBUTE, line.justified ? "justify" : "natural");
    const wordSpacing = renderedWordSpacing(line);
    if (wordSpacing < 0) wrapper.style.wordSpacing = `${wordSpacing}px`;
    let lastAnchor: HTMLAnchorElement | null = null;
    for (const part of parts) {
      const start = Math.max(line.start, part.start);
      const end = Math.min(line.end, part.end);
      if (start >= end) continue;
      const text = part.text.slice(start - part.start, end - part.start).replace(SOFT_HYPHENS, "");
      if (!text) continue;
      if (part.href !== undefined) {
        const anchor = document.createElement("a");
        anchor.className = "fit-link";
        anchor.href = part.href;
        anchor.setAttribute(LINK_GROUP_ATTRIBUTE, String(part.partIndex));
        if (part.id !== undefined && !placed.has(part.id)) {
          placed.add(part.id);
          anchor.id = part.id;
        }
        const spansMultipleLines = part.start < line.start || part.end > line.end;
        if (!placedLinks.has(part.partIndex)) {
          placedLinks.add(part.partIndex);
          if (spansMultipleLines) anchor.setAttribute("aria-label", part.text.replace(SOFT_HYPHENS, ""));
        } else {
          anchor.tabIndex = -1;
        }
        anchor.textContent = text;
        wrapper.append(anchor);
        lastAnchor = anchor;
      } else if (part.id !== undefined && !placed.has(part.id)) {
        placed.add(part.id);
        const span = document.createElement("span");
        span.id = part.id;
        span.textContent = text;
        wrapper.append(span);
        lastAnchor = null;
      } else {
        wrapper.append(document.createTextNode(text));
        lastAnchor = null;
      }
    }
    if (line.hyphenated) {
      const hyphen = document.createElement("span");
      hyphen.setAttribute(HYPHEN_ATTRIBUTE, "");
      hyphen.setAttribute("aria-hidden", "true");
      hyphen.textContent = "-";
      if (lastAnchor) lastAnchor.append(hyphen);
      else wrapper.append(hyphen);
    }
    fragment.append(wrapper);
    if (index < layout.lines.length - 1 && source.text[line.end] === " ") fragment.append(document.createTextNode(" "));
  });
  return fragment;
}

function* textNodes(root: Node): Generator<Node> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.trim()) yield node;
  }
}

/* A flex item's box can fit while its nowrap text protrudes past its edge.
   Check the actual text runs against the region's content edges as well.
   Vertical rails use top/bottom, including their rotated quotation marks. */
export function overflowsRegion(region: Region): boolean {
  if (region.element.dataset.fitMode === "ribbon") {
    if (!region.textPath || !region.ribbonPath) return false;
    const usable = ribbonUsableLength(region);
    const painted = region.textPath.getComputedTextLength();
    if (painted > usable + 1.5) return true;
    const svg = region.element.querySelector<SVGSVGElement>("[data-fit-ribbon]");
    if (!svg) return false;
    const hostRect = region.element.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    return svgRect.width > hostRect.width + 0.5 || svgRect.height > hostRect.height + 0.5;
  }
  const space = availableSpace(region.element);
  const rect = region.element.getBoundingClientRect();
  const textRect = region.target.getBoundingClientRect();
  const inlineSize = space.vertical ? textRect.height : textRect.width;
  const blockSize = space.vertical ? textRect.width : textRect.height;
  if (inlineSize > space.inline + 0.1 || blockSize > space.block + 0.1) return true;
  const number = (property: EdgeProperty) => parseFloat(space.style[property]) || 0;
  const paddingStart = space.vertical ? number("paddingTop") + number("borderTopWidth") : number("paddingLeft") + number("borderLeftWidth");
  const paddingEnd = space.vertical ? number("paddingBottom") + number("borderBottomWidth") : number("paddingRight") + number("borderRightWidth");
  const edges = inlineBounds(rect, space.vertical);
  // Both rotated rails have symmetrical insets. Horizontal regions are unrotated.
  edges.start += paddingStart;
  edges.end -= paddingEnd;
  const range = document.createRange();
  for (const node of textNodes(region.target)) {
    range.selectNodeContents(node);
    for (const run of range.getClientRects()) {
      if (run.width && run.height && !containsInline(edges, inlineBounds(run, space.vertical))) return true;
    }
  }
  return false;
}

/* Single-line tracked rendering: wraps only the final grapheme in [data-fit-tail]
   so CSS letter-spacing applies strictly between characters with zero trailing gap. */
export function renderTrackedLine(source: RegionSource, language: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const lastNonEmpty = source.parts.findLastIndex(part => part.text.replace(SOFT_HYPHENS, "").length > 0);
  if (lastNonEmpty < 0) return source.fragment.cloneNode(true) as DocumentFragment;
  source.parts.forEach((part, index) => {
    const clean = part.text.replace(SOFT_HYPHENS, "");
    if (!clean) return;
    let host: Node = fragment;
    if (part.href !== undefined) {
      const anchor = document.createElement("a");
      anchor.className = "fit-link";
      anchor.href = part.href;
      if (part.id !== undefined) anchor.id = part.id;
      host = anchor;
    } else if (part.id !== undefined) {
      host = Object.assign(document.createElement("span"), { id: part.id });
    }
    if (index === lastNonEmpty) {
      const graphemes = [...graphemeSegmenter(language).segment(clean)].map(item => item.segment);
      if (graphemes.length > 1) host.appendChild(document.createTextNode(graphemes.slice(0, -1).join("")));
      const tail = document.createElement("span");
      tail.setAttribute(TAIL_ATTRIBUTE, "");
      tail.textContent = graphemes.at(-1)!;
      host.appendChild(tail);
    } else {
      host.appendChild(document.createTextNode(clean));
    }
    if (host !== fragment) fragment.appendChild(host);
  });
  return fragment;
}

/** Identifies a rendering: the source, and for optimal breaks the exact lines. */
function renderingKey(sourceId: string, layout?: TextLayout, trackToFill = false): string {
  if (layout) return JSON.stringify([sourceId, layout.lines.map(line => [line.start, line.end, line.justified, line.wordSpacing, line.hyphenated])]);
  return trackToFill ? `${sourceId}:track` : sourceId;
}

function sourceOf(region: Region, id: string): RegionSource {
  const source = region.sources.find(candidate => candidate.id === id);
  if (!source) throw new Error(`${region.name}: ${id} is not in its pool.`);
  return source;
}

function render(region: Region, source: RegionSource, layout?: TextLayout, trackToFill = false): void {
  const key = renderingKey(source.id, layout, trackToFill);
  if (region.renderedKey === key) return;
  if (region.textPath) {
    region.textPath.textContent = source.text.replace(SOFT_HYPHENS, "");
  } else {
    const language = region.element.closest<HTMLElement>("[lang]")?.lang || document.documentElement.lang || "en";
    preservingSelection(region.target, () => {
      region.target.replaceChildren(
        layout ? renderLines(source, layout)
          : trackToFill ? renderTrackedLine(source, language)
            : source.fragment.cloneNode(true),
      );
    });
  }
  region.rendered = source.id;
  region.renderedKey = key;
}

export interface ApplyFitOptions {
  /** When true, the grid track already defines this region's exact block size (e.g. `linesTrack`),
   *  so inline `block-size` is left unset to avoid subpixel hairline seams against adjacent tracks. */
  trackSized?: boolean;
}

export function applyFit(region: Region, fit: Fit, { trackSized = false }: ApplyFitOptions = {}): void {
  const { element, target } = region;
  const targetStyle = (target as HTMLElement | SVGElement).style;
  if (element.dataset.fitMode === "ribbon") {
    render(region, sourceOf(region, fit.sourceId));
    element.style.removeProperty("block-size");
    targetStyle.fontSize = `${fit.size}px`;
    targetStyle.letterSpacing = `${fit.tracking}px`;
    element.dataset.fitSource = fit.sourceId;
    element.dataset.fitFill = `${Math.round(fit.fill * 100)}%`;
    element.dataset.fitStatus = fit.status;
    return;
  }
  render(region, sourceOf(region, fit.sourceId), fit.layout, Boolean(fit.trackToFill));
  // An auto-track line-bounded region, stack member, or column member takes the block size of its own lines.
  if (fit.ownBlock !== null && !trackSized) element.style.blockSize = `${outerBlockSize(getComputedStyle(element), fit.ownBlock)}px`;
  else element.style.removeProperty("block-size");
  // Leading and tracking stay relative to the globally scaled CSS size.
  targetStyle.setProperty("--fit-line-height", `${fit.leading}`);
  targetStyle.setProperty("--fit-letter-spacing", `${fit.tracking / fit.size}em`);
  element.dataset.fitSource = fit.sourceId;
  element.dataset.fitFill = `${Math.round(fit.fill * 100)}%`;
  element.dataset.fitStatus = fit.status;
}

/* Show a passage as the browser sets it, at the role's baseline type: in a
   hidden region, and in one without a fit. fitting.css gives a no-fit region
   natural spacing. Keeping geometry leaves a line-bounded region at the size
   its last fit gave it, so a coverage gap never moves the rest of the grid. */
export function showPassage(region: Region, sourceId: string, status: "inactive" | "no-fit", { preserveGeometry = false } = {}): void {
  render(region, sourceOf(region, sourceId));
  const targetStyle = (region.target as HTMLElement | SVGElement).style;
  if (region.element.dataset.fitMode === "ribbon") {
    targetStyle.removeProperty("font-size");
    targetStyle.removeProperty("letter-spacing");
  } else {
    for (const property of fitProperties) targetStyle.removeProperty(property);
  }
  if (!preserveGeometry) region.element.style.removeProperty("block-size");
  region.element.dataset.fitSource = region.rendered;
  region.element.dataset.fitStatus = status;
  delete region.element.dataset.fitFill;
}

/** Reset a hidden region to its default passage, or keep a selected one. */
export function restoreRegion(region: Region, { keepPassage = false } = {}): void {
  showPassage(region, keepPassage ? region.rendered : region.defaultId, "inactive");
}
