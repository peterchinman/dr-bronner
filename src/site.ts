/* Peter Chinman's Dr. Bronner's label site specification.

   Single source of truth for typography roles, regions, the arched ribbon SVG,
   modular stacked outer wing columns, the semantic component tree, and 2D
   responsive (width × height) recipes:
     width bands:  mobile (<640) -> spread (640-899) -> wide (900-1179) -> poster (>=1180)
     height bands: standard (<1020) -> tall (>=1020, adding the BIG LETTER billboard above
                   the ribbon and splitting the bottom section into a bold uppercase
                   `story-lead` above `story` so the center white box stays centered). */
import {
  columnNode,
  defineSite,
  el,
  fill,
  fixed,
  flowNode,
  fr,
  graphicNode,
  intrinsic,
  linesTrack,
  minmax,
  rail,
  regionNode,
  siteText,
  stackNode,
} from "./layout-spec.ts";
import type { GraphicSpec, RecipeSpec, RegionOverride, RibbonGeometry, RoleSpec } from "./layout-spec.ts";

const roles = {
  display: { className: "text-display", fontSizeVar: "--font-size-xl", leadingVar: "--leading-solid" },
  billboard: { className: "text-billboard", fontSizeVar: "--font-size-2xl", leadingVar: "--leading-solid" },
  lead: { className: "text-lead", fontSizeVar: "--font-size-lead", leadingVar: "--leading-compact" },
  title: { className: "text-title", fontSizeVar: "--font-size-lg", leadingVar: "--leading-solid" },
  label: { className: "text-label", fontSizeVar: "--font-size-md", leadingVar: "--leading-normal" },
  labelWide: { className: "text-label text-label--wide", fontSizeVar: "--font-size-md", leadingVar: "--leading-normal" },
  body: { className: "text-body", fontSizeVar: "--font-size-md", leadingVar: "--leading-normal" },
  bodyCompact: { className: "text-body text-body--compact", fontSizeVar: "--font-size-md", leadingVar: "--leading-compact" },
  caption: { className: "text-caption", fontSizeVar: "--font-size-sm", leadingVar: "--leading-solid" },
  shout: { className: "text-shout", fontSizeVar: "--font-size-sm", leadingVar: "--leading-solid" },
  note: { className: "text-note", fontSizeVar: "--font-size-xs", leadingVar: "--leading-normal" },
  wing: { className: "text-wing", fontSizeVar: "--font-size-2xs", leadingVar: "--leading-compact" },
} as const satisfies Record<string, RoleSpec>;

/** Exact Figma Vector 8 Dr. Bronner's arched banner ribbon. */
export const BRONNER_RIBBON: RibbonGeometry = {
  viewBox: "0 0 627 86.2193",
  width: 627,
  height: 86.2193,
  shapes: [
    {
      d: "M313.5 1C469 1 599 24 599 24V43L626 47V85C626 85 594.098 78.6338 573.5 75.5C553.076 72.3927 521 69 521 69V49.6923C468.607 43.9715 394.514 38 313.5 38C233 38 159.334 43.8959 107 49.5834V69C107 69 74.658 72.9804 54 76C33.2581 79.0318 1 85 1 85V47L28 43V24C28 24 158 1 313.5 1Z",
      fill: "var(--color-paper, #ffffff)",
    },
    {
      d: "M599 43V60L521 69M599 60C599 60 569.172 54.9521 521 49.6923M599 43L626 47V85C626 85 594.098 78.6338 573.5 75.5C553.076 72.3927 521 69 521 69V49.6923M28 60C28 60 58.2416 54.8822 107 49.5834C159.334 43.8959 233 38 313.5 38C394.514 38 468.607 43.9715 521 49.6923M599 43V24C599 24 469 1 313.5 1C158 1 28 24 28 24V43M28 43V60L107 69M28 43L1 47V85C1 85 33.2581 79.0318 54 76C74.658 72.9804 107 69 107 69V49.5834",
      fill: "none",
      stroke: "var(--color-blue, #1B1BB2)",
      strokeWidth: 2,
      strokeLinejoin: "round",
    },
  ],
  /* Alphabetic baseline curves (shifted +8.5 units below the band centerline)
     so uppercase Oswald sits vertically centered identically in WebKit/iOS Safari
     and Chromium without relying on `dominant-baseline="central"` on `<textPath>`. */
  textPathD: "M 38 49.5 C 125 34 215 28 313.5 28 C 412 28 502 34 589 49.5",
  inset: 22,
  compactWidth: 408,
  compactTextPathD: "M 25 49.5 C 81.3 34 139.9 28 204 28 C 268.1 28 326.7 34 383 49.5",
  compactInset: 15,
  fontSize: 21,
  fontSizeRange: [15, 23],
  bandHeight: 36,
};

