import { chooseFit, FIT_TOLERANCE, fitProfiles, justificationRules, leadingForBox, sampleRange, TARGET_FILL } from "./fit-rules.ts";
import type { FitMetrics, FitMode, Scored } from "./fit-rules.ts";
import { containsInline, contentSize, inlineBounds, outerBlockSize, readLineBounds } from "./fit-geometry.ts";
import type { ContentSize, LineBounds } from "./fit-geometry.ts";
import { layoutText, measureSingleLine, measureText, supportsPretext } from "./text-measure.ts";
import type { TextLayout, TextLine, TextMetrics } from "./text-measure.ts";
import { preservingSelection } from "./text-selection.ts";
import { sourceParts } from "./collection.ts";
import type { Part, RegionPool, Source } from "./collection.ts";

export type Measurement = "pretext" | "dom";

export interface RegionSource {
  id: string;
  /** Brief variants compete only when no regular source can fit. */
  compact: boolean;
  fragment: DocumentFragment;
  /** The fragment as text runs and in-page destinations, for measuring and re-rendering. */
  parts: Part[];
  text: string;
}

/* A region's pool is every compiled source carrying one of its tags; the
   server rendered the pool's default. `rendered` is what the DOM shows now,
   `renderedKey` which rendering of it (plain or one span per line), and
   `previousSource` is the last fitted choice, so a visit does not churn
   between texts as its geometry changes. */
export interface Region {
  element: HTMLElement;
  target: HTMLElement;
  sources: RegionSource[];
  defaultId: string;
  rendered: string;
  renderedKey: string;
  previousSource: string | null;
}

export interface Prediction {
  lines: number;
  actualLines: number;
  maxWidthError: number;
  lastWidthError: number;
}

/** A measured candidate: the scoring metrics plus the type values that produced them. */
export interface Candidate extends FitMetrics {
  source: RegionSource;
  size: number;
  tracking: number;
  leadingPx: number;
  /** Present when the optimal breaker chose the lines; absent for greedy wrapping. */
  layout?: TextLayout;
}

export interface Fit extends Scored<Candidate> {
  measurement: Measurement;
  measurementFallback?: string;
  prediction?: Prediction;
  fill: number;
  status: "filled" | "underfilled";
  /** Set when the recipe bounds the line count; the region's block size then follows the fit. */
  lineBounds: LineBounds | null;
}

export interface FitOptions {
  preserveSource?: boolean;
  measurement?: Measurement;
  /** Sources shown by other regions; a text appears in at most one region. */
  exclude?: ReadonlySet<string>;
  /** Position in [0, count) among the good fits; omitted means the best. */
  pick?: (count: number) => number;
  /** A source to keep when it is a good fit, instead of the region's previous one. */
  prefer?: string;
}

interface Line {
  cross: number;
  start: number;
  end: number;
}

const typeProperties = [
  "fontFamily", "fontWeight", "fontStyle", "fontStretch", "fontKerning",
  "fontFeatureSettings", "fontVariationSettings", "fontOpticalSizing", "fontVariant", "textTransform", "textAlign",
  "hyphens", "wordSpacing", "wordBreak", "lineBreak", "writingMode", "textOrientation", "direction",
] as const;
const inlineProperties = [...typeProperties, "fontSize", "letterSpacing", "verticalAlign", "whiteSpace"] as const;
const fitProperties = ["--fit-font-size", "--fit-line-height", "--fit-letter-spacing"];
type EdgeProperty = "paddingTop" | "paddingBottom" | "paddingLeft" | "paddingRight"
  | "borderTopWidth" | "borderBottomWidth" | "borderLeftWidth" | "borderRightWidth";

export const LINE_ATTRIBUTE = "data-fit-line";
export const HYPHEN_ATTRIBUTE = "data-fit-hyphen";
const SOFT_HYPHENS = /­/g;
/** How far a predicted line width may differ from the browser's before the region is remeasured. */
const PREDICTION_TOLERANCE = 0.5;

