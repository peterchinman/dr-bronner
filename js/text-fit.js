import { chooseFit, fitProfiles, leadingForBox, sampleRange, TARGET_FILL } from "./fit-rules.js";
import { containsInline, contentSize, inlineBounds } from "./fit-geometry.js";

const typeProperties = [
  "fontFamily", "fontWeight", "fontStyle", "fontStretch", "fontKerning",
  "fontFeatureSettings", "fontVariant", "textTransform", "textAlign",
  "hyphens", "wordSpacing", "writingMode", "textOrientation", "direction",
];
const fitProperties = ["--fit-font-size", "--fit-line-height", "--fit-letter-spacing"];

function fragmentFor(candidate, original) {
  const fragment = document.createDocumentFragment();
  for (const part of candidate.parts ?? [{ text: candidate.text }]) {
    if (part.original) {
      fragment.append(original.cloneNode(true));
    } else if (part.id) {
      const span = document.createElement("span");
      span.id = part.id;
      span.textContent = part.text;
      fragment.append(span);
    } else fragment.append(document.createTextNode(part.text));
  }
  return fragment;
}

export function createRegion(element, alternatives = []) {
  const target = element.querySelector("[data-fit-text]");
  if (!target) throw new Error(`Missing text node for ${element.dataset.fit}`);
  const original = document.createDocumentFragment();
  original.append(...[...target.childNodes].map(node => node.cloneNode(true)));
  const requiredIds = [...original.querySelectorAll("[id]")].map(node => node.id).sort().join("|");
  const sources = [{ id: "original", fragment: original }, ...alternatives.map(candidate => ({ id: candidate.id, fragment: fragmentFor(candidate, original) }))];
  if (new Set(sources.map(source => source.id)).size !== sources.length) throw new Error("Candidate IDs must be unique within a pool.");
  for (const source of sources) {
    const ids = [...source.fragment.querySelectorAll("[id]")].map(node => node.id).sort().join("|");
    if (ids !== requiredIds) throw new Error(`${element.dataset.fit}/${source.id} must preserve its in-page destinations.`);
  }
  return { element, target, sources, previousSource: "original" };
}

export function createProbe() {
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.inert = true;
  probe.style.cssText = "position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;contain:layout style paint;margin:0;padding:0;border:0;overflow-wrap:normal;text-wrap:wrap;text-align-last:auto;";
  document.body.append(probe);
  return probe;
}

function setProbeSource(probe, source) {
  const content = source.fragment.cloneNode(true);
  // Measurement copies never introduce duplicate IDs or usable links.
  for (const node of content.querySelectorAll("[id]")) node.removeAttribute("id");
  probe.replaceChildren(content);
}

export function availableSpace(element) {
  const style = getComputedStyle(element);
  return { ...contentSize(style), style };
}

/* A flex item's box can fit while its nowrap text protrudes past its edge.
   Check the actual text runs against the region's content edges as well.
   Vertical rails use top/bottom, including their rotated quotation marks. */
export function overflowsRegion(region) {
  const space = availableSpace(region.element);
  const rect = region.element.getBoundingClientRect();
  const textRect = region.target.getBoundingClientRect();
  const inlineSize = space.vertical ? textRect.height : textRect.width;
  const blockSize = space.vertical ? textRect.width : textRect.height;
  if (inlineSize > space.inline + 0.1 || blockSize > space.block + 0.1) return true;
  const number = property => parseFloat(space.style[property]) || 0;
  const paddingStart = space.vertical ? number("paddingTop") + number("borderTopWidth") : number("paddingLeft") + number("borderLeftWidth");
  const paddingEnd = space.vertical ? number("paddingBottom") + number("borderBottomWidth") : number("paddingRight") + number("borderRightWidth");
  const edges = inlineBounds(rect, space.vertical);
  // Both rotated rails have symmetrical insets. Horizontal regions are unrotated.
  edges.start += paddingStart;
  edges.end -= paddingEnd;
  const walker = document.createTreeWalker(region.target, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    if (!walker.currentNode.textContent.trim()) continue;
    range.selectNodeContents(walker.currentNode);
    for (const run of range.getClientRects()) {
      if (run.width && run.height && !containsInline(edges, inlineBounds(run, space.vertical))) return true;
    }
  }
  return false;
}

/* Real line boxes from the browser, including rich text and vertical writing.
   Measuring individual text nodes avoids counting both a span and its text.
   Character counts and canvas.measureText cannot predict actual wrapping. */
