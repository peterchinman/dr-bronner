/* Live real-Oswald visual slot preview for the Content Authoring Studio.
   Renders horizontal blocks/lines with exact Pretext line breaks & justification,
   curved SVG ribbons along the live RibbonGeometry path, rotated vertical rails
   and side notes, and flexible-width column heading meters. */
import type { Orientation, RegionMode, RibbonGeometry } from "../layout-spec.ts";
import { renderedWordSpacing } from "../render.ts";
import type { TextLayout } from "../text-measure.ts";

const SOFT_HYPHENS = /\u00ad/g;
const MARKUP_DEST = /\[([^[\]]*)\]\{#([\w-]+)\}/g;

export interface ParsedPreviewPart {
  readonly text: string;
  readonly id?: string;
}

/** Parse authoring `[text]{#id}` markup into plain text and destination runs for live preview & measurement. */
export function parseDraftMarkup(raw: string): { readonly plain: string; readonly parts: ParsedPreviewPart[]; readonly destinations: string[] } {
  const normalized = raw.replace(/\r\n?/g, "\n").replace(/[ \t]*\n+[ \t]*/g, " ").replace(/[ \t]{2,}/g, " ").trim();
  const parts: ParsedPreviewPart[] = [];
  const destinations: string[] = [];
  let lastIndex = 0;
  for (const match of normalized.matchAll(MARKUP_DEST)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      parts.push({ text: normalized.slice(lastIndex, start) });
    }
    const text = match[1] ?? "";
    const id = match[2] ?? "";
    if (id) destinations.push(id);
    parts.push({ text, id });
    lastIndex = start + match[0].length;
  }
  if (lastIndex < normalized.length) {
    parts.push({ text: normalized.slice(lastIndex) });
  }
  if (!parts.length && normalized) parts.push({ text: normalized });
  const plain = parts.map(p => p.text).join("");
  return { plain, parts, destinations };
}

export interface PreviewSlot {
  readonly region: string;
  readonly regionLabel: string;
  readonly recipe: string;
  readonly viewport: readonly [number, number];
  readonly mode: RegionMode;
  readonly orientation: Orientation;
  readonly flexibleWidth: boolean;
  readonly trackToFill: boolean;
  readonly inline: number;
  readonly block: number;
  readonly size: number;
  readonly baseTracking: number;
  readonly baseLeading: number;
  readonly style: {
    readonly fontStyle: string;
    readonly fontWeight: string;
    readonly fontFamily: string;
    readonly textTransform: string;
  };
  readonly optimizeBreaks: boolean;
  readonly surface: "paper" | "cobalt";
  readonly ribbon?: RibbonGeometry;
  readonly ribbonViewBoxWidth?: number;
  readonly ribbonInset?: number;
}

export interface PreviewPairedTitle {
  readonly text: string;
  readonly size: number;
  readonly inline: number;
  readonly tracking: number;
  readonly style: PreviewSlot["style"];
  readonly measuredInline: number;
  readonly overflows: boolean;
}

export interface PreviewFitData {
  readonly rawText: string;
  readonly hyphenatedText: string;
  readonly status: "fills-gap" | "fits" | "underfilled" | "too-long" | "spacing-issue" | "needs-title" | "empty";
  readonly fill: number;
  readonly lines: number;
  readonly targetLines: number | null;
  readonly tracking?: number;
  readonly leading?: number;
  readonly measuredInline?: number;
  readonly layout?: TextLayout;
  readonly pairedTitle?: PreviewPairedTitle;
}

export interface RenderPreviewOptions {
  readonly container: HTMLElement;
  readonly slot: PreviewSlot | null;
  readonly fit: PreviewFitData | null;
  readonly rotateVerticalToHorizontal?: boolean;
}

function appendDestinationSpanOrText(host: Node, text: string, destId?: string): void {
  if (!text) return;
  if (destId) {
    const span = document.createElement("span");
    span.className = "pv-dest";
    span.title = `#${destId}`;
    span.textContent = text;
    host.appendChild(span);
  } else {
    host.appendChild(document.createTextNode(text));
  }
}

function renderPlainParts(parts: readonly ParsedPreviewPart[]): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (const part of parts) {
    appendDestinationSpanOrText(frag, part.text.replace(SOFT_HYPHENS, ""), part.id);
  }
  return frag;
}