function fragmentFor(parts: readonly Part[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const part of parts) {
    if (part.id) {
      const span = document.createElement("span");
      span.id = part.id;
      span.textContent = part.text;
      fragment.append(span);
    } else fragment.append(document.createTextNode(part.text));
  }
  return fragment;
}

/** The rendered content as parts: destination spans keep their IDs, everything else is text. */
function partsOf(nodes: Iterable<Node>): Part[] {
  const parts: Part[] = [];
  for (const node of nodes) {
    const text = node.textContent ?? "";
    if (node instanceof HTMLElement && node.id) parts.push({ id: node.id, text });
    else if (text) parts.push({ text });
  }
  return parts;
}

function regionSource(id: string, parts: Part[], compact = false): RegionSource {
  return { id, compact, fragment: fragmentFor(parts), parts, text: parts.map(part => part.text).join("") };
}

const destinationsOf = (fragment: ParentNode): string =>
  [...fragment.querySelectorAll("[id]")].map(node => node.id).sort().join("|");

export function createRegion(element: HTMLElement, { sources = [], defaultId }: Partial<RegionPool> = {}): Region {
  const name = element.dataset.fit ?? "(unnamed)";
  const target = element.querySelector<HTMLElement>("[data-fit-text]");
  if (!target) throw new Error(`Missing text node for ${name}`);
  // Without the compiled collection, the rendered passage is the only candidate.
  const candidates: RegionSource[] = sources.length
    ? sources.map((source: Source) => regionSource(source.id, sourceParts(source), source.tags.includes("compact")))
    : [regionSource(defaultId ?? `rendered:${name}`, partsOf(target.childNodes))];
  if (new Set(candidates.map(source => source.id)).size !== candidates.length) throw new Error(`${name}: source IDs must be unique.`);
  const fallback = candidates.find(source => source.id === defaultId) ?? (sources.length ? null : candidates[0]);
  if (!fallback) throw new Error(`${name}: the default source ${defaultId} is not in its pool.`);
  const required = destinationsOf(fallback.fragment);
  for (const source of candidates) {
    if (destinationsOf(source.fragment) !== required) throw new Error(`${name}/${source.id} must carry the in-page destinations ${required || "(none)"}.`);
  }
  return { element, target, sources: candidates, defaultId: fallback.id, rendered: fallback.id, renderedKey: fallback.id, previousSource: null };
}

export function createProbe(): HTMLDivElement {
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.inert = true;
  probe.style.cssText = "position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;contain:layout style paint;margin:0;padding:0;border:0;overflow-wrap:break-word;text-wrap:wrap;text-align-last:auto;";
  document.body.append(probe);
  return probe;
}

/* One inline-block span per chosen line. The browser justifies each span to
   the measure; a line whose spaces shrink carries the negative word-spacing
   that brings it to the measure. A space between spans keeps copied text
   intact; a line broken inside a word gets an unselectable hyphen instead.
   Soft hyphens never reach the DOM. A destination that runs over several
   lines keeps its ID on its first fragment, which is where navigation lands.
   `natural` renders every line at its natural spacing, for measurement. */
export function renderLines(source: RegionSource, layout: TextLayout, { withIds = true, natural = false } = {}): DocumentFragment {
  const fragment = document.createDocumentFragment();
  let offset = 0;
  const parts = source.parts.map(part => {
    const range = { ...part, start: offset, end: offset + part.text.length };
    offset += part.text.length;
    return range;
  });
  const placed = new Set<string>();
  layout.lines.forEach((line, index) => {
    const wrapper = document.createElement("span");
    wrapper.setAttribute(LINE_ATTRIBUTE, natural || !line.justified ? "natural" : "justify");
    if (!natural && line.justified && line.wordSpacing < 0) wrapper.style.wordSpacing = `${line.wordSpacing}px`;
    for (const part of parts) {
      const start = Math.max(line.start, part.start);
      const end = Math.min(line.end, part.end);
      if (start >= end) continue;
      const text = part.text.slice(start - part.start, end - part.start).replace(SOFT_HYPHENS, "");
      if (!text) continue;
      if (part.id !== undefined && !placed.has(part.id)) {
        placed.add(part.id);
        const span = document.createElement("span");
        if (withIds) span.id = part.id;
        span.textContent = text;
        wrapper.append(span);
      } else wrapper.append(document.createTextNode(text));
    }
    if (line.hyphenated) {
      const hyphen = document.createElement("span");
      hyphen.setAttribute(HYPHEN_ATTRIBUTE, "");
      hyphen.setAttribute("aria-hidden", "true");
      hyphen.textContent = "-";
      wrapper.append(hyphen);
    }
    fragment.append(wrapper);
    if (index < layout.lines.length - 1 && source.text[line.end] === " ") fragment.append(document.createTextNode(" "));
  });
  return fragment;
}