/** Exact vector QR code extracted bit-for-bit from Figma node 2054:275 (`rwg 1`, 29×29 Version-3 QR). */
export const WING_LEFT_QR: GraphicSpec = {
  viewBox: "0 0 33 33",
  className: "wing-badge__svg",
  label: "Random Word Generator QR code",
  shapes: [
    { tag: "rect", attributes: { x: "0", y: "0", width: "33", height: "33", fill: "var(--color-paper, #ffffff)" } },
    {
      tag: "path",
      attributes: {
        d: "M2 2h7v1h-7zM11 2h3v1h-3zM15 2h3v1h-3zM19 2h1v1h-1zM24 2h7v1h-7zM2 3h1v1h-1zM8 3h1v1h-1zM13 3h2v1h-2zM17 3h1v1h-1zM19 3h2v1h-2zM22 3h1v1h-1zM24 3h1v1h-1zM30 3h1v1h-1zM2 4h1v1h-1zM4 4h3v1h-3zM8 4h1v1h-1zM11 4h3v1h-3zM16 4h1v1h-1zM18 4h1v1h-1zM20 4h1v1h-1zM22 4h1v1h-1zM24 4h1v1h-1zM26 4h3v1h-3zM30 4h1v1h-1zM2 5h1v1h-1zM4 5h3v1h-3zM8 5h1v1h-1zM10 5h1v1h-1zM12 5h2v1h-2zM16 5h2v1h-2zM19 5h1v1h-1zM22 5h1v1h-1zM24 5h1v1h-1zM26 5h3v1h-3zM30 5h1v1h-1zM2 6h1v1h-1zM4 6h3v1h-3zM8 6h1v1h-1zM10 6h1v1h-1zM12 6h1v1h-1zM14 6h4v1h-4zM20 6h3v1h-3zM24 6h1v1h-1zM26 6h3v1h-3zM30 6h1v1h-1zM2 7h1v1h-1zM8 7h1v1h-1zM11 7h2v1h-2zM15 7h2v1h-2zM18 7h1v1h-1zM20 7h1v1h-1zM24 7h1v1h-1zM30 7h1v1h-1zM2 8h7v1h-7zM10 8h1v1h-1zM12 8h1v1h-1zM14 8h1v1h-1zM16 8h1v1h-1zM18 8h1v1h-1zM20 8h1v1h-1zM22 8h1v1h-1zM24 8h7v1h-7zM11 9h1v1h-1zM14 9h2v1h-2zM21 9h2v1h-2zM2 10h2v1h-2zM7 10h3v1h-3zM11 10h2v1h-2zM14 10h1v1h-1zM16 10h2v1h-2zM19 10h1v1h-1zM21 10h1v1h-1zM26 10h2v1h-2zM4 11h3v1h-3zM12 11h1v1h-1zM16 11h1v1h-1zM21 11h1v1h-1zM25 11h2v1h-2zM28 11h2v1h-2zM3 12h1v1h-1zM6 12h3v1h-3zM10 12h2v1h-2zM13 12h2v1h-2zM22 12h1v1h-1zM24 12h1v1h-1zM26 12h1v1h-1zM2 13h2v1h-2zM5 13h2v1h-2zM12 13h2v1h-2zM16 13h3v1h-3zM20 13h1v1h-1zM22 13h6v1h-6zM4 14h2v1h-2zM8 14h1v1h-1zM11 14h2v1h-2zM15 14h2v1h-2zM18 14h1v1h-1zM21 14h2v1h-2zM24 14h2v1h-2zM30 14h1v1h-1zM2 15h1v1h-1zM4 15h2v1h-2zM7 15h1v1h-1zM9 15h1v1h-1zM11 15h2v1h-2zM14 15h3v1h-3zM19 15h4v1h-4zM24 15h3v1h-3zM29 15h2v1h-2zM2 16h2v1h-2zM6 16h1v1h-1zM8 16h2v1h-2zM11 16h2v1h-2zM15 16h5v1h-5zM22 16h1v1h-1zM24 16h1v1h-1zM27 16h2v1h-2zM4 17h2v1h-2zM7 17h1v1h-1zM11 17h2v1h-2zM14 17h4v1h-4zM21 17h1v1h-1zM23 17h3v1h-3zM28 17h1v1h-1zM30 17h1v1h-1zM2 18h1v1h-1zM4 18h1v1h-1zM7 18h4v1h-4zM14 18h1v1h-1zM16 18h1v1h-1zM19 18h1v1h-1zM27 18h2v1h-2zM2 19h1v1h-1zM4 19h3v1h-3zM10 19h3v1h-3zM17 19h1v1h-1zM21 19h6v1h-6zM28 19h3v1h-3zM2 20h2v1h-2zM5 20h1v1h-1zM7 20h2v1h-2zM11 20h2v1h-2zM14 20h4v1h-4zM20 20h3v1h-3zM24 20h1v1h-1zM26 20h2v1h-2zM30 20h1v1h-1zM2 21h1v1h-1zM4 21h4v1h-4zM10 21h1v1h-1zM12 21h2v1h-2zM16 21h3v1h-3zM20 21h1v1h-1zM22 21h3v1h-3zM26 21h1v1h-1zM2 22h1v1h-1zM4 22h1v1h-1zM6 22h6v1h-6zM13 22h1v1h-1zM19 22h2v1h-2zM22 22h5v1h-5zM28 22h3v1h-3zM10 23h1v1h-1zM12 23h1v1h-1zM14 23h2v1h-2zM17 23h1v1h-1zM19 23h2v1h-2zM22 23h1v1h-1zM26 23h2v1h-2zM2 24h7v1h-7zM10 24h1v1h-1zM12 24h1v1h-1zM15 24h3v1h-3zM19 24h1v1h-1zM21 24h2v1h-2zM24 24h1v1h-1zM26 24h3v1h-3zM2 25h1v1h-1zM8 25h1v1h-1zM10 25h1v1h-1zM14 25h2v1h-2zM17 25h2v1h-2zM20 25h3v1h-3zM26 25h1v1h-1zM29 25h1v1h-1zM2 26h1v1h-1zM4 26h3v1h-3zM8 26h1v1h-1zM11 26h1v1h-1zM13 26h3v1h-3zM17 26h2v1h-2zM21 26h7v1h-7zM29 26h2v1h-2zM2 27h1v1h-1zM4 27h3v1h-3zM8 27h1v1h-1zM17 27h4v1h-4zM22 27h2v1h-2zM27 27h2v1h-2zM30 27h1v1h-1zM2 28h1v1h-1zM4 28h3v1h-3zM8 28h1v1h-1zM11 28h4v1h-4zM17 28h1v1h-1zM20 28h1v1h-1zM23 28h7v1h-7zM2 29h1v1h-1zM8 29h1v1h-1zM10 29h1v1h-1zM13 29h1v1h-1zM17 29h1v1h-1zM21 29h1v1h-1zM23 29h1v1h-1zM27 29h2v1h-2zM30 29h1v1h-1zM2 30h7v1h-7zM10 30h1v1h-1zM13 30h1v1h-1zM19 30h1v1h-1zM21 30h1v1h-1zM24 30h1v1h-1zM26 30h3v1h-3z",
        fill: "var(--color-ink, #1b1bb2)",
        "shape-rendering": "crispEdges",
      },
    },
  ],
};