/** Render Pretext-chosen lines faithfully with per-line justification and hyphens. */
function renderFittedLines(sourceText: string, layout: TextLayout): DocumentFragment {
  const frag = document.createDocumentFragment();
  layout.lines.forEach((line, index) => {
    const span = document.createElement("span");
    span.className = line.justified ? "pv-line" : "pv-line pv-line--natural";
    const wordSpacing = renderedWordSpacing(line);
    if (wordSpacing < 0) span.style.wordSpacing = `${wordSpacing}px`;
    const slice = sourceText.slice(line.start, line.end).replace(SOFT_HYPHENS, "");
    span.appendChild(document.createTextNode(slice));
    if (line.hyphenated) {
      const hyph = document.createElement("span");
      hyph.className = "pv-hyphen";
      hyph.textContent = "-";
      span.appendChild(hyph);
    }
    frag.appendChild(span);
    if (index < layout.lines.length - 1 && sourceText[line.end] === " ") {
      frag.appendChild(document.createTextNode(" "));
    }
  });
  return frag;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function renderRibbonPreview(slot: PreviewSlot, fit: PreviewFitData): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "pv-viewport pv-viewport--cobalt";

  const ribbon = slot.ribbon;
  const { plain } = parseDraftMarkup(fit.rawText);
  const displayText = plain.replace(SOFT_HYPHENS, "") || "TYPE RIBBON HEADLINE…";

  if (!ribbon) {
    const fallback = document.createElement("div");
    fallback.style.color = "#fff";
    fallback.textContent = displayText;
    wrap.appendChild(fallback);
    return wrap;
  }

  const compact = Boolean(
    ribbon.compactWidth &&
    ribbon.compactTextPathD &&
    slot.ribbonViewBoxWidth &&
    Math.abs(slot.ribbonViewBoxWidth - ribbon.compactWidth) < 2,
  );
  const vbWidth = compact ? ribbon.compactWidth! : ribbon.width;
  const vbHeight = ribbon.height;
  const pathD = compact ? ribbon.compactTextPathD! : ribbon.textPathD;
  const pathId = `studio-pv-ribbon-${Math.random().toString(36).slice(2, 8)}`;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "pv-ribbon-svg");
  svg.setAttribute("viewBox", `0 0 ${vbWidth} ${vbHeight}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

  const defs = document.createElementNS(SVG_NS, "defs");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("id", pathId);
  path.setAttribute("d", pathD);
  defs.appendChild(path);
  svg.appendChild(defs);

  const art = document.createElementNS(SVG_NS, "g");
  if (compact) art.setAttribute("transform", `scale(${(vbWidth / ribbon.width).toFixed(6)} 1)`);
  for (const shape of ribbon.shapes) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", shape.d);
    p.setAttribute("fill", shape.fill.replace("var(--color-paper, #ffffff)", "#ffffff"));
    if (shape.stroke) {
      p.setAttribute("stroke", shape.stroke.replace("var(--color-blue, #1B1BB2)", "#1b1bb2"));
      p.setAttribute("vector-effect", "non-scaling-stroke");
    }
    if (shape.strokeWidth !== undefined) p.setAttribute("stroke-width", String(shape.strokeWidth));
    if (shape.strokeLinejoin) p.setAttribute("stroke-linejoin", shape.strokeLinejoin);
    if (shape.strokeLinecap) p.setAttribute("stroke-linecap", shape.strokeLinecap);
    art.appendChild(p);
  }
  svg.appendChild(art);

  const textEl = document.createElementNS(SVG_NS, "text");
  textEl.setAttribute("class", "pv-ribbon-text");
  textEl.setAttribute("dominant-baseline", "central");
  textEl.style.fontSize = `${slot.size}px`;
  textEl.style.letterSpacing = `${fit.tracking ?? slot.baseTracking}px`;
  if (fit.status === "too-long") textEl.style.fill = "#b52328";

  const textPath = document.createElementNS(SVG_NS, "textPath");
  textPath.setAttribute("href", `#${pathId}`);
  textPath.setAttribute("startOffset", "50%");
  textPath.setAttribute("text-anchor", "middle");
  textPath.textContent = displayText;

  textEl.appendChild(textPath);
  svg.appendChild(textEl);
  wrap.appendChild(svg);
  return wrap;
}

