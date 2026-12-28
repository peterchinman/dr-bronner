import test from "node:test";
import assert from "node:assert/strict";
import {
  auditViewportsForSpec,
  defineSite,
  describeSiteCatalog,
  el,
  fill,
  fixed,
  fr,
  inferPairedModules,
  intrinsic,
  regionNode,
} from "../src/layout-spec.ts";
import {
  evaluateDraft,
  evaluateSnippetAcrossSite,
  extractSnapshotFromRegion,
  runSiteAudit,
  snapshotToFitInput,
  suggestSourcesForPoolBuckets,
} from "../src/audit.ts";
import type { FlowGeometrySnapshot, RegionGeometrySnapshot } from "../src/audit.ts";
import type { Collection } from "../src/collection.ts";
import { fitProfiles } from "../src/fit-rules.ts";
import type { FitInput } from "../src/fit-search.ts";
import { recipeForViewport } from "../src/recipes.ts";
import { site } from "../src/site.ts";
import { syntheticMeasurer } from "./support/synthetic-measurer.ts";

/* In syntheticMeasurer, at 10px a letter is 5px and a space is 2.5px;
   nine 4-letter words ("aaaa") fill a 200px line (9*20 + 8*2.5 = 200px),
   and a line is 12px tall at baseLeading = 1.2. */
const words = (count: number, word = "aaaa"): string => Array.from({ length: count }, () => word).join(" ");

const SYNTHETIC_STYLE = {
  fontStyle: "normal",
  fontWeight: "400",
  fontFamily: "synthetic",
  textTransform: "none",
} as const;

function makeSnapshot(overrides: Partial<RegionGeometrySnapshot> & {
  region: string;
  tags: readonly string[];
}): RegionGeometrySnapshot {
  return {
    recipe: "mobile",
    viewport: [393, 852],
    area: overrides.region,
    mode: "block",
    flexibleWidth: false,
    trackToFill: false,
    style: SYNTHETIC_STYLE,
    size: 10,
    baseTracking: 0,
    baseLeading: 1.2,
    inline: 200,
    block: 48,
    lineBounds: null,
    optimizeBreaks: true,
    language: "en",
    profileName: "body",
    ...overrides,
  };
}

test("describeSiteCatalog, inferPairedModules, and auditViewportsForSpec introspect src/site.ts accurately", () => {
  const catalog = describeSiteCatalog(site);
  assert.equal(catalog.regions.length, Object.keys(site.regions).length);
  for (const region of catalog.regions) {
    assert.ok(region.label.length > 0, `${region.name} has a plain-English label`);
    assert.ok(region.description.length > 0, `${region.name} has an author description`);
    assert.ok(region.recipes.length > 0, `${region.name} is active in at least one recipe`);
  }

  const features = catalog.regions.find(r => r.name === "features");
  assert.equal(features?.requiredDestinations, undefined, "features body does not require in-page destinations from work-links");

  const pairs = inferPairedModules(site);
  assert.deepEqual(
    pairs.map(p => `${p.containerArea}:${p.heading}->${p.body}`),
    [
      "l-wing:wing-left-heading->wing-left-body",
      "r-wing:wing-right-heading->wing-right-body",
      "r-wing:wing-right-heading-2->wing-right-body-2",
    ],
  );

  assert.deepEqual(
    catalog.flows.map(f => `${f.area}:${f.name}[${f.minItems}-${f.maxItems}]`),
    ["l-outer:outer-left[1-5]", "r-outer:outer-right[1-5]"],
  );

  const poolByTag = new Map(catalog.pools.map(p => [p.tag, p]));
  assert.equal(poolByTag.has("wing-heading"), false, "wing headings are coupled via titleOf rather than a separate tag pool");
  assert.equal(poolByTag.has("wing-body"), false, "wing-body is unified into the single wing tag");
  assert.equal(poolByTag.get("wing")?.requiresTitle, "some");
  assert.equal(poolByTag.get("wing")?.pairedHeadingRegions.length, 3);
  assert.equal(poolByTag.get("poem-line")?.maxSimultaneous, 2);
  assert.equal(poolByTag.get("shout")?.maxSimultaneous, 2);
  assert.equal(poolByTag.get("note")?.maxSimultaneous, 2);
  assert.equal(poolByTag.get("wing")?.maxSimultaneous, 7);

  const viewports = auditViewportsForSpec(site);
  assert.ok(viewports.length >= 40 && viewports.length <= 56, `expected 40..56 full-corner viewports, got ${viewports.length}`);
  const coveredRecipes = new Set(viewports.map(v => v.recipe));
  for (const recipe of site.recipes) {
    assert.ok(coveredRecipes.has(recipe.name), `auditViewportsForSpec covers ${recipe.name}`);
    const recipeVps = viewports.filter(v => v.recipe === recipe.name);
    assert.ok(recipeVps.some(v => v.label.includes("(narrow-tall)")), `${recipe.name} includes narrow-tall corner`);
    assert.ok(recipeVps.some(v => v.label.includes("(wide-short)")), `${recipe.name} includes wide-short corner`);
  }
  for (const vp of viewports) {
    assert.equal(
      recipeForViewport(vp.width, vp.height),
      vp.recipe,
      `viewport ${vp.label} (${vp.width}×${vp.height}) must match recipe ${vp.recipe}`,
    );
  }
});

