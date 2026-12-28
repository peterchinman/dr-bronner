import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../scripts/compile.ts";
import { renderRegionsCSS } from "../scripts/regions-css.ts";
import { pageStructure, renderStructure } from "../scripts/page.ts";
import type { PageNode } from "../scripts/page.ts";
import {
  bandFollowerAreas,
  bandFollowerRegions,
  defineSite,
  el,
  fill,
  fixed,
  fr,
  graphicNode,
  intrinsic,
  recipeAreas,
  recipeMedia,
  regionNode,
  regionPhase,
  renderSiteCSS,
  renderSiteHTML,
  visibleRegions,
} from "../src/layout-spec.ts";
import { columnDefinitions, regionList, singleLineRegions, stackDefinitions, stackList } from "../src/regions.ts";
import { recipeForViewport, recipeForWidth, recipeNames, recipes } from "../src/recipes.ts";
import { site } from "../src/site.ts";
import { fitProfiles } from "../src/fit-rules.ts";

const manifest = JSON.parse(readFileSync(join(ROOT, "content/manifest.json"), "utf8")) as { tags: Record<string, string> };
const css = renderRegionsCSS();

/** Each top-level @media block of a stylesheet, by its condition. */
function mediaBlocks(sheet: string): Map<string, string> {
  const blocks = new Map<string, string>();
  for (const match of sheet.matchAll(/@media\s+([^{]+)\{/g)) {
    let depth = 1;
    let index = match.index + match[0].length;
    while (depth && index < sheet.length) {
      if (sheet[index] === "{") depth++;
      else if (sheet[index] === "}") depth--;
      index++;
    }
    blocks.set(match[1]!.trim(), sheet.slice(match.index + match[0].length, index - 1));
  }
  return blocks;
}

function* regionsIn(node: PageNode): Generator<string> {
  if ("region" in node) yield node.region;
  else if ("stack" in node) yield* stackDefinitions[node.stack as keyof typeof stackDefinitions].members;
  else if ("column" in node) {
    const col = (columnDefinitions as Record<string, { members: readonly string[] }>)[node.column];
    if (col) yield* col.members;
  } else if ("children" in node) for (const child of node.children) yield* regionsIn(child);
}

function* stacksIn(node: PageNode): Generator<string> {
  if ("stack" in node) yield node.stack;
  else if ("children" in node) for (const child of node.children) yield* stacksIn(child);
}

test("every region is placed in the page structure exactly once", () => {
  const placed = [...regionsIn(pageStructure)];
  assert.deepEqual(placed.toSorted(), regionList.map(([name]) => name).toSorted());
});

test("every region draws on declared tags (or pairs via titleOf) and names a known profile", () => {
  for (const [name, definition] of regionList) {
    if (definition.titleOf) {
      assert.ok(regionList.some(([r]) => r === definition.titleOf), `${name}: titleOf ${definition.titleOf} exists`);
      assert.equal(definition.tags.length, 0, `${name}: titleOf heading carries no independent tags`);
    } else {
      assert.ok(definition.tags.length, `${name} has tags`);
      for (const tag of definition.tags) assert.ok(tag in manifest.tags, `${name}: tag ${tag} is declared in content/manifest.json`);
    }
    assert.ok(!definition.profile || definition.profile in fitProfiles, `${name}: profile ${definition.profile}`);
  }
  assert.ok(singleLineRegions.has("footer") && singleLineRegions.has("hero-ribbon") && !singleLineRegions.has("story"));
});

test("recipes are ordered with mutually-exclusive 2D width x height media queries and exact lookup", () => {
  assert.deepEqual(recipeNames, [
    "mobile", "mobile-tall",
    "spread", "spread-tall",
    "wide", "wide-tall",
    "poster", "poster-tall",
  ]);
  assert.equal(recipes.mobile.media, "(width < 640px) and (height < 1020px)");
  assert.equal(recipes["mobile-tall"].media, "(width < 640px) and (height >= 1020px)");
  assert.equal(recipes.spread.media, "(width >= 640px) and (width < 900px) and (height < 1020px)");
  assert.equal(recipes["spread-tall"].media, "(width >= 640px) and (width < 900px) and (height >= 1020px)");
  assert.equal(recipes.wide.media, "(width >= 900px) and (width < 1180px) and (height < 1020px)");
  assert.equal(recipes["wide-tall"].media, "(width >= 900px) and (width < 1180px) and (height >= 1020px)");
  assert.equal(recipes.poster.media, "(width >= 1180px) and (height < 1020px)");
  assert.equal(recipes["poster-tall"].media, "(width >= 1180px) and (height >= 1020px)");
  assert.equal(recipeForWidth(393), "mobile");
  assert.equal(recipeForWidth(640), "spread");
  assert.equal(recipeForWidth(900), "wide");
  assert.equal(recipeForWidth(1180), "poster");
  assert.equal(recipeForViewport(440, 956), "mobile");
  assert.equal(recipeForViewport(430, 1020), "mobile-tall");
  assert.equal(recipeForViewport(757, 1200), "spread-tall");
  assert.equal(recipeForViewport(1024, 1040), "wide-tall");
  assert.equal(recipeForViewport(1920, 1080), "poster-tall");
  assert.equal(recipeForViewport(1440, 900), "poster");
});

test("regions.css generates all four recipes, grid areas, inferred visibility, and band-follower containment", () => {
  const blocks = mediaBlocks(css);
  for (const recipe of site.recipes) {
    const media = recipes[recipe.name].media;
    const block = blocks.get(media);
    assert.ok(block, `regions.css has a @media block for ${recipe.name} (${media})`);
    assert.match(block, new RegExp(`--layout-name: ${recipe.name};`));
    assert.match(block, new RegExp(`--text-reference-width: ${recipe.reference.width};`));
    assert.match(block, new RegExp(`--text-reference-height: ${recipe.reference.height};`));
    assert.ok(block.includes("grid-template-columns:"), `${recipe.name} declares columns`);
    assert.ok(block.includes("grid-template-areas:"), `${recipe.name} declares areas`);
    assert.ok(!block.includes("--panel-height"), `${recipe.name} does not hardcode --panel-height`);

    const visible = visibleRegions(site, recipe.name);
    assert.ok(visible.has("intro"), `${recipe.name} always shows intro above the ribbon`);
    assert.ok(visible.has("hero-ribbon"), `${recipe.name} always shows the arched SVG ribbon`);
    assert.ok(visible.has("name"), `${recipe.name} always shows the title under the ribbon arch`);
    const isTall = recipe.name.endsWith("-tall");
    assert.equal(visible.has("billboard"), isTall, `${recipe.name} shows billboard iff tall`);
    assert.equal(visible.has("billboard-sub"), isTall, `${recipe.name} shows billboard-sub iff tall`);
    assert.equal(visible.has("story-lead"), isTall, `${recipe.name} shows story-lead iff tall`);
    for (const [name] of regionList) {
      const hidden = block.includes(`[data-fit="${name}"] { display: none; }`);
      assert.equal(hidden, !visible.has(name), `${name} is ${visible.has(name) ? "shown" : "hidden"} in ${recipe.name}`);
    }

    const followers = bandFollowerRegions(site, recipe);
    assert.ok(followers.has("poetry-left") && followers.has("poetry-right"), `${recipe.name} treats rails as band followers`);
    for (const follower of followers) {
      if (regionPhase(site, recipe, follower) !== "follow") continue;
      assert.ok(block.includes(`[data-fit="${follower}"] { contain: size;`), `${recipe.name}: ${follower} uses contain: size so it never pushes the basis band`);
    }
    const followerAreas = bandFollowerAreas(site, recipe);
    if (recipe.name.startsWith("wide") || recipe.name.startsWith("poster")) {
      assert.ok(followerAreas.has("l-wing") && followerAreas.has("r-wing"), `${recipe.name} treats wing containers as band followers`);
      assert.ok(block.includes(`[data-area="l-wing"] { contain: size;`), `${recipe.name} contains l-wing container`);
      assert.ok(block.includes(`[data-area="r-wing"] { contain: size;`), `${recipe.name} contains r-wing container`);
    }
    if (recipe.name.startsWith("poster")) {
      assert.ok(followerAreas.has("l-outer") && followerAreas.has("r-outer"), `${recipe.name} treats outer broadside containers as band followers`);
    }
  }
  for (const [, definition] of regionList) {
    if (definition.area) assert.ok(css.includes(`[data-area="${definition.area}"] { grid-area: ${definition.area}; }`));
  }
});

test("topological phases place intro/billboard/ribbon/name/panel/wing-headings in basis, flanking regions in follow, and story-lead/story in remainder", () => {
  const poster = site.recipes.find(recipe => recipe.name === "poster-tall")!;
  assert.equal(regionPhase(site, poster, "intro"), "basis");
  assert.equal(regionPhase(site, poster, "billboard"), "basis");
  assert.equal(regionPhase(site, poster, "billboard-sub"), "basis");
  assert.equal(regionPhase(site, poster, "hero-ribbon"), "basis");
  assert.equal(regionPhase(site, poster, "name"), "basis");
  assert.equal(regionPhase(site, poster, "topics"), "basis");
  assert.equal(regionPhase(site, poster, "features"), "basis");
  assert.equal(regionPhase(site, poster, "wing-left-heading"), "basis");
  assert.equal(regionPhase(site, poster, "wing-right-heading"), "basis");
  assert.equal(regionPhase(site, poster, "wing-right-heading-2"), "basis");
  assert.equal(regionPhase(site, poster, "poetry-left"), "follow");
  assert.equal(regionPhase(site, poster, "note-left"), "follow");
  assert.equal(regionPhase(site, poster, "wing-left-top"), "follow");
  assert.equal(regionPhase(site, poster, "wing-left-body"), "follow");
  assert.equal(regionPhase(site, poster, "wing-right-top"), "follow");
  assert.equal(regionPhase(site, poster, "wing-right-body"), "follow");
  assert.equal(regionPhase(site, poster, "wing-right-body-2"), "follow");
  assert.equal(regionPhase(site, poster, "story-lead"), "remainder");
  assert.equal(regionPhase(site, poster, "story"), "remainder");
});

test("intrinsic stacks and dynamic flows are placed once, ribbon HTML renders an SVG textPath, and only left wing renders a QR badge", () => {
  assert.deepEqual([...stacksIn(pageStructure)].toSorted(), stackList.map(([name]) => name).toSorted());
  const html = renderStructure();
  assert.ok(html.includes('data-fit-stack="panel"'));
  assert.ok(html.includes('data-fit-flow="outer-left"') && html.includes('data-fit-flow="outer-right"'));
  assert.ok(html.includes("{{ flow.outer-left.title }}") && html.includes("{{ flow.outer-left.body }}"));
  assert.ok(html.includes('data-fit="hero-ribbon"'));
  assert.ok(html.includes('data-fit-ribbon=""'));
  assert.ok(html.includes('<textPath href="#ribbon-path-hero-ribbon"'));
  assert.ok(html.includes("{{ region.hero-ribbon }}"));
  assert.equal([...html.matchAll(/class="wing-badge__svg"/g)].length, 1, "Only left wing renders a QR badge; right wing is pure text and titles");
  assert.ok(html.includes('data-area="l-wing"') && html.includes('data-area="r-wing"'));
  assert.ok(html.includes('data-area="l-outer"') && html.includes('data-area="r-outer"'));
  const badgeHtml = renderSiteHTML(site, graphicNode({ viewBox: "0 0 10 10", shapes: [{ tag: "rect", attributes: { width: "10", height: "10" } }] }));
  assert.ok(badgeHtml.includes('<svg viewBox="0 0 10 10"'));
});

test("defineSite is site-agnostic and validates custom declarative layouts cleanly", () => {
  const custom = defineSite({
    rootSelector: ".poster",
    roles: { body: { className: "body", fontSizeVar: "--fs", leadingVar: "--lh" } },
    regions: {
      headline: { tag: "h1", className: "body", area: "head", tags: ["head"], mode: "line" },
      sidebar: { tag: "aside", className: "body", area: "side", tags: ["side"] },
      main: { tag: "article", className: "body", area: "main", tags: ["main"] },
    },
    columns: {},
    stacks: {},
    structure: el("div", { class: "poster" }, regionNode("headline"), regionNode("sidebar"), regionNode("main")),
    recipes: [
      {
        name: "narrow", minWidth: 0, reference: { width: 400, height: 800 },
        columns: [fr(1)],
        rows: [fixed("48px"), fill("200px", 200)],
        areas: [["head"], ["main"]],
      },
      {
        name: "broad", minWidth: 800, reference: { width: 1000, height: 800 },
        columns: [fixed("200px"), fr(1)],
        rows: [intrinsic("head"), fill("200px", 200)],
        areas: [["side", "head"], ["side", "main"]],
      },
    ],
  });
  assert.equal(recipeMedia(custom.recipes, 0), "(width < 800px)");
  assert.equal(recipeMedia(custom.recipes, 1), "(width >= 800px)");
  assert.deepEqual([...recipeAreas(custom.recipes[0]!)].sort(), ["head", "main"]);
  assert.ok(!visibleRegions(custom, "narrow").has("sidebar"));
  assert.ok(visibleRegions(custom, "broad").has("sidebar"));
  assert.ok(renderSiteCSS(custom).includes('[data-fit="sidebar"] { display: none; }'));
  assert.ok(renderSiteHTML(custom).includes("{{ region.sidebar }}"));
});