function buildWidthMeter(labelLeft: string, labelRight: string, ratio: number, tone: "ok" | "warn" | "err"): HTMLElement {
  const meter = document.createElement("div");
  meter.className = "pv-meter";

  const track = document.createElement("div");
  track.className = "pv-meter__track";
  const fill = document.createElement("div");
  fill.className = "pv-meter__fill";
  fill.dataset.tone = tone;
  fill.style.width = `${Math.max(0, Math.min(100, ratio * 100)).toFixed(1)}%`;
  track.appendChild(fill);

  const labels = document.createElement("div");
  labels.className = "pv-meter__label";
  labels.innerHTML = `<span>${labelLeft}</span><span>${labelRight}</span>`;

  meter.append(track, labels);
  return meter;
}

/** Render the live real-Oswald visual preview of `fit` inside `slot`. */
export function renderSlotPreview(options: RenderPreviewOptions): void {
  const { container, slot, fit, rotateVerticalToHorizontal = false } = options;
  if (!slot) {
    container.innerHTML = `<div class="studio-empty-state">Select a section or run layout scan to preview live Oswald typography.</div>`;
    return;
  }

  const effectiveFit: PreviewFitData = fit ?? {
    rawText: "",
    hyphenatedText: "",
    status: "empty",
    fill: 0,
    lines: 0,
    targetLines: null,
  };

  const parts: HTMLElement[] = [];

  // Ruler header showing exact audited box dimensions & live stats
  const ruler = document.createElement("div");
  ruler.className = "pv-ruler";
  const dimText = slot.mode === "ribbon"
    ? `Arc ${Math.round(slot.inline)}u · ${slot.size.toFixed(1)}px Oswald`
    : `${Math.round(slot.inline)} × ${Math.round(slot.block)} px · ${slot.size.toFixed(1)}px Oswald`;
  const fillPct = Math.round(effectiveFit.fill * 100);
  const linePart = slot.mode === "block"
    ? `${effectiveFit.lines}${effectiveFit.targetLines ? `/${effectiveFit.targetLines}` : ""} lines · `
    : "";
  ruler.innerHTML = `<span>${dimText}</span><span>${effectiveFit.status === "empty" ? "Waiting for copy" : `${linePart}${fillPct}% fill`}</span>`;
  parts.push(ruler);

  if (slot.mode === "ribbon") {
    parts.push(renderRibbonPreview(slot, effectiveFit));
    const tone = effectiveFit.status === "too-long" ? "err" : effectiveFit.fill >= 0.85 ? "ok" : "warn";
    parts.push(buildWidthMeter(
      `Ribbon arc utilization (${slot.recipe} ${slot.viewport[0]}×${slot.viewport[1]})`,
      `${fillPct}%`,
      effectiveFit.fill,
      tone,
    ));
    container.replaceChildren(...parts);
    return;
  }

  const isVertical = slot.orientation !== "horizontal" && !rotateVerticalToHorizontal;
  const headingExtraH = effectiveFit.pairedTitle && !isVertical ? Math.ceil(effectiveFit.pairedTitle.size * 1.15 + 12) : 0;
  const physicalW = isVertical ? Math.max(18, slot.block) : Math.max(40, slot.inline);
  const physicalH = (isVertical ? Math.max(40, slot.inline) : Math.max(22, slot.block)) + headingExtraH;

  // Scale box smoothly to fit within the preview stage width & reasonable height.
  const stageWidth = Math.max(260, (container.clientWidth || 380) - 32);
  const maxStageHeight = isVertical ? 260 : 230;
  const scale = Math.min(1, stageWidth / physicalW, maxStageHeight / physicalH);

  const viewport = document.createElement("div");
  viewport.className = "pv-viewport";
  if (slot.surface === "cobalt") viewport.classList.add("pv-viewport--cobalt");

  const wrap = document.createElement("div");
  wrap.className = "pv-frame-wrap";
  wrap.style.width = `${Math.ceil(physicalW * scale)}px`;
  wrap.style.height = `${Math.ceil(physicalH * scale)}px`;

  const box = document.createElement("div");
  box.className = "pv-box";
  if (slot.surface === "cobalt") box.classList.add("pv-box--cobalt");
  if (effectiveFit.status === "too-long") box.classList.add("pv-box--overflow");
  if (isVertical) {
    box.classList.add(slot.orientation === "vertical-down" ? "pv-box--vertical-down" : "pv-box--vertical-up");
  }
  if (slot.mode === "line") {
    box.classList.add(slot.optimizeBreaks ? "pv-box--line-justify" : "pv-box--line");
  }

  box.style.width = `${physicalW}px`;
  box.style.height = `${physicalH}px`;
  if (scale < 0.999) {
    box.style.transform = `scale(${scale.toFixed(4)})`;
    box.style.transformOrigin = "center center";
  }

  const content = document.createElement("div");
  content.className = "pv-box__content";
  content.style.fontFamily = slot.style.fontFamily || `"Oswald", "Arial Narrow", sans-serif`;
  content.style.fontWeight = slot.style.fontWeight || "400";
  content.style.fontStyle = slot.style.fontStyle || "normal";
  content.style.textTransform = slot.style.textTransform || "none";
  content.style.fontSize = `${slot.size}px`;
  content.style.lineHeight = String(effectiveFit.leading ?? slot.baseLeading);
  const trackingPx = effectiveFit.tracking ?? slot.baseTracking;
  content.style.letterSpacing = `${trackingPx}px`;

  const parsed = parseDraftMarkup(effectiveFit.rawText);
  if (!parsed.plain) {
    content.style.opacity = "0.42";
    content.textContent = `Preview for ${slot.regionLabel}…`;
  } else if (effectiveFit.layout && slot.mode === "block") {
    content.replaceChildren(renderFittedLines(effectiveFit.hyphenatedText || parsed.plain, effectiveFit.layout));
  } else {
    content.replaceChildren(renderPlainParts(parsed.parts));
  }

  if (effectiveFit.pairedTitle && !isVertical) {
    const pt = effectiveFit.pairedTitle;
    const headingEl = document.createElement("div");
    headingEl.className = "pv-paired-heading";
    if (slot.surface === "paper") headingEl.classList.add("pv-paired-heading--paper");
    if (!pt.text.trim()) headingEl.classList.add("pv-paired-heading--missing");
    if (pt.overflows) headingEl.classList.add("pv-paired-heading--overflow");
    headingEl.style.fontFamily = pt.style.fontFamily || `"Oswald", "Arial Narrow", sans-serif`;
    headingEl.style.fontWeight = pt.style.fontWeight || "600";
    headingEl.style.fontStyle = pt.style.fontStyle || "normal";
    headingEl.style.textTransform = pt.style.textTransform || "uppercase";
    headingEl.style.fontSize = `${pt.size}px`;
    headingEl.style.lineHeight = "1";
    headingEl.style.letterSpacing = `${pt.tracking}px`;
    headingEl.textContent = pt.text.trim() || "(Add heading title…)";
    box.appendChild(headingEl);
  }

  box.appendChild(content);
  wrap.appendChild(box);
  viewport.appendChild(wrap);
  parts.push(viewport);

  if (effectiveFit.pairedTitle) {
    const pt = effectiveFit.pairedTitle;
    const ratio = pt.inline > 0 ? pt.measuredInline / pt.inline : 0;
    const tone = !pt.text.trim() ? "warn" : pt.overflows ? "err" : ratio > 0.92 ? "warn" : "ok";
    const rightText = !pt.text.trim()
      ? "Title required"
      : pt.overflows
        ? `Overflows by ${Math.ceil(pt.measuredInline - pt.inline)}px`
        : `${Math.round(ratio * 100)}% of ${Math.round(pt.inline)}px`;
    parts.push(buildWidthMeter("Paired heading width", rightText, ratio, tone));
  }

  if (scale < 0.999) {
    const scaleNote = document.createElement("div");
    scaleNote.className = "pv-ruler";
    scaleNote.innerHTML = `<span>Preview scaled to ${Math.round(scale * 100)}% to fit pane</span><span>${slot.orientation}${rotateVerticalToHorizontal && slot.orientation !== "horizontal" ? " (flipped horizontal)" : ""}</span>`;
    parts.push(scaleNote);
  }

  if (slot.flexibleWidth) {
    const ratio = effectiveFit.measuredInline !== undefined && slot.inline > 0
      ? effectiveFit.measuredInline / slot.inline
      : effectiveFit.fill;
    const tone = effectiveFit.status === "too-long" ? "err" : ratio > 0.92 ? "warn" : "ok";
    const headroom = Math.round(slot.inline - (effectiveFit.measuredInline ?? slot.inline * ratio));
    const rightText = effectiveFit.status === "too-long"
      ? `Overflows by ${Math.abs(headroom)}px`
      : `${Math.round(ratio * 100)}% used · ${Math.max(0, headroom)}px room`;
    parts.push(buildWidthMeter(
      `Flexible width vs ${Math.round(slot.inline)}px column`,
      rightText,
      ratio,
      tone,
    ));
  }

  container.replaceChildren(...parts);
}