test("introspection adapts automatically when a custom SiteSpec splits an outer wing into 2 stacked modules", () => {
  const custom = defineSite({
    rootSelector: ".custom-poster",
    roles: { body: { className: "body", fontSizeVar: "--fs", leadingVar: "--lh" } },
    regions: {
      "outer-title-1": { tag: "h2", className: "h", tags: ["col-title"], mode: "line", flexibleWidth: true },
      "outer-body-1": { tag: "div", className: "b", tags: ["col-body"] },
      "outer-title-2": { tag: "h2", className: "h", tags: ["col-title"], mode: "line", flexibleWidth: true },
      "outer-body-2": { tag: "div", className: "b", tags: ["col-body"] },
      main: { tag: "article", className: "m", area: "main", tags: ["main"], label: "Center Story" },
    },
    columns: {},
    stacks: {},
    structure: el(
      "main",
      { class: "custom-poster" },
      el(
        "aside",
        { "data-area": "l-outer" },
        regionNode("outer-title-1"),
        regionNode("outer-body-1"),
        el("hr", {}),
        regionNode("outer-title-2"),
        regionNode("outer-body-2"),
      ),
      regionNode("main"),
    ),
    recipes: [
      {
        name: "compact",
        minWidth: 0,
        reference: { width: 420, height: 800 },
        columns: [fr(1)],
        rows: [fill("200px", 200)],
        areas: [["main"]],
      },
      {
        name: "expanded",
        minWidth: 960,
        reference: { width: 1200, height: 840 },
        columns: [fixed("220px"), fr(1)],
        rows: [fill("200px", 200)],
        areas: [["l-outer", "main"]],
      },
    ],
  });

  const pairs = inferPairedModules(custom);
  assert.deepEqual(pairs, [
    { containerArea: "l-outer", heading: "outer-title-1", body: "outer-body-1" },
    { containerArea: "l-outer", heading: "outer-title-2", body: "outer-body-2" },
  ]);

  const catalog = describeSiteCatalog(custom);
  const title1 = catalog.regions.find(r => r.name === "outer-title-1");
  assert.equal(title1?.label, "Outer Title 1");
  assert.equal(title1?.pairedWith, "outer-body-1");
  assert.deepEqual(title1?.recipes, ["expanded"]);
  assert.equal(catalog.regions.find(r => r.name === "main")?.label, "Center Story");

  const titlePool = catalog.pools.find(p => p.tag === "col-title");
  assert.equal(titlePool?.maxSimultaneous, 2);
  assert.equal(titlePool?.maxSimultaneousRecipe, "expanded");
  assert.equal(titlePool?.flexibleWidth, true);

  const viewports = auditViewportsForSpec(custom);
  assert.ok(viewports.some(v => v.recipe === "compact" && v.width < 960));
  assert.ok(viewports.some(v => v.recipe === "expanded" && v.width >= 960));
});