function setProbeContent(probe: HTMLElement, source: RegionSource, layout?: TextLayout): void {
  // Layouts are measured at natural spacing: the lines the breaker predicted, before the browser justifies them.
  const content = layout ? renderLines(source, layout, { withIds: false, natural: true }) : (source.fragment.cloneNode(true) as DocumentFragment);
  // Measurement copies never introduce duplicate IDs or usable links.
  for (const node of content.querySelectorAll("[id]")) node.removeAttribute("id");
  probe.replaceChildren(content);
}

export function availableSpace(element: HTMLElement): ContentSize & { style: CSSStyleDeclaration } {
  const style = getComputedStyle(element);
  return { ...contentSize(style), style };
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

/* Real line boxes from the browser, including rich text and vertical writing.
   Measuring individual text nodes avoids counting both a span and its text.
   This remains the verification path for predicted wrapping and the complete
   measurement path for unsupported typography. */
function measureLines(probe: HTMLElement, vertical: boolean): Line[] {
  const lines: Line[] = [];
  const range = document.createRange();
  for (const node of textNodes(probe)) {
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      const cross = vertical ? rect.left : rect.top;
      const start = vertical ? rect.top : rect.left;
      const end = vertical ? rect.bottom : rect.right;
      let line = lines.find(item => Math.abs(item.cross - cross) < 1);
      if (!line) lines.push(line = { cross, start, end });
      line.start = Math.min(line.start, start);
      line.end = Math.max(line.end, end);
    }
  }
  const reverse = vertical && !probe.style.writingMode.endsWith("-lr");
  lines.sort((a, b) => reverse ? b.cross - a.cross : a.cross - b.cross);
  return lines;
}

/** The painted text width inside each rendered line span, in document order. */
function measureLineSpans(probe: HTMLElement, vertical: boolean): number[] {
  const range = document.createRange();
  return [...probe.querySelectorAll(`[${LINE_ATTRIBUTE}]`)].map(span => {
    let start = Infinity;
    let end = -Infinity;
    for (const node of textNodes(span)) {
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (!rect.width || !rect.height) continue;
        const edges = inlineBounds(rect, vertical);
        start = Math.min(start, edges.start);
        end = Math.max(end, edges.end);
      }
    }
    return start <= end ? end - start : 0;
  });
}

/* The browser fills stretched lines itself. Shrunk lines are set from their
   measured natural width rather than the prediction, so a prediction error
   inside the tolerance can never push them past the measure. */
function calibrateLayout(layout: TextLayout, naturals: readonly number[], measure: number): TextLayout {
  const lines: TextLine[] = layout.lines.map((line, index) => {
    const natural = naturals[index] ?? line.natural;
    if (!line.justified || !line.spaces) return { ...line, natural, width: natural };
    if (natural <= measure) return { ...line, natural, width: measure };
    // Rounded away from zero to the browser's 1/64px unit: the line may end a hair short, never long.
    const wordSpacing = Math.floor((measure - natural) / line.spaces * 64) / 64;
    return { ...line, natural, wordSpacing, width: natural + line.spaces * wordSpacing };
  });
  return {
    ...layout,
    lines,
    metrics: { lines: lines.length, inline: Math.max(0, ...lines.map(line => line.width)), lastLineWidth: lines.at(-1)?.natural ?? 0 },
  };
}

function domMetrics(probe: HTMLElement, vertical: boolean): TextMetrics {
  const lines = measureLines(probe, vertical);
  const last = lines.at(-1);
  return {
    lines: lines.length,
    inline: Math.max(0, ...lines.map(line => line.end - line.start)),
    lastLineWidth: last ? last.end - last.start : 0,
  };
}