const panelText = `padding-inline: var(--card-pad);`;

const railStyle = `
  display: flex;
  align-self: stretch;
  align-items: center;
  justify-content: center;
  padding: 6px 0;
  & p { white-space: nowrap; }`;

const shoutStyle = `
  padding-block: 4px;
  text-align: center;`;

const noteStyle = `
  padding: var(--band-gap) var(--note-inset);
  background: var(--color-paper);
  color: var(--color-ink);
  & [data-fit-text] { inline-size: 100%; }`;

const wingSlotStyle = `
  padding: 0;
  & [data-fit-text] { inline-size: 100%; }`;

const wingHeadingStyle = `
  padding: 2px 0;
  min-block-size: calc(1lh + 4px);
  text-align: center;`;

/** Height threshold (px) where tall-viewport expansion activates the BIG LETTER billboard
 *  above the ribbon and splits the bottom section into `story-lead` + `story`. */
export const TALL_MIN_HEIGHT = 1020;

/** Declaratively derive a `[base, tall]` recipe pair without duplicating grid columns or areas:
 *  inserts the `billboard` row right above `ribbon` (preserving flanking outer columns) and
 *  enables `story-lead` + `story` as a shared flexible-ratio bottom column (`columns.bottom`)
 *  that prefers 32/68 proportions while flexing freely to fill 100% of available height. */