test("runSiteAudit enforces simultaneous distinct source multiplicity across sibling slots", () => {
  const measurer = syntheticMeasurer();
  const railLeft = makeSnapshot({
    region: "poetry-left",
    area: "l-line",
    tags: ["poem-line"],
    mode: "line",
    profileName: "rail",
    inline: 200,
    block: 24,
    optimizeBreaks: true,
  });
  const railRight = makeSnapshot({
    region: "poetry-right",
    area: "r-line",
    tags: ["poem-line"],
    mode: "line",
    profileName: "rail",
    inline: 200,
    block: 24,
    optimizeBreaks: true,
  });

  // Only 1 authored source exists for 2 simultaneous rails.
  const oneSourceCollection: Collection = {
    regions: {
      "poetry-left": { tags: ["poem-line"], default: "rail-1" },
      "poetry-right": { tags: ["poem-line"], default: "rail-1" },
    },
    sources: [{ id: "rail-1", tags: ["poem-line"], text: words(9) }],
  };

  const report1 = runSiteAudit(site, [railLeft, railRight], oneSourceCollection, measurer);
  assert.equal(report1.totalSlots, 2);
  assert.equal(report1.coveredSlots, 1);
  assert.equal(report1.slots[0]?.status, "covered");
  assert.equal(report1.slots[0]?.assignedSourceId, "rail-1");
  assert.equal(report1.slots[1]?.status, "no-fit");
  assert.equal(report1.slots[1]?.assignedSourceId, null);

  const railPool1 = report1.pools.find(p => p.tag === "poem-line")!;
  assert.equal(railPool1.buckets.length, 1);
  assert.equal(railPool1.buckets[0]?.neededCount, 2);
  assert.equal(railPool1.buckets[0]?.coveredCount, 1);
  assert.equal(railPool1.buckets[0]?.outstandingCount, 1);

  // Add a 2nd distinct source: both rails are now covered cleanly.
  const twoSourceCollection: Collection = {
    ...oneSourceCollection,
    sources: [
      { id: "rail-1", tags: ["poem-line"], text: words(9) },
      { id: "rail-2", tags: ["poem-line"], text: words(9, "bbbb") },
    ],
  };
  const report2 = runSiteAudit(site, [railLeft, railRight], twoSourceCollection, measurer);
  assert.equal(report2.coveredSlots, 2);
  assert.notEqual(report2.slots[0]?.assignedSourceId, report2.slots[1]?.assignedSourceId);
  const railPool2 = report2.pools.find(p => p.tag === "poem-line")!;
  assert.equal(railPool2.buckets.length, 0);
});

