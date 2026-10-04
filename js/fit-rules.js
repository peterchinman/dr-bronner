/* Bounds are editorial decisions, not emergency escape hatches.
   Scale is relative to the CSS type role; tracking is an em delta.
   Leading is a delta to the role's unitless line-height. */
export const fitProfiles = {
  body: { scale: [0.95, 1.05], tracking: [-0.012, 0.012], leading: [-0.06, 0.06], minSize: 15 },
  label: { scale: [0.95, 1.05], tracking: [-0.012, 0.012], leading: [-0.07, 0.07], minSize: 15 },
  display: { scale: [0.88, 1.06], tracking: [-0.015, 0.015], leading: [0, 0], minSize: 28 },
  rail: { scale: [0.94, 1.1], tracking: [-0.015, 0.015], leading: [0, 0], minSize: 12 },
  footer: { scale: [0.94, 1.06], tracking: [-0.015, 0.015], leading: [0, 0], minSize: 14 },
};

export const TARGET_FILL = 0.94;
export const FIT_TOLERANCE = 0.1; // Only a subpixel rendering tolerance, not extra room.
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function sampleRange([min, max], ideal) {
  return [...new Set([ideal, (min + ideal) / 2, (max + ideal) / 2, min, max])];
}

export function leadingForBox({ available, lines, size, baseLeading, profile }) {
  return clamp(available / lines, size * (baseLeading + profile.leading[0]), size * (baseLeading + profile.leading[1]));
}

/* Hard constraints first; only feasible candidates compete on aesthetics.
   Block fill is line-box height, not an assertion that every pixel is ink.
   A short final line is penalized separately from unused vertical space. */
export function scoreFit(fit, previousSource) {
  if (fit.inline > fit.availableInline + FIT_TOLERANCE || fit.block > fit.availableBlock + FIT_TOLERANCE) return Infinity;
  const fill = fit.mode === "line" ? fit.inline / fit.availableInline : fit.block / fit.availableBlock;
  const lastLinePenalty = fit.mode === "line" ? 0 : (1 - fit.lastLineFill) * 10 + (fit.lines > 1 && fit.lastLineFill < 0.3 ? 12 : 0);
  const typePenalty = Math.abs(fit.scale - 1) * 35 + Math.abs(fit.trackingDelta) * 70 + Math.abs(fit.leading / fit.baseLeading - 1) * 12;
  return (1 - Math.min(1, fill)) * 100 + lastLinePenalty + typePenalty - (fit.sourceId === previousSource ? 0.6 : 0);
}

export function chooseFit(fits, previousSource) {
  let best = null;
  for (const fit of fits) {
    const score = scoreFit(fit, previousSource);
    if (Number.isFinite(score) && (!best || score < best.score)) best = { ...fit, score };
  }
  return best;
}
