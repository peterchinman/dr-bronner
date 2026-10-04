const pixels = value => parseFloat(value) || 0;

/* Computed used sizes preserve fractions and exclude transforms. clientWidth
   rounds to whole pixels, which can give the text a larger box than exists. */
export function contentSize(style) {
  let width = pixels(style.width);
  let height = pixels(style.height);
  if (style.boxSizing === "border-box") {
    width -= pixels(style.paddingLeft) + pixels(style.paddingRight) + pixels(style.borderLeftWidth) + pixels(style.borderRightWidth);
    height -= pixels(style.paddingTop) + pixels(style.paddingBottom) + pixels(style.borderTopWidth) + pixels(style.borderBottomWidth);
  }
  const vertical = /^(vertical|sideways)-/.test(style.writingMode);
  width = Math.max(0, width);
  height = Math.max(0, height);
  return { width, height, inline: vertical ? height : width, block: vertical ? width : height, vertical };
}

export function inlineBounds(rect, vertical) {
  return vertical ? { start: rect.top, end: rect.bottom } : { start: rect.left, end: rect.right };
}

export function containsInline(container, content, tolerance = 0.1) {
  return content.start >= container.start - tolerance && content.end <= container.end + tolerance;
}