test("runSiteAudit treats flexibleWidth single-line headings as covered at any valid width and flags only overflow/missing distinct sources", () => {
  const measurer = syntheticMeasurer();
  const flexSite = defineSite({
    rootSelector: ".flex-test",
    roles: { label: { className: "label", fontSizeVar: "--fs", leadingVar: "--lh" } },
    regions: {
      "col-h1": { tag: "h2", className: "h", area: "a", tags: ["col-heading"], mode: "line", flexibleWidth: true, profile: "label" },
      "col-h2": { tag: "h2", className: "h", area: "b", tags: ["col-heading"], mode: "line", flexibleWidth: true, profile: "label" },
    },
    columns: {},
    stacks: {},
    structure: el("main", { class: "flex-test" }, regionNode("col-h1"), regionNode("col-h2")),
    recipes: [{
      name: "poster",
      minWidth: 0,
      reference: { width: 1180, height: 707 },
      columns: [fr(1), fr(1)],
      rows: [intrinsic("a")],
      areas: [["a", "b"]],
    }],
  });
  const h1 = makeSnapshot({
    recipe: "poster",
    viewport: [1180, 707],
    region: "col-h1",
    area: "a",
    tags: ["col-heading"],
    mode: "line",
    flexibleWidth: true,
    profileName: "label",
    inline: 120,
    block: 16,
    optimizeBreaks: false,
  });
  const h2 = makeSnapshot({
    recipe: "poster",
    viewport: [1180, 707],
    region: "col-h2",
    area: "b",
    tags: ["col-heading"],
    mode: "line",
    flexibleWidth: true,
    profileName: "label",
    inline: 120,
    block: 16,
    optimizeBreaks: false,
  });

  // 1 short title (~35% width -> 42.5px of 120px) + 1 overlong title (~180px > 120px).
  const collection: Collection = {
    regions: {},
    sources: [
      { id: "short-title", tags: ["col-heading"], text: "ALL ONE" },
      { id: "too-wide-title", tags: ["col-heading"], text: "A MUCH TOO WIDE HEADING FOR THIS COLUMN" },
    ],
  };

  const report = runSiteAudit(flexSite, [h1, h2], collection, measurer);
  assert.equal(report.slots[0]?.status, "covered", "short flexible-width title is covered without underfill");
  assert.ok(report.slots[0]!.fill < 0.5, "short title fill is below 50% yet still covered");
  assert.equal(report.slots[1]?.status, "no-fit", "overflowing title cannot cover sibling heading slot");

  const headingPool = report.pools.find(p => p.tag === "col-heading")!;
  assert.equal(headingPool.buckets.length, 1);
  assert.equal(headingPool.buckets[0]?.flexibleWidth, true);
  assert.equal(headingPool.buckets[0]?.minChars, 1);
  assert.equal(headingPool.buckets[0]?.neededCount, 2);
  assert.equal(headingPool.buckets[0]?.coveredCount, 1);
  assert.equal(headingPool.buckets[0]?.outstandingCount, 1);

  // Live draft evaluation on flexibleWidth headings: short draft fits 100% of columns; long draft gets trim advice.
  const shortEval = evaluateDraft({ text: "CRAFT", tags: ["col-heading"] }, [h1, h2], report, measurer);
  assert.equal(shortEval.fillsGapCount, 1);
  assert.equal(shortEval.fitsCount, 1);
  assert.equal(shortEval.tooLongCount, 0);
  assert.match(shortEval.guidance, /100% of columns/i);

  const longEval = evaluateDraft(
    { text: "WAY TOO LONG FOR A NARROW COLUMN HEADING", tags: ["col-heading"] },
    [h1, h2],
    report,
    measurer,
  );
  assert.equal(longEval.tooLongCount, 2);
  assert.ok(longEval.slots[0]!.charDelta < 0);
  assert.match(longEval.guidance, /Trim ~\d+ chars/);
});

test("runSiteAudit detects block underfill, clusters multi-viewport gaps into LengthBuckets, and evaluateDraft gives accurate trim/expand guidance", () => {
  const measurer = syntheticMeasurer();
  // 200px wide, 4 lines = 48px (~176 chars) vs 8 lines = 96px (~356 chars).
  const storyStd = makeSnapshot({
    recipe: "mobile",
    viewport: [393, 852],
    region: "story",
    area: "story",
    tags: ["excerpt"],
    mode: "block",
    inline: 200,
    block: 48,
    optimizeBreaks: true,
  });
  const storyTall = makeSnapshot({
    recipe: "mobile-tall",
    viewport: [393, 1091],
    region: "story",
    area: "story",
    tags: ["excerpt"],
    mode: "block",
    inline: 200,
    block: 96,
    optimizeBreaks: true,
  });

  // Only a 2-line passage exists -> both viewports are underfilled!
  const collection: Collection = {
    regions: {},
    sources: [{ id: "two-lines", tags: ["excerpt"], text: words(18) }],
  };

  const report = runSiteAudit(site, [storyStd, storyTall], collection, measurer);
  assert.equal(report.coveredSlots, 0);
  assert.equal(report.slots[0]?.status, "underfilled");
  assert.equal(report.slots[0]?.lines, 2);
  assert.equal(report.slots[0]?.targetLines, 4);
  assert.equal(report.slots[1]?.status, "underfilled");
  assert.equal(report.slots[1]?.targetLines, 8);

  const excerptPool = report.pools.find(p => p.tag === "excerpt")!;
  assert.equal(excerptPool.buckets.length, 2, "4-line and 8-line gaps separate into two distinct buckets");
  assert.deepEqual(excerptPool.buckets[0]?.targetLines, [4, 4]);
  assert.deepEqual(excerptPool.buckets[1]?.targetLines, [8, 8]);

  // 4-line draft fills the standard gap cleanly and is underfilled for the 8-line tall slot.
  const fourLineEval = evaluateDraft(
    { text: words(36), tags: ["excerpt"] },
    [storyStd, storyTall],
    report,
    measurer,
  );
  assert.equal(fourLineEval.fillsGapCount, 1);
  assert.equal(fourLineEval.underfilledCount, 1);
  assert.equal(fourLineEval.bestGapBucketId, excerptPool.buckets[0]?.id);
  assert.match(fourLineEval.guidance, /Fits 1 outstanding gap/);

  // 10-line draft is too long for both slots -> negative charDelta and trim guidance.
  const tenLineEval = evaluateDraft(
    { text: words(90), tags: ["excerpt"] },
    [storyStd, storyTall],
    report,
    measurer,
  );
  assert.equal(tenLineEval.tooLongCount, 2);
  assert.ok(tenLineEval.slots.every(s => s.charDelta < 0 && s.wordDelta < 0));
  assert.match(tenLineEval.guidance, /Trim ~\d+ chars/);

  // 2-line draft is underfilled for both slots -> positive charDelta and expand guidance.
  const twoLineEval = evaluateDraft(
    { text: words(18), tags: ["excerpt"] },
    [storyStd, storyTall],
    report,
    measurer,
  );
  assert.equal(twoLineEval.underfilledCount, 2);
  assert.ok(twoLineEval.slots.every(s => s.charDelta > 0 && s.wordDelta > 0));
  assert.match(twoLineEval.guidance, /Add ~\d+ chars/);
});

