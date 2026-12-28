export interface TextScaleRecipe {
  referenceWidth: number;
  referenceHeight: number;
  min: number;
  max: number;
}

/** A recipe's authored sizes are multiplied by one bounded viewport scale.
 * Matching aspect ratios scale proportionally; otherwise the smaller ratio
 * governs so widening a short viewport cannot enlarge all its text. */
export function textScaleForViewport(viewport: { width: number; height: number }, recipe: TextScaleRecipe): number {
  const { referenceWidth, referenceHeight, min, max } = recipe;
  if (![viewport.width, viewport.height, referenceWidth, referenceHeight, min, max].every(value => Number.isFinite(value) && value > 0)
    || min > max) throw new Error("Text scaling requires positive viewport/reference dimensions and ordered positive bounds.");
  return Math.max(min, Math.min(max, viewport.width / referenceWidth, viewport.height / referenceHeight));
}

/** Recipes and bounds live in CSS alongside their geometry and type roles. */
export function readTextScaleRecipe(style: CSSStyleDeclaration): TextScaleRecipe {
  return {
    referenceWidth: Number(style.getPropertyValue("--text-reference-width").trim()),
    referenceHeight: Number(style.getPropertyValue("--text-reference-height").trim()),
    min: Number(style.getPropertyValue("--text-scale-min").trim()),
    max: Number(style.getPropertyValue("--text-scale-max").trim()),
  };
}
