type BoxProperty =
  | "boxSizing" | "writingMode"
  | "paddingLeft" | "paddingRight" | "paddingTop" | "paddingBottom"
  | "borderLeftWidth" | "borderRightWidth" | "borderTopWidth" | "borderBottomWidth";

/** The computed values contentSize reads. A CSSStyleDeclaration satisfies this. */
export type BoxStyle = { width: string; height: string } & Partial<Record<BoxProperty, string>>;

export interface ContentSize {
  width: number;
  height: number;
  inline: number;
  block: number;
  vertical: boolean;
}

export interface InlineBounds {
  start: number;
  end: number;
}

export type RectLike = Pick<DOMRectReadOnly, "top" | "bottom" | "left" | "right">;

const pixels = (value: string | undefined): number => parseFloat(value ?? "") || 0;

/* Computed used sizes preserve fractions and exclude transforms. clientWidth
   rounds to whole pixels, which can give the text a larger box than exists. */
export function contentSize(style: BoxStyle): ContentSize {
  let width = pixels(style.width);
  let height = pixels(style.height);
  if (style.boxSizing === "border-box") {
    width -= pixels(style.paddingLeft) + pixels(style.paddingRight) + pixels(style.borderLeftWidth) + pixels(style.borderRightWidth);
    height -= pixels(style.paddingTop) + pixels(style.paddingBottom) + pixels(style.borderTopWidth) + pixels(style.borderBottomWidth);
  }
  const vertical = /^(vertical|sideways)-/.test(style.writingMode ?? "");
  width = Math.max(0, width);
  height = Math.max(0, height);
  return { width, height, inline: vertical ? height : width, block: vertical ? width : height, vertical };
}

export function inlineBounds(rect: RectLike, vertical: boolean): InlineBounds {
  return vertical ? { start: rect.top, end: rect.bottom } : { start: rect.left, end: rect.right };
}

export function containsInline(container: InlineBounds, content: InlineBounds, tolerance = 0.1): boolean {
  return content.start >= container.start - tolerance && content.end <= container.end + tolerance;
}

/** Bounds on a region's line count, from the layout recipe. */
export interface LineBounds {
  min: number;
  max: number;
}

/* `--fit-lines: 3 5` bounds a region's line count; a single number is exact.
   A recipe sets it per region at a breakpoint, and gives the region an auto
   track, so the region's size follows the fit instead of the fit filling a
   fixed box. Anything else, including an absent value, means no bounds. */
export function parseLineBounds(value: string | null | undefined): LineBounds | null {
  const numbers = (value ?? "").trim().split(/\s+/).filter(Boolean).map(Number);
  if (!numbers.length || numbers.length > 2 || numbers.some(number => !Number.isInteger(number) || number < 1)) return null;
  const [first, second = first] = numbers as [number, number?];
  return { min: Math.min(first, second ?? first), max: Math.max(first, second ?? first) };
}

export function readLineBounds(style: CSSStyleDeclaration): LineBounds | null {
  return parseLineBounds(style.getPropertyValue("--fit-lines"));
}

/** The block-size to set on a box so that its content block is contentBlock, honoring box-sizing. */
export function outerBlockSize(style: BoxStyle, contentBlock: number): number {
  if (style.boxSizing !== "border-box") return contentBlock;
  const vertical = /^(vertical|sideways)-/.test(style.writingMode ?? "");
  return contentBlock + (vertical
    ? pixels(style.paddingLeft) + pixels(style.paddingRight) + pixels(style.borderLeftWidth) + pixels(style.borderRightWidth)
    : pixels(style.paddingTop) + pixels(style.paddingBottom) + pixels(style.borderTopWidth) + pixels(style.borderBottomWidth));
}