test("extractSnapshotFromRegion and snapshotToFitInput round-trip cleanly and evaluateDraft strips destination markup", () => {
  const measurer = syntheticMeasurer();
  const fitInput: FitInput = {
    name: "features",
    mode: "block",
    profile: fitProfiles.body,
    style: SYNTHETIC_STYLE,
    size: 10,
    baseTracking: 0,
    baseLeading: 1.2,
    inline: 200,
    block: 72,
    lineBounds: { min: 4, max: 6 },
    optimizeBreaks: true,
    language: "en",
    sources: [],
  };
  const snap = extractSnapshotFromRegion({ name: "features" }, fitInput, {
    spec: site,
    recipe: "mobile",
    viewport: [393, 852],
  });
  assert.equal(snap.region, "features");
  assert.equal(snap.area, "panel");
  assert.deepEqual(snap.tags, ["features"]);
  assert.equal(snap.lineBounds?.preferredLines, 7);

  const rebuilt = snapshotToFitInput(snap, [{ id: "f1", text: words(36) }]);
  assert.equal(rebuilt.name, "features");
  assert.equal(rebuilt.sources.length, 1);

  const emptyCollection: Collection = { regions: {}, sources: [] };
  const audit = runSiteAudit(site, [snap], emptyCollection, measurer);
  assert.equal(audit.slots[0]?.status, "no-fit");

  // Destination markup `[aaaa]{#poems}` should measure as 4 chars ("aaaa"), not 15 chars.
  const draftWithMarkup = `${words(33)} [aaaa]{#poems} [aaaa]{#sculptures} [aaaa]{#software}`;
  const evalResult = evaluateDraft(
    { text: draftWithMarkup, tags: ["features"], destinations: ["poems", "sculptures", "software"] },
    [snap],
    audit,
    measurer,
  );
  assert.equal(evalResult.chars, words(36).length);
  assert.equal(evalResult.fillsGapCount, 1);
  assert.equal(evalResult.slots[0]?.lines, 4);
});