function withTall<const BaseName extends string, R extends string>(
  base: RecipeSpec<R> & { readonly name: BaseName },
  options: {
    readonly billboardSize?: string;
    readonly introLines?: readonly [number, number];
    readonly introTarget?: number;
    readonly extraTokens?: Readonly<Record<string, string>>;
  } = {},
): readonly [
  RecipeSpec<R> & { readonly name: BaseName },
  RecipeSpec<R> & { readonly name: `${BaseName}-tall` },
] {
  const ribbonIndex = base.areas.findIndex(row => row.includes("ribbon"));
  const storyIndex = base.areas.findIndex(row => row.includes("story"));
  const billboardRow = base.areas[ribbonIndex]!.map(cell => (cell === "ribbon" ? "billboard" : cell));
  const storyTrack = base.rows[storyIndex]!;
  const storyMinPx = storyTrack.minPx ?? 115;
  const combinedMinPx = storyMinPx + 68;

  const rows = [...base.rows];
  const areas = [...base.areas];
  // Reserve combined minimum height for `story-lead` + `story` inside one shared bottom column.
  rows.splice(storyIndex, 1, fill(`${combinedMinPx}px`, combinedMinPx));
  rows.splice(ribbonIndex, 0, intrinsic("billboard"));
  areas.splice(ribbonIndex, 0, billboardRow);

  const standardOverrides: Partial<Record<R, RegionOverride>> = {
    ...base.overrides,
    ["story-lead" as R]: { ...base.overrides?.["story-lead" as R], hidden: true },
  };
  const standard: RecipeSpec<R> & { readonly name: BaseName } = {
    ...base,
    overrides: standardOverrides,
  };

  const tallOverrides: Partial<Record<R, RegionOverride>> = {
    ...base.overrides,
    ["intro" as R]: {
      ...base.overrides?.["intro" as R],
      lines: options.introLines ?? [3, 4],
      targetLines: options.introTarget ?? 3,
    },
    ["billboard" as R]: { phase: "basis" },
    ["billboard-sub" as R]: { phase: "basis" },
    ["story-lead" as R]: { hidden: false },
  };

  const tall: RecipeSpec<R> & { readonly name: `${BaseName}-tall` } = {
    ...base,
    name: `${base.name}-tall`,
    minHeight: TALL_MIN_HEIGHT,
    tokens: {
      ...base.tokens,
      ...(options.billboardSize ? { "--font-size-2xl": options.billboardSize } : {}),
      ...(options.extraTokens ?? {}),
    },
    rows,
    areas,
    overrides: tallOverrides,
  };
  return [standard, tall] as const;
}

const mobileRecipes = withTall({
  name: "mobile",
  minWidth: 0,
  reference: { width: 393, height: 852 },
  maxWidth: "var(--label-width)",
  tokens: {
    "--frame-x": "0px",
    "--blue-pad-x": "10px",
    "--story-min-height": "110px",
  },
  columns: [rail(30), fr(1), rail(30)],
  rows: [
    intrinsic("intro"),
    intrinsic("ribbon"),
    intrinsic("panel"),
    fill("var(--story-min-height)", 110),
    fixed("var(--footer-height)"),
  ],
  areas: [
    ["intro",  "intro",  "intro"],
    ["ribbon", "ribbon", "ribbon"],
    ["l-line", "panel",  "r-line"],
    ["story",  "story",  "story"],
    ["footer", "footer", "footer"],
  ],
  overrides: {
    intro: { lines: [2, 4], targetLines: 3 },
    "hero-ribbon": { phase: "basis" },
    name: { phase: "basis" },
    topics: { lines: [2, 5], targetLines: 4 },
    features: { lines: [4, 8], targetLines: 7 },
  },
}, {
  billboardSize: "56px",
  introLines: [3, 4],
  introTarget: 3,
});

const spreadRecipes = withTall({
  /* Figma 2073:2 + 2091:188 — 5-column spread with intro above the arched ribbon and tucked title. */
  name: "spread",
  minWidth: 640,
  reference: { width: 757, height: 808 },
  tokens: {
    "--frame-x": "6px",
    "--blue-pad-x": "0px",
    "--shout-height": "30px",
    "--story-min-height": "115px",
  },
  columns: [linesTrack(6, roles.note, 8), rail(34), fr(1), rail(34), linesTrack(6, roles.note, 8)],
  rows: [
    intrinsic("intro"),
    intrinsic("ribbon"),
    fixed("var(--shout-height)"),
    intrinsic("panel"),
    fill("var(--story-min-height)", 115),
    fixed("var(--footer-height)"),
  ],
  areas: [
    ["intro",   "intro",  "intro",  "intro",  "intro"],
    ["ribbon",  "ribbon", "ribbon", "ribbon", "ribbon"],
    ["l-shout", "l-line", "panel",  "r-line", "r-shout"],
    ["l-panel", "l-line", "panel",  "r-line", "r-panel"],
    ["story",   "story",  "story",  "story",  "story"],
    ["footer",  "footer", "footer", "footer", "footer"],
  ],
  overrides: {
    intro: { lines: [2, 3], targetLines: 2 },
    "hero-ribbon": { phase: "basis" },
    name: { phase: "basis" },
    topics: { lines: [3, 5], targetLines: 4 },
    features: { lines: [6, 9], targetLines: 8 },
    "note-left": { lines: 6, orientation: "vertical-up", phase: "follow", trackSized: true },
    "note-right": { lines: 6, orientation: "vertical-up", phase: "follow", trackSized: true },
  },
}, {
  billboardSize: "82px",
  introLines: [3, 4],
  introTarget: 3,
});