function isUniformParagraph(region: Region): boolean {
  // Preserve inline destinations in the actual DOM. Flatten only plain spans
  // for measurement, and refuse custom inline markup or typography. The
  // fitter's own line spans and hyphens are expected.
  if (region.sources.some(source => [...source.fragment.querySelectorAll("*")].some(node =>
    node.tagName !== "SPAN" || [...node.attributes].some(attribute => attribute.name !== "id"),
  ))) return false;
  return [...region.target.querySelectorAll("*")].every(node => {
    if (node.hasAttribute(LINE_ATTRIBUTE) || node.hasAttribute(HYPHEN_ATTRIBUTE)) return true;
    const reference = getComputedStyle(node.parentElement ?? region.target);
    const inline = getComputedStyle(node);
    return inline.display === "inline" && inlineProperties.every(property => inline[property] === reference[property]);
  });
}

export function fitRegion(region: Region, probe: HTMLElement, { preserveSource = false, measurement = "pretext", exclude = new Set<string>(), pick, prefer }: FitOptions = {}): Fit | null {
  const { element } = region;
  const space = availableSpace(element);
  const mode: FitMode = element.dataset.fitMode === "line" ? "line" : "block";
  const profile = fitProfiles[element.dataset.fitProfile ?? "body"];
  if (!profile) throw new Error(`Unknown fitting profile on ${element.dataset.fit}`);
  // A line-bounded region is at least min and at most max lines high: its
  // block size follows the fit, and text with fewer lines than min underfills it.
  const lineBounds = mode === "block" ? readLineBounds(space.style) : null;
  if (space.inline <= 0 || (!lineBounds && space.block <= 0)) return null;
  const baseSize = parseFloat(space.style.fontSize);
  const baseTracking = parseFloat(space.style.letterSpacing) || 0;
  const baseLeading = parseFloat(space.style.lineHeight) / baseSize || 1.2;
  for (const property of typeProperties) probe.style[property] = space.style[property];
  probe.style.inlineSize = mode === "line" ? "max-content" : `${space.inline}px`;
  probe.style.blockSize = "auto";
  probe.style.whiteSpace = mode === "line" ? "nowrap" : "normal";
  // Compare natural advances. CSS justification expands the painted line to
  // the box width but doesn't belong in candidate width measurements.
  if (mode === "block") probe.style.textAlign = "start";

  const fits: Candidate[] = [];
  const sources = preserveSource
    ? region.sources.filter(source => source.id === region.rendered)
    : region.sources.filter(source => !exclude.has(source.id));
  const usePretext = measurement !== "dom" && element.dataset.fitMeasure === "pretext"
    && supportsPretext(space.style) && isUniformParagraph(region);
  // Justified paragraphs get optimal breaks; the browser then paints exactly those lines.
  const optimizeBreaks = usePretext && mode === "block" && space.style.textAlign === "justify";
  const language = element.closest<HTMLElement>("[lang]")?.lang || document.documentElement.lang || "en";

  const candidateFit = (source: RegionSource, scale: number, size: number, tracking: number, trackingDelta: number, metrics: TextMetrics, layout?: TextLayout): Candidate => {
    const leading = mode === "line" || lineBounds ? size * baseLeading : leadingForBox({ available: space.block, lines: metrics.lines, size, baseLeading, profile });
    // Never round a full block up beyond its last available layout pixel.
    const leadingPx = Math.floor(leading * 64) / 64;
    const block = metrics.lines * leadingPx;
    const regionLines = lineBounds ? Math.max(metrics.lines, lineBounds.min) : 0;
    return {
      sourceId: source.id, source, mode, scale, size, tracking, trackingDelta,
      baseLeading, leading: leadingPx / size, leadingPx,
      inline: metrics.inline, block,
      availableInline: space.inline, availableBlock: lineBounds ? regionLines * leadingPx : space.block,
      lines: metrics.lines,
      lastLineFill: Math.min(1, metrics.lastLineWidth / space.inline),
      ...(layout ? { layout, spacing: layout.spacing } : {}),
    };
  };

  // A fallback keeps the predicted choice when the browser agrees it fits, so
  // a prediction mismatch does not reroll the source on every refit.
  const fallback = (reason: string, keep?: string): Fit | null => {
    const fit = fitRegion(region, probe, { preserveSource, measurement: "dom", exclude, pick, prefer: keep ?? prefer });
    if (fit) fit.measurementFallback = reason;
    return fit;
  };

  for (const source of sources) {
    if (!usePretext) setProbeContent(probe, source);
    for (const scale of sampleRange(profile.scale, 1)) {
      const size = baseSize * scale;
      if (size < profile.minSize) continue;
      // The block holds this many lines at the profile's tightest leading, or the recipe says.
      const maxLines = lineBounds ? lineBounds.max : Math.max(1, Math.floor((space.block + FIT_TOLERANCE) / (size * (baseLeading + profile.leading[0]))));
      const withinBounds = (lines: number): boolean => !lineBounds || lines <= lineBounds.max;
      for (const trackingDelta of [0, ...profile.tracking]) {
        const tracking = baseTracking + trackingDelta * size;
        let metrics: TextMetrics;
        if (usePretext) {
          const request = { text: source.text, style: space.style, size, tracking, width: space.inline, language };
          try {
            // Every feasible line count is a candidate: the scoring weighs block fill against even spacing.
            const layouts = optimizeBreaks ? layoutText({ ...request, rules: justificationRules, maxLines }) : [];
            for (const layout of layouts) {
              if (withinBounds(layout.metrics.lines)) fits.push(candidateFit(source, scale, size, tracking, trackingDelta, layout.metrics, layout));
            }
            if (layouts.length) continue;
            metrics = mode === "line" ? measureSingleLine(request) : measureText(request);
          } catch (error) {
            return fallback(`Pretext could not measure this text: ${(error as Error).message}`);
          }
        } else {
          probe.style.fontSize = `${size}px`;
          probe.style.letterSpacing = `${tracking}px`;
          probe.style.lineHeight = `${size * baseLeading}px`;
          metrics = domMetrics(probe, space.vertical);
        }
        if (metrics.lines && withinBounds(metrics.lines)) fits.push(candidateFit(source, scale, size, tracking, trackingDelta, metrics));
      }
    }
  }

  const chosen = chooseFit(fits.filter(fit => !fit.source.compact), prefer ?? region.previousSource, pick)
    ?? chooseFit(fits, prefer ?? region.previousSource, pick);
  if (!chosen) return usePretext ? fallback("No predicted candidate fits; checking browser measurements.") : null;
  setProbeContent(probe, chosen.source, chosen.layout);
  probe.style.fontSize = `${chosen.size}px`;
  probe.style.letterSpacing = `${chosen.tracking}px`;
  probe.style.lineHeight = `${chosen.leadingPx}px`;
  let best: Scored<Candidate> = chosen;
  let prediction: Prediction | undefined;
  if (usePretext && chosen.layout) {
    // Every chosen line must sit on its own line at its predicted natural width.
    const naturals = measureLineSpans(probe, space.vertical);
    const actualLines = measureLines(probe, space.vertical).length;
    const errors = chosen.layout.lines.map((line, index) => (naturals[index] ?? 0) - line.natural);
    const worst = errors.reduce((max, error) => Math.abs(error) > Math.abs(max) ? error : max, 0);
    prediction = { lines: chosen.lines, actualLines, maxWidthError: worst, lastWidthError: errors.at(-1) ?? 0 };
    if (actualLines !== chosen.lines || naturals.length !== chosen.lines || Math.abs(worst) > PREDICTION_TOLERANCE) {
      const fit = fallback("Prediction differs from browser line geometry.", chosen.sourceId);
      if (fit) fit.prediction = prediction;
      return fit;
    }
    const calibrated = calibrateLayout(chosen.layout, naturals, space.inline);
    const verified = chooseFit([candidateFit(chosen.source, chosen.scale, chosen.size, chosen.tracking, chosen.trackingDelta, calibrated.metrics, calibrated)], region.previousSource);
    if (!verified) return fallback("Predicted candidate exceeds the browser box.", chosen.sourceId);
    best = verified;
  } else if (usePretext) {
    const actual = domMetrics(probe, space.vertical);
    prediction = {
      lines: chosen.lines, actualLines: actual.lines,
      maxWidthError: actual.inline - chosen.inline,
      lastWidthError: actual.lastLineWidth - chosen.lastLineFill * space.inline,
    };
    if (actual.lines !== chosen.lines || Math.abs(prediction.maxWidthError) > PREDICTION_TOLERANCE || Math.abs(prediction.lastWidthError) > PREDICTION_TOLERANCE) {
      const fit = fallback("Prediction differs from browser line geometry.", chosen.sourceId);
      if (fit) fit.prediction = prediction;
      return fit;
    }
    const verified = chooseFit([candidateFit(chosen.source, chosen.scale, chosen.size, chosen.tracking, chosen.trackingDelta, actual)], region.previousSource);
    if (!verified) return fallback("Predicted candidate exceeds the browser box.", chosen.sourceId);
    best = verified;
  }
  // A bounded region's box is the one its lines define, not the current layout's.
  const fill = Math.min(1, mode === "line" ? best.inline / space.inline : best.block / best.availableBlock);
  return {
    ...best,
    measurement: usePretext ? "pretext" : "dom",
    ...(measurement === "pretext" && !usePretext ? { measurementFallback: "Typography is outside the Pretext measurement contract." } : {}),
    prediction,
    fill,
    status: fill >= TARGET_FILL ? "filled" : "underfilled",
    lineBounds,
  };
}