test("buildPoolBuckets uses exact non-chaining interval piercing so distinct single-line widths never collapse into one bucket", () => {
  const measurer = syntheticMeasurer();
  // Four progressive widths (150px, 210px, 275px, 345px) at size 10 (~5px/char -> ~30, 42, 55, 69 chars).
  // No single text can cover all four; chain-merging must NOT collapse them into 1 bucket.
  const snapshots = [
    makeSnapshot({ recipe: "mobile-tall", viewport: [360, 960], region: "billboard-sub", area: "billboard", tags: ["billboard-sub"], mode: "line", inline: 150, block: 12, optimizeBreaks: true, profileName: "footer" }),
    makeSnapshot({ recipe: "mobile-tall", viewport: [500, 1080], region: "billboard-sub", area: "billboard", tags: ["billboard-sub"], mode: "line", inline: 210, block: 12, optimizeBreaks: true, profileName: "footer" }),
    makeSnapshot({ recipe: "wide-tall", viewport: [1024, 1080], region: "billboard-sub", area: "billboard", tags: ["billboard-sub"], mode: "line", inline: 275, block: 12, optimizeBreaks: true, profileName: "footer" }),
    makeSnapshot({ recipe: "spread-tall", viewport: [860, 1240], region: "billboard-sub", area: "billboard", tags: ["billboard-sub"], mode: "line", inline: 345, block: 12, optimizeBreaks: true, profileName: "footer" }),
  ];
  const emptyCollection: Collection = { regions: {}, sources: [] };
  const report = runSiteAudit(site, snapshots, emptyCollection, measurer);
  const pool = report.pools.find(p => p.tag === "billboard-sub")!;
  assert.equal(pool.buckets.length, 4, `expected 4 separate width buckets, got ${pool.buckets.length}: ${JSON.stringify(pool.buckets.map(b => [b.minChars, b.maxChars]))}`);
  // Every bucket's [minChars, maxChars] must be strictly inside each of its member slots' feasible intervals.
  for (const bucket of pool.buckets) {
    assert.ok(bucket.minChars <= bucket.maxChars);
    assert.equal(bucket.outstandingCount, 1);
  }
});

test("evaluateSnippetAcrossSite discovers matching sections across all pools and flags missing links or titles", () => {
  const measurer = syntheticMeasurer();
  const snapshots = [
    makeSnapshot({ recipe: "mobile", viewport: [393, 852], region: "hero-ribbon", area: "ribbon", tags: ["ribbon"], mode: "ribbon", inline: 150, block: 36, optimizeBreaks: false, profileName: "label" }),
    makeSnapshot({ recipe: "mobile", viewport: [393, 852], region: "footer", area: "footer", tags: ["footer"], mode: "line", inline: 150, block: 12, optimizeBreaks: true, profileName: "footer" }),
    makeSnapshot({ recipe: "mobile", viewport: [393, 852], region: "features", area: "panel", tags: ["features"], mode: "block", inline: 200, block: 48, lineBounds: { min: 4, max: 6 }, optimizeBreaks: true, profileName: "body" }),
    makeSnapshot({ recipe: "wide", viewport: [1024, 832], region: "wing-left-heading", area: "l-wing", tags: [], mode: "line", flexibleWidth: true, inline: 100, block: 12, optimizeBreaks: false, profileName: "label" }),
    makeSnapshot({ recipe: "wide", viewport: [1024, 832], region: "wing-left-body", area: "l-wing", tags: ["wing"], mode: "block", inline: 200, block: 48, optimizeBreaks: true, profileName: "note" }),
  ];
  const emptyCollection: Collection = { regions: {}, sources: [] };
  const audit = runSiteAudit(site, snapshots, emptyCollection, measurer);

  // A 30-char single line (~150px at 5px/char) should fill ribbon AND footer, and NOT require links in features.
  const lineText = "aaaa aaaa aaaa aaaa aaaa aaaaa"; // 30 chars, 5 spaces
  const evalAll = evaluateSnippetAcrossSite(
    { text: lineText, allowedTags: ["ribbon", "footer"] },
    site,
    snapshots,
    audit,
    measurer,
  );
  const ribbonMatch = evalAll.matches.find(m => m.tag === "ribbon")!;
  const footerMatch = evalAll.matches.find(m => m.tag === "footer")!;
  const featuresMatch = evalAll.matches.find(m => m.tag === "features")!;

  assert.equal(ribbonMatch.status, "fills-gaps");
  assert.equal(ribbonMatch.allowed, true);
  assert.equal(footerMatch.status, "fills-gaps");
  assert.equal(footerMatch.allowed, true);
  assert.notEqual(featuresMatch.status, "needs-links");
  assert.deepEqual(featuresMatch.missingDestinations, []);
  assert.ok(evalAll.recommendedTags.includes("ribbon") && evalAll.recommendedTags.includes("footer"));
  assert.equal(evalAll.allowedFillsGapCount, 2, "counts gaps across currently allowed tags only");

  // A 4-line paragraph fits `features` directly without needing destination markup, and for `wing-left-body` reports `needs-title` until given a fitting title!
  const bodyText = words(36);
  const withoutTitle = evaluateSnippetAcrossSite({ text: bodyText }, site, snapshots, audit, measurer);
  assert.equal(withoutTitle.matches.find(m => m.tag === "features")?.status, "fills-gaps");
  assert.equal(withoutTitle.matches.find(m => m.tag === "wing")?.status, "needs-title");

  const withShortTitle = evaluateSnippetAcrossSite({ text: bodyText, title: "Short Title!" }, site, snapshots, audit, measurer);
  assert.equal(withShortTitle.matches.find(m => m.tag === "wing")?.status, "fills-gaps");

  // A title wider than the 100px heading column (>20 chars at 5px/char) must NOT fill the gap.
  const withWideTitle = evaluateSnippetAcrossSite({ text: bodyText, title: "This Title Is Much Too Wide For Column" }, site, snapshots, audit, measurer);
  assert.notEqual(withWideTitle.matches.find(m => m.tag === "wing")?.status, "fills-gaps");
});