function measureLines(probe, vertical) {
  const lines = [];
  const walker = document.createTreeWalker(probe, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    if (!walker.currentNode.textContent.trim()) continue;
    range.selectNodeContents(walker.currentNode);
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
  lines.sort((a, b) => vertical ? b.cross - a.cross : a.cross - b.cross);
  return lines;
}

function canJustifyLastLine(probe, lines, availableInline, size, vertical) {
  if (lines.length < 2) return false;
  const last = lines.at(-1);
  const remaining = availableInline - (last.end - last.start);
  if (remaining > availableInline * 0.18) return false;
  let words = 0;
  const walker = document.createTreeWalker(probe, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    for (const match of walker.currentNode.textContent.matchAll(/\S+/g)) {
      range.setStart(walker.currentNode, match.index);
      range.setEnd(walker.currentNode, match.index + match[0].length);
      const rect = range.getClientRects()[0];
      if (rect && Math.abs((vertical ? rect.left : rect.top) - last.cross) < 1) words++;
    }
  }
  // Only stretch a last line when the extra gap per word remains modest.
  return words >= 3 && remaining / (words - 1) <= size * 0.35;
}

export function fitRegion(region, probe, { preserveSource = false } = {}) {
  const { element } = region;
  const space = availableSpace(element);
  const mode = element.dataset.fitMode ?? "block";
  const profile = fitProfiles[element.dataset.fitProfile ?? "body"];
  if (!profile) throw new Error(`Unknown fitting profile on ${element.dataset.fit}`);
  if (space.inline <= 0 || space.block <= 0) return null;
  const baseSize = parseFloat(space.style.fontSize);
  const baseTracking = parseFloat(space.style.letterSpacing) || 0;
  const baseLeading = parseFloat(space.style.lineHeight) / baseSize || 1.2;
  for (const property of typeProperties) probe.style[property] = space.style[property];
  probe.style.inlineSize = mode === "line" ? "max-content" : `${space.inline}px`;
  probe.style.blockSize = "auto";
  probe.style.whiteSpace = mode === "line" ? "nowrap" : "normal";

  const fits = [];
  const sources = preserveSource ? region.sources.filter(source => source.id === region.previousSource) : region.sources;
  for (const source of sources) {
    setProbeSource(probe, source);
    for (const scale of sampleRange(profile.scale, 1)) {
      const size = baseSize * scale;
      if (size < profile.minSize) continue;
      for (const trackingDelta of [0, ...profile.tracking]) {
        const tracking = baseTracking + trackingDelta * size;
        probe.style.fontSize = `${size}px`;
        probe.style.letterSpacing = `${tracking}px`;
        probe.style.lineHeight = `${size * baseLeading}px`;
        const lines = measureLines(probe, space.vertical);
        if (!lines.length) continue;
        const leading = mode === "line" ? size * baseLeading : leadingForBox({ available: space.block, lines: lines.length, size, baseLeading, profile });
        // Never round a full block up beyond its last available layout pixel.
        const leadingPx = Math.floor(leading * 64) / 64;
        const inline = Math.max(...lines.map(line => line.end - line.start));
        fits.push({
          sourceId: source.id, source, mode, scale, size, tracking, trackingDelta,
          baseLeading, leading: leadingPx / size, leadingPx,
          inline, block: lines.length * leadingPx,
          availableInline: space.inline, availableBlock: space.block,
          lines: lines.length,
          lastLineFill: Math.min(1, (lines.at(-1).end - lines.at(-1).start) / space.inline),
        });
      }
    }
  }

  const best = chooseFit(fits, region.previousSource);
  if (!best) return null;
  best.fill = Math.min(1, mode === "line" ? best.inline / space.inline : best.block / space.block);
  best.status = best.fill >= TARGET_FILL ? "filled" : "underfilled";
  setProbeSource(probe, best.source);
  probe.style.fontSize = `${best.size}px`;
  probe.style.letterSpacing = `${best.tracking}px`;
  probe.style.lineHeight = `${best.leadingPx}px`;
  best.justifyLastLine = mode === "block" && space.style.textAlign === "justify" && canJustifyLastLine(probe, measureLines(probe, space.vertical), space.inline, best.size, space.vertical);
  return best;
}

export function applyFit(region, fit) {
  const { element, target } = region;
  if (region.previousSource !== fit.sourceId) target.replaceChildren(fit.source.fragment.cloneNode(true));
  // Keep adjustments relative to the CSS role. A previously fitted desktop
  // pixel size must not survive when the container becomes a phone width.
  target.style.setProperty("--fit-font-size", `${fit.scale}em`);
  target.style.setProperty("--fit-line-height", `${fit.leading}`);
  target.style.setProperty("--fit-letter-spacing", `${fit.tracking / fit.size}em`);
  target.dataset.fitLastLine = fit.justifyLastLine ? "justify" : "natural";
  element.dataset.fitSource = fit.sourceId;
  element.dataset.fitFill = `${Math.round(fit.fill * 100)}%`;
  element.dataset.fitStatus = fit.status;
  region.previousSource = fit.sourceId;
}

export function restoreRegion(region, { preserveSource = false } = {}) {
  if (!preserveSource && region.previousSource !== "original") region.target.replaceChildren(region.sources[0].fragment.cloneNode(true));
  for (const property of fitProperties) region.target.style.removeProperty(property);
  delete region.target.dataset.fitLastLine;
  if (!preserveSource) region.previousSource = "original";
  region.element.dataset.fitSource = region.previousSource;
  region.element.dataset.fitStatus = "flow";
  delete region.element.dataset.fitFill;
}