const wideRecipes = withTall({
  /* Figma 2054:242 + 2091:188 — 7-column wide spread: left wing with full-width QR, right wing pure modular text & titles. */
  name: "wide",
  minWidth: 900,
  reference: { width: 1024, height: 832 },
  tokens: {
    "--frame-x": "6px",
    "--blue-pad-x": "0px",
    "--shout-height": "30px",
    "--story-min-height": "115px",
  },
  columns: [
    fr(1, "120px"),
    linesTrack(6, roles.note, 8),
    rail(34),
    minmax("320px", "380px"),
    rail(34),
    linesTrack(6, roles.note, 8),
    fr(1, "120px"),
  ],
  rows: [
    intrinsic("intro"),
    intrinsic("ribbon"),
    fixed("var(--shout-height)"),
    intrinsic("panel"),
    fill("var(--story-min-height)", 115),
    fixed("var(--footer-height)"),
  ],
  areas: [
    ["l-wing", "intro",   "intro",  "intro",  "intro",  "intro",   "r-wing"],
    ["l-wing", "ribbon",  "ribbon", "ribbon", "ribbon", "ribbon",  "r-wing"],
    ["l-wing", "l-shout", "l-line", "panel",  "r-line", "r-shout", "r-wing"],
    ["l-wing", "l-panel", "l-line", "panel",  "r-line", "r-panel", "r-wing"],
    ["story",  "story",   "story",  "story",  "story",  "story",   "story"],
    ["footer", "footer",  "footer", "footer", "footer", "footer",  "footer"],
  ],
  overrides: {
    intro: { lines: [2, 3], targetLines: 2 },
    "hero-ribbon": { phase: "basis" },
    name: { phase: "basis" },
    topics: { lines: [3, 5], targetLines: 4 },
    features: { lines: [6, 9], targetLines: 8 },
    "note-left": { lines: 6, orientation: "vertical-up", phase: "follow", trackSized: true },
    "note-right": { lines: 6, orientation: "vertical-up", phase: "follow", trackSized: true },
    "wing-left-top": { orientation: "vertical-up", phase: "follow" },
    "wing-left-heading": { phase: "basis" },
    "wing-left-body": { orientation: "horizontal", phase: "follow" },
    "wing-right-top": { orientation: "horizontal", phase: "follow" },
    "wing-right-heading": { phase: "basis" },
    "wing-right-body": { orientation: "horizontal", phase: "follow" },
    "wing-right-heading-2": { phase: "basis" },
    "wing-right-body-2": { orientation: "horizontal", phase: "follow" },
  },
}, {
  billboardSize: "82px",
  introLines: [3, 4],
  introTarget: 3,
});

const posterRecipes = withTall({
  /* 9-column wide desktop poster: adds far-left & far-right titled broadside columns
     so l-wing stays compact enough for its full-width QR code even on ultrawide displays. */
  name: "poster",
  minWidth: 1180,
  reference: { width: 1280, height: 832 },
  tokens: {
    "--frame-x": "6px",
    "--blue-pad-x": "0px",
    "--shout-height": "30px",
    "--story-min-height": "115px",
  },
  columns: [
    fr(1, "120px"),
    minmax("128px", "min(168px, 11.5vw)"),
    linesTrack(6, roles.note, 8),
    rail(34),
    minmax("320px", "min(390px, 28vw)"),
    rail(34),
    linesTrack(6, roles.note, 8),
    minmax("128px", "min(168px, 11.5vw)"),
    fr(1, "120px"),
  ],
  rows: [
    intrinsic("intro"),
    intrinsic("ribbon"),
    fixed("var(--shout-height)"),
    intrinsic("panel"),
    fill("var(--story-min-height)", 115),
    fixed("var(--footer-height)"),
  ],
  areas: [
    ["l-outer", "l-wing", "intro",   "intro",  "intro",  "intro",  "intro",   "r-wing", "r-outer"],
    ["l-outer", "l-wing", "ribbon",  "ribbon", "ribbon", "ribbon", "ribbon",  "r-wing", "r-outer"],
    ["l-outer", "l-wing", "l-shout", "l-line", "panel",  "r-line", "r-shout", "r-wing", "r-outer"],
    ["l-outer", "l-wing", "l-panel", "l-line", "panel",  "r-line", "r-panel", "r-wing", "r-outer"],
    ["story",   "story",  "story",   "story",  "story",  "story",  "story",   "story",  "story"],
    ["footer",  "footer", "footer",  "footer", "footer", "footer", "footer",  "footer", "footer"],
  ],
  overrides: {
    intro: { lines: [2, 3], targetLines: 2 },
    "hero-ribbon": { phase: "basis" },
    name: { phase: "basis" },
    topics: { lines: [3, 5], targetLines: 4 },
    features: { lines: [6, 9], targetLines: 8 },
    "note-left": { lines: 6, orientation: "vertical-up", phase: "follow", trackSized: true },
    "note-right": { lines: 6, orientation: "vertical-up", phase: "follow", trackSized: true },
    "wing-left-top": { orientation: "vertical-up", phase: "follow" },
    "wing-left-heading": { phase: "basis" },
    "wing-left-body": { orientation: "horizontal", phase: "follow" },
    "wing-right-top": { orientation: "horizontal", phase: "follow" },
    "wing-right-heading": { phase: "basis" },
    "wing-right-body": { orientation: "horizontal", phase: "follow" },
    "wing-right-heading-2": { phase: "basis" },
    "wing-right-body-2": { orientation: "horizontal", phase: "follow" },
  },
}, {
  billboardSize: "82px",
  introLines: [3, 4],
  introTarget: 3,
});