/** Identifies a rendering: the source, and for optimal breaks the exact lines. */
function renderingKey(sourceId: string, layout?: TextLayout): string {
  return layout ? JSON.stringify([sourceId, layout.lines.map(line => [line.start, line.end, line.justified, line.wordSpacing, line.hyphenated])]) : sourceId;
}

function render(region: Region, source: RegionSource, layout?: TextLayout): void {
  const key = renderingKey(source.id, layout);
  if (region.renderedKey === key) return;
  preservingSelection(region.target, () => {
    region.target.replaceChildren(layout ? renderLines(source, layout) : source.fragment.cloneNode(true));
  });
  region.rendered = source.id;
  region.renderedKey = key;
}

export function applyFit(region: Region, fit: Fit): void {
  const { element, target } = region;
  render(region, fit.source, fit.layout);
  // A line-bounded region takes the block size of its lines, at least the bound's minimum; its auto track follows.
  if (fit.lineBounds) element.style.blockSize = `${outerBlockSize(getComputedStyle(element), fit.availableBlock)}px`;
  else element.style.removeProperty("block-size");
  // Keep adjustments relative to the CSS role. A previously fitted desktop
  // pixel size must not survive when the container becomes a phone width.
  target.style.setProperty("--fit-font-size", `${fit.scale}em`);
  target.style.setProperty("--fit-line-height", `${fit.leading}`);
  target.style.setProperty("--fit-letter-spacing", `${fit.tracking / fit.size}em`);
  element.dataset.fitSource = fit.sourceId;
  element.dataset.fitFill = `${Math.round(fit.fill * 100)}%`;
  element.dataset.fitStatus = fit.status;
  region.previousSource = fit.sourceId;
}

/** Reset an inactive region to its default passage and baseline type. */
export function restoreRegion(region: Region, { preserveSource = false, preserveGeometry = false }: { preserveSource?: boolean; preserveGeometry?: boolean } = {}): void {
  const fallback = region.sources.find(source => source.id === region.defaultId);
  const current = region.sources.find(source => source.id === region.rendered);
  const source = preserveSource ? current : fallback ?? current;
  if (source) render(region, source);
  for (const property of fitProperties) region.target.style.removeProperty(property);
  if (!preserveGeometry) region.element.style.removeProperty("block-size");
  region.element.dataset.fitSource = region.rendered;
  region.element.dataset.fitStatus = "inactive";
  delete region.element.dataset.fitFill;
}