test("runSiteAudit packs dynamic FlowGeometrySnapshots across multiple titled wing items and credits every packed source", () => {
  const measurer = syntheticMeasurer();
  const flowSnap: FlowGeometrySnapshot = {
    flow: "outer-left",
    recipe: "poster",
    viewport: [1280, 832],
    area: "l-outer",
    tags: ["wing"],
    minItems: 1,
    maxItems: 5,
    inline: 200,
    block: 162, // 2 items: 2*12 + 1 + 4*4 = 41 overhead + 10 lines * 12 = 120 -> 161px (~99% fill)
    gap: 4,
    dividerHeight: 1,
    heading: { style: SYNTHETIC_STYLE, size: 10, baseTracking: 0, baseLeading: 1.2, profile: fitProfiles.label, language: "en", outerHeight: 12 },
    body: { style: SYNTHETIC_STYLE, size: 10, baseTracking: 0, baseLeading: 1.2, profile: fitProfiles.note, optimizeBreaks: true, language: "en", outerEdges: 0 },
  };
  const collection: Collection = {
    regions: {},
    sources: [
      { id: "m1", title: "ONE", tags: ["wing"], text: words(45, "aaaa") }, // 5 lines
      { id: "m2", title: "TWO", tags: ["wing"], text: words(45, "bbbb") }, // 5 lines
    ],
  };

  const report = runSiteAudit(site, [], collection, measurer, [flowSnap]);
  assert.equal(report.totalSlots, 1);
  assert.equal(report.coveredSlots, 1);
  assert.equal(report.slots[0]?.snapshot.region, "outer-left");
  assert.deepEqual(report.slots[0]?.assignedSourceIds?.toSorted(), ["m1", "m2"]);
  const wingPool = report.pools.find(p => p.tag === "wing")!;
  assert.equal(wingPool.buckets.length, 0);
  assert.equal(wingPool.existingSources.find(s => s.id === "m1")?.usedInSlots, 1);
  assert.equal(wingPool.existingSources.find(s => s.id === "m2")?.usedInSlots, 1);
});