export const site = defineSite({
  rootSelector: ".label",
  roles,

  regions: {
    intro: {
      tag: "header",
      className: "label__intro text-body text-body--compact text-justify",
      area: "intro",
      tags: ["bio"],
      label: "Top Intro Paragraph",
      description: "Short biographical opening band spanning the top above the ribbon (2–4 justified lines).",
      style: `padding-block: var(--band-gap) 0; padding-inline: var(--blue-pad-x);`,
    },
    billboard: {
      tag: "div",
      className: "label__billboard text-billboard",
      tags: ["billboard"],
      profile: "display",
      mode: "line",
      trackToFill: true,
      label: "Tall Viewport — Giant Display Headline",
      description: "Giant single-line uppercase display headline shown above the ribbon on tall screens; letters stretch edge-to-edge.",
    },
    "billboard-sub": {
      tag: "div",
      className: "label__billboard-sub text-lead text-justify",
      tags: ["billboard-sub"],
      profile: "footer",
      mode: "line",
      label: "Tall Viewport — Billboard Subtitle",
      description: "Single justified line directly beneath the giant display headline on tall screens.",
    },
    "hero-ribbon": {
      tag: "div",
      className: "label__ribbon",
      tags: ["ribbon"],
      profile: "label",
      mode: "ribbon",
      ribbon: BRONNER_RIBBON,
      label: "Arched Top Ribbon",
      description: "Single curved headline following the arched Dr. Bronner's banner above the site title.",
      style: `
        display: flex;
        align-items: flex-start;
        justify-content: center;
        width: 100%;`,
    },
    name: {
      tag: "h1",
      className: "hero-banner__name text-display",
      textTag: "span",
      attributes: { id: "site-title" },
      tags: ["name"],
      profile: "display",
      mode: "line",
      label: "Site Title",
      description: "Main display title tucked beneath the arched ribbon.",
    },
    "wing-left-top": {
      tag: "div",
      className: "wing-slot wing-slot--top text-wing text-justify",
      tags: ["wing"],
      profile: "note",
      label: "Left Wing — Upper Passage (Vertical)",
      description: "Vertical justified passage in the upper half of the left wing column on wide and poster viewports.",
      style: wingSlotStyle,
    },
    "wing-left-heading": {
      tag: "h2",
      className: "wing-slot wing-slot--heading text-caption",
      tags: [],
      profile: "label",
      mode: "line",
      flexibleWidth: true,
      titleOf: "wing-left-body",
      pairedWith: "wing-left-body",
      label: "Left Wing — Lower Title",
      description: "Single-line heading supplied by the title field of whichever snippet fills the lower-left wing.",
      style: wingHeadingStyle,
    },
    "wing-left-body": {
      tag: "div",
      className: "wing-slot wing-slot--body text-wing text-justify",
      tags: ["wing"],
      profile: "note",
      pairedWith: "wing-left-heading",
      label: "Left Wing — Lower Body",
      description: "Compact justified passage paired under the left wing heading above the QR badge.",
      style: wingSlotStyle,
    },
    "shout-left": {
      tag: "aside",
      className: "label__shout text-shout",
      area: "l-shout",
      tags: ["shout"],
      profile: "shout",
      mode: "line",
      trackToFill: true,
      label: "Left Side Panel — Header Callout",
      description: "Short emphatic single-line shout above the left white side note; tracks edge-to-edge.",
      style: shoutStyle,
    },
    "note-left": {
      tag: "aside",
      className: "label__note text-note text-justify",
      area: "l-panel",
      tags: ["note"],
      profile: "note",
      label: "Left Side Panel — Vertical Note",
      description: "Vertical 6-line justified passage inside the left white side panel (spread and wider).",
      style: noteStyle,
    },
    "poetry-left": {
      tag: "aside",
      className: "label__side text-caption text-justify",
      area: "l-line",
      tags: ["poem-line"],
      profile: "rail",
      mode: "line",
      orientation: "vertical-up",
      label: "Left Vertical Rail",
      description: "Single vertical line of poetry running up the left edge of the center white box.",
      style: railStyle,
    },
    topics: {
      tag: "div",
      className: "topics text-label text-label--wide text-justify",
      tags: ["topics"],
      profile: "label",
      label: "Main Box — Upper Statement",
      description: "Bold uppercase statement or list of subjects in the upper half of the center white box (3–5 lines).",
      style: panelText,
    },
    features: {
      tag: "div",
      className: "features text-body text-justify",
      tags: ["features"],
      label: "Main Box — Lower Body",
      description: "Main justified paragraph in the lower half of the center white box.",
      style: panelText,
    },
    "poetry-right": {
      tag: "aside",
      className: "label__side text-caption text-justify",
      area: "r-line",
      tags: ["poem-line"],
      profile: "rail",
      mode: "line",
      orientation: "vertical-up",
      label: "Right Vertical Rail",
      description: "Single vertical line of poetry running up the right edge of the center white box (must be distinct from the left rail).",
      style: railStyle,
    },
    "shout-right": {
      tag: "aside",
      className: "label__shout text-shout",
      area: "r-shout",
      tags: ["shout"],
      profile: "shout",
      mode: "line",
      trackToFill: true,
      label: "Right Side Panel — Header Callout",
      description: "Short emphatic single-line shout above the right white side note (must be distinct from the left callout).",
      style: shoutStyle,
    },
    "note-right": {
      tag: "aside",
      className: "label__note text-note text-justify",
      area: "r-panel",
      tags: ["note"],
      profile: "note",
      label: "Right Side Panel — Vertical Note",
      description: "Vertical 6-line justified passage inside the right white side panel (must be distinct from the left note).",
      style: noteStyle,
    },
    "wing-right-top": {
      tag: "div",
      className: "wing-slot wing-slot--top text-wing text-justify",
      tags: ["wing"],
      profile: "note",
      label: "Right Wing — Upper Passage",
      description: "Horizontal justified passage at the top of the right wing column on wide and poster viewports.",
      style: wingSlotStyle,
    },
    "wing-right-heading": {
      tag: "h2",
      className: "wing-slot wing-slot--heading text-caption",
      tags: [],
      profile: "label",
      mode: "line",
      flexibleWidth: true,
      titleOf: "wing-right-body",
      pairedWith: "wing-right-body",
      label: "Right Wing — Middle Title",
      description: "Single-line heading supplied by the title field of whichever snippet fills the middle right wing.",
      style: wingHeadingStyle,
    },
    "wing-right-body": {
      tag: "div",
      className: "wing-slot wing-slot--body text-wing text-justify",
      tags: ["wing"],
      profile: "note",
      pairedWith: "wing-right-heading",
      label: "Right Wing — Middle Body",
      description: "Compact justified passage paired under the middle right-wing heading.",
      style: wingSlotStyle,
    },
    "wing-right-heading-2": {
      tag: "h2",
      className: "wing-slot wing-slot--heading text-caption",
      tags: [],
      profile: "label",
      mode: "line",
      flexibleWidth: true,
      titleOf: "wing-right-body-2",
      pairedWith: "wing-right-body-2",
      label: "Right Wing — Lower Title",
      description: "Single-line heading supplied by the title field of whichever snippet fills the lower right wing.",
      style: wingHeadingStyle,
    },
    "wing-right-body-2": {
      tag: "div",
      className: "wing-slot wing-slot--body text-wing text-justify",
      tags: ["wing"],
      profile: "note",
      pairedWith: "wing-right-heading-2",
      label: "Right Wing — Lower Body",
      description: "Compact justified passage paired under the lower right-wing heading.",
      style: wingSlotStyle,
    },
    "story-lead": {
      tag: "aside",
      className: "label__story-lead text-lead text-justify",
      tags: ["story-lead"],
      profile: "label",
      label: "Bottom Upper Proclamation",
      description: "Larger bold uppercase proclamation band sharing the bottom column above the excerpt on tall viewports.",
    },
    story: {
      tag: "blockquote",
      className: "label__story text-body text-body--compact text-justify",
      tags: ["excerpt"],
      label: "Bottom Main Excerpt",
      description: "Full-width justified closing passage absorbing the remaining bottom height of the label.",
    },
    footer: {
      tag: "footer",
      className: "label__footer text-label text-justify",
      area: "footer",
      tags: ["footer"],
      profile: "footer",
      mode: "line",
      label: "Bottom Footer Bar",
      description: "Single justified line anchored along the very bottom white strip of the poster.",
      style: `
        margin-inline: calc(var(--frame-x) * -1);
        padding: 4px 8px;
        background: var(--color-paper);
        color: var(--color-ink);`,
    },
  },

  columns: {
    bottom: {
      area: "story",
      className: "label__bottom",
      members: ["story-lead", "story"],
      /* Prefer ~32/68 proportions when matching snippets exist, but flex widely
         (±0.55) so sparse snippet pools still fill 100% of the bottom height. */
      shareTolerance: 0.55,
      shares: {
        "mobile-tall": { "story-lead": 0.32, story: 0.68 },
        "spread-tall": { "story-lead": 0.32, story: 0.68 },
        "wide-tall": { "story-lead": 0.32, story: 0.68 },
        "poster-tall": { "story-lead": 0.32, story: 0.68 },
      },
    },
  },

  stacks: {
    panel: {
      members: ["topics", "features"],
      basisArea: "panel",
      className: "label__stack",
    },
  },

  flows: {
    "outer-left": {
      area: "l-outer",
      className: "label__outer-stack label__outer-stack--left",
      tags: ["wing"],
      headingClassName: "wing-slot wing-slot--heading text-caption",
      headingProfile: "label",
      bodyClassName: "wing-slot wing-slot--body text-wing text-justify",
      bodyProfile: "note",
      dividerClassName: "wing-divider",
      minItems: 1,
      maxItems: 5,
      itemCounts: [1, 2, 4, 5],
      label: "Far-Left Column (Modular Stack)",
      description: "Dynamically packs 2, 4, or 5 roughly equal-sized titled wing snippets (skipping 3 to avoid fighting the 3-section inner wing) separated by dividers.",
    },
    "outer-right": {
      area: "r-outer",
      className: "label__outer-stack label__outer-stack--right",
      tags: ["wing"],
      headingClassName: "wing-slot wing-slot--heading text-caption",
      headingProfile: "label",
      bodyClassName: "wing-slot wing-slot--body text-wing text-justify",
      bodyProfile: "note",
      dividerClassName: "wing-divider",
      minItems: 1,
      maxItems: 5,
      itemCounts: [1, 2, 4, 5],
      label: "Far-Right Column (Modular Stack)",
      description: "Dynamically packs 2, 4, or 5 roughly equal-sized titled wing snippets (skipping 3 to avoid fighting the 3-section inner wing) separated by dividers.",
    },
  },

  structure: el("main", { class: "label", "aria-labelledby": "site-title" },
    regionNode("intro"),
    el("aside", { class: "hero-billboard", "data-area": "billboard" },
      regionNode("billboard"),
      regionNode("billboard-sub")),
    el("div", { class: "hero-banner", "data-area": "ribbon" },
      regionNode("hero-ribbon"),
      regionNode("name")),
    flowNode("outer-left"),
    el("aside", { class: "label__wing-stack label__wing-stack--left", "data-area": "l-wing" },
      regionNode("wing-left-top"),
      el("hr", { class: "wing-divider", "aria-hidden": "true" }),
      regionNode("wing-left-heading"),
      regionNode("wing-left-body"),
      el("div", { class: "wing-badge" }, graphicNode(WING_LEFT_QR))),
    regionNode("shout-left"),
    regionNode("note-left"),
    regionNode("poetry-left"),
    el("section", { class: "label__panel", "data-area": "panel", "aria-labelledby": "site-title" },
      el("p", { class: "panel-kicker text-label text-label--wide text-label--solid" }, siteText("makes")),
      el("nav", { class: "work-links text-title", "aria-label": "{{ site.navigationLabel }}" },
        ...["poems", "sculptures", "software"].map(key => el("a", { href: `{{ site.${key}Url }}` }, siteText(key)))),
      stackNode("panel")),
    regionNode("poetry-right"),
    regionNode("shout-right"),
    regionNode("note-right"),
    el("aside", { class: "label__wing-stack label__wing-stack--right", "data-area": "r-wing" },
      regionNode("wing-right-top"),
      el("hr", { class: "wing-divider", "aria-hidden": "true" }),
      regionNode("wing-right-heading"),
      regionNode("wing-right-body"),
      el("hr", { class: "wing-divider", "aria-hidden": "true" }),
      regionNode("wing-right-heading-2"),
      regionNode("wing-right-body-2")),
    flowNode("outer-right"),
    columnNode("bottom"),
    regionNode("footer")),

  recipes: [
    ...mobileRecipes,
    ...spreadRecipes,
    ...wideRecipes,
    ...posterRecipes,
  ],
});

export type Site = typeof site;
export type SiteRegionName = keyof typeof site.regions;
export type SiteRecipeName = (typeof site.recipes)[number]["name"];