test("runSiteAudit enforces version-group exclusion within a viewport while allowing different versions across viewports", () => {
  const measurer = syntheticMeasurer();
  // Same viewport sibling rails (poetry-left + poetry-right) AND a second viewport (spread 757x808) with a wider rail.
  const snapshots = [
    makeSnapshot({ recipe: "mobile", viewport: [393, 852], region: "poetry-left", area: "l-line", tags: ["poem-line"], mode: "line", inline: 150, block: 12, optimizeBreaks: true, profileName: "rail" }),
    makeSnapshot({ recipe: "mobile", viewport: [393, 852], region: "poetry-right", area: "r-line", tags: ["poem-line"], mode: "line", inline: 150, block: 12, optimizeBreaks: true, profileName: "rail" }),
    makeSnapshot({ recipe: "spread", viewport: [757, 808], region: "poetry-left", area: "l-line", tags: ["poem-line"], mode: "line", inline: 220, block: 12, optimizeBreaks: true, profileName: "rail" }),
  ];
  // Two versions of the SAME poem ("rain" and "rain-long") — one fits 150px, one fits 220px.
  const collection: Collection = {
    regions: {},
    sources: [
      { id: "rain", tags: ["poem-line"], text: "aaaa aaaa aaaa aaaa aaaa aaaaa" },                // ~150px
      { id: "rain-alt", group: "rain", tags: ["poem-line"], text: "aaaa aaaa aaaa aaaa aaaa aaaa!" }, // ~150px, same group!
      { id: "rain-long", group: "rain", tags: ["poem-line"], text: "aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa" }, // ~220px, same group!
    ],
  };

  const report = runSiteAudit(site, snapshots, collection, measurer);
  // At 393x852, poetry-left takes one version of group "rain", and poetry-right MUST NOT take the other!
  assert.equal(report.slots[0]?.status, "covered");
  assert.equal(report.slots[0]?.assignedSourceGroup, "rain");
  assert.equal(report.slots[1]?.status, "no-fit", "sibling slot cannot reuse a second version from the same group");
  // At 757x808 (a different viewport), `rain-long` CAN cover poetry-left cleanly!
  assert.equal(report.slots[2]?.status, "covered");
  assert.equal(report.slots[2]?.assignedSourceId, "rain-long");

  // Evaluating a new draft in group "rain" at 393x852 detects the same-viewport conflict on poetry-right!
  const draftInSameGroup = evaluateDraft(
    { text: "aaaa aaaa aaaa aaaa aaaa aaaaa", group: "rain", tags: ["poem-line"] },
    snapshots,
    report,
    measurer,
  );
  const rightSlotEval = draftInSameGroup.slots.find(s => s.region === "poetry-right")!;
  assert.equal(rightSlotEval.status, "fits", "does not falsely claim to close a sibling gap occupied by same group");
  assert.match(rightSlotEval.advice, /only 1 version displays at once/i);
});

test("suggestSourcesForPoolBuckets recommends untagged snippets that close bucket gaps while respecting group & title rules", () => {
  const measurer = syntheticMeasurer();
  const snapshots = [
    makeSnapshot({ recipe: "mobile", viewport: [393, 852], region: "hero-ribbon", area: "ribbon", tags: ["ribbon"], mode: "ribbon", inline: 150, block: 36, optimizeBreaks: false, profileName: "label" }),
    makeSnapshot({ recipe: "mobile", viewport: [393, 852], region: "footer", area: "footer", tags: ["footer"], mode: "line", inline: 150, block: 12, optimizeBreaks: true, profileName: "footer" }),
  ];
  const line = "aaaa aaaa aaaa aaaa aaaa aaaaa"; // ~150px
  const collection: Collection = {
    regions: {},
    sources: [
      { id: "already-footer", tags: ["footer"], text: line }, // covers footer at 393x852, NOT tagged ribbon!
      { id: "same-group-version", group: "already-footer", tags: ["poem-line"], text: line }, // same group as footer at 393x852!
      { id: "unused-line", tags: ["poem-line"], text: line }, // distinct group, NOT tagged ribbon!
      { id: "too-long", tags: ["excerpt"], text: words(30) },
      { id: "peter-chinman", tags: ["name"], text: line },
    ],
  };

  const audit = runSiteAudit(site, snapshots, collection, measurer);
  const ribbonPool = audit.pools.find(p => p.tag === "ribbon")!;
  assert.equal(ribbonPool.buckets.length, 1);

  const suggestions = suggestSourcesForPoolBuckets("ribbon", site, snapshots, audit, collection, measurer);
  const list = suggestions.get(ribbonPool.buckets[0]!.id) ?? [];
  assert.deepEqual(
    list.map(s => s.sourceId),
    ["unused-line"],
    "suggests only distinct-group non-name untagged snippets that can actually appear alongside footer",
  );
  assert.equal(list[0]?.closesBucketSlots, 1);
});
