import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileContent, ContentError, renderPage, renderParts, ROOT } from "../scripts/compile.ts";
import { regionPool, sourceText } from "../src/collection.ts";
import type { Collection, Source } from "../src/collection.ts";
import { renderStructure } from "../scripts/page.ts";
import { regionDefinitions } from "../src/regions.ts";

const manifest = JSON.parse(readFileSync(join(ROOT, "content/manifest.json"), "utf8")) as {
  tags: Record<string, string>; regions: Record<string, { tags: string[] }>;
};
const site = JSON.parse(readFileSync(join(ROOT, "content/site.json"), "utf8")) as Record<string, string>;
// Exact-text checks compile without soft hyphens; hyphenation has its own test.
const collection: Collection = compileContent(ROOT, { demo: true, hyphenate: false });
const production: Collection = compileContent(ROOT, { hyphenate: false });
const byId = new Map([...production.sources, ...collection.sources].map(source => [source.id, source]));
const sourceById = (id: string): Source => {
  const source = byId.get(id);
  assert.ok(source, `missing source ${id}`);
  return source;
};
const destinationsOf = (source: Source) => (source.parts ?? []).flatMap(part => part.id ? [part.id] : []).sort();

interface TreeOptions {
  demo?: Record<string, string>;
  includeDemo?: boolean;
  hyphenate?: boolean;
}

/* Compile a throwaway content tree, returning the collection or the error message. */
function compileTree(files: Record<string, string>, regions = manifest.regions, { demo = {}, includeDemo = false, hyphenate = false }: TreeOptions = {}): { collection?: Collection; error?: string } {
  const directory = mkdtempSync(join(tmpdir(), "label-content-"));
  mkdirSync(join(directory, "content/sources"), { recursive: true });
  mkdirSync(join(directory, "content/demo"), { recursive: true });
  writeFileSync(join(directory, "content/manifest.json"), JSON.stringify({ site: "site.json", tags: manifest.tags, regions }));
  writeFileSync(join(directory, "content/site.json"), JSON.stringify(site));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, "content/sources", name), text);
  for (const [name, text] of Object.entries(demo)) writeFileSync(join(directory, "content/demo", name), text);
  try {
    return { collection: compileContent(directory, { demo: includeDemo, hyphenate }) };
  } catch (error) {
    if (error instanceof ContentError) return { error: error.message };
    throw error;
  }
}
const source = (tags: string, body: string) => `---\ntags: [${tags}]\n---\n${body}\n`;
const rails = { "poetry-left": { tags: ["poem-line"] }, "poetry-right": { tags: ["poem-line"] } };

test("the HTML shell and generated structure contain content keys instead of authored copy", () => {
  const shell = readFileSync(join(ROOT, "index.html"), "utf8");
  assert.ok(!shell.includes("data-fit"), "Regions are generated rather than maintained in index.html");
  assert.match(shell, /{{ page.layout }}/);
  const template = shell.replace("{{ page.layout }}", renderStructure()).replace(/<!--[\s\S]*?-->/g, "");
  for (const [, value] of template.matchAll(/>([^<]+)</g)) {
    assert.match(value!.trim(), /^(?:|{{\s*(?:site|region)\.[\w-]+\s*}})$/);
  }
  for (const [, key] of template.matchAll(/{{\s*region\.([\w-]+)\s*}}/g)) {
    assert.ok(collection.regions[key!], `Region ${key} is missing from content/manifest.json`);
  }
  assert.ok(!template.includes("data-fit-pool"), "Regions select sources by tag, not by a pool attribute");
  assert.match(template, /content="{{ site.description }}"/);
  assert.match(template, /aria-label="{{ site.navigationLabel }}"/);
  const names = [...template.matchAll(/data-fit="([\w-]+)"/g)].map(match => match[1]);
  assert.deepEqual(names.toSorted(), Object.keys(regionDefinitions).toSorted(), "Every region is generated exactly once");
  assert.deepEqual(names.toSorted(), Object.keys(collection.regions).toSorted(), "Generated regions match the content manifest");
  for (const [, name, attributes] of template.matchAll(/data-fit="([\w-]+)"([^>]*)>/g)) {
    assert.match(attributes!, /data-fit-measure="pretext"/, `${name} opts into Pretext`);
  }
});

test("every Markdown source compiles with its file name as ID and declared tags", () => {
  const stems = (folder: string) => readdirSync(join(ROOT, "content", folder)).filter(name => name.endsWith(".md")).map(name => name.slice(0, -3));
  assert.deepEqual(production.sources.map(item => item.id), stems("sources").sort());
  const identity = production.sources.filter(item => item.tags.includes("name")).map(item => item.id);
  assert.deepEqual(collection.sources.map(item => item.id), [...identity, ...stems("demo")].sort());
  for (const item of [...production.sources, ...collection.sources]) {
    assert.ok(item.tags.length, item.id);
    for (const tag of item.tags) assert.ok(tag in manifest.tags, `${item.id}: tag ${tag} is not declared`);
    assert.ok(sourceText(item).trim(), item.id);
  }
});

test("typographic characters such as thin spaces and soft hyphens survive compilation", () => {
  const { collection: compiled, error } = compileTree({
    "a.md": source("poem-line", "Peter\u2009Chinman and dis\u00adtance"),
    "b.md": source("poem-line", "Line"),
  }, rails);
  assert.equal(error, undefined);
  assert.equal(compiled?.sources[0]?.text, "Peter\u2009Chinman and dis\u00adtance");
});

test("the compiler inserts soft hyphens, within the typographic limits, and keeps authored ones", () => {
  const { collection: compiled, error } = compileTree({
    "a.md": source("excerpt", "Peter Chinman photographs strangers in public. A dis\u00adtance of 10,000 multi-year [journals]{#poems}."),
    "b.md": source("poem-line", "Line"),
    "c.md": source("poem-line", "Other"),
  }, { ...rails, story: { tags: ["excerpt"] } }, { hyphenate: true });
  assert.equal(error, undefined);
  const story = compiled?.sources[0];
  assert.ok(story);
  const text = sourceText(story);
  assert.equal(text.replaceAll("\u00ad", ""), "Peter Chinman photographs strangers in public. A distance of 10,000 multi-year journals.");
  assert.ok(text.includes("Chin\u00adman") && text.includes("pho\u00adtographs"), text);
  assert.ok(text.includes(" dis\u00adtance ") && !text.includes("tan\u00adce"), "an authored soft hyphen is the only break in its word");
  assert.ok(text.includes("Peter ") && text.includes("10,000") && text.includes("multi-year"), "short words, numbers and compounds stay whole");
  assert.equal(story.parts?.find(part => part.id === "poems")?.text, "jour\u00adnals", "destinations are hyphenated too");
  const html = renderPage(ROOT, { ...compileContent(ROOT), site });
  assert.ok(html.includes("\u00ad"), "the rendered page carries soft hyphens before JavaScript runs");
  assert.ok(!sourceText(compileTree({ "a.md": source("poem-line", "Photographs"), "b.md": source("poem-line", "Line") }, rails).collection!.sources[0]!).includes("\u00ad"), "hyphenation can be switched off");
});

test("sources that only serve single-line regions are not hyphenated", () => {
  const hyphenated = compileContent(ROOT, { demo: true });
  const lineTags = new Set(["name", "poem-line", "shout", "footer"]);
  for (const item of hyphenated.sources) {
    const text = sourceText(item);
    if (item.tags.every(tag => lineTags.has(tag))) assert.ok(!text.includes("\u00ad"), `${item.id} is set as one line`);
    else if (text.length > 120) assert.ok(text.includes("\u00ad"), `${item.id} wraps and is hyphenated`);
  }
});

test("generated Lorem sources live in content/demo, graded per pool and announcing their own ID", () => {
  const lorem = collection.sources.filter(item => item.id.startsWith("lorem-"));
  assert.ok(lorem.length >= 5, "run npm run lorem");
  assert.ok(production.sources.every(item => !item.id.startsWith("lorem-")), "the static build leaves demo sources out");
  const longest = new Map<string, number>();
  for (const item of lorem) {
    const text = sourceText(item);
    const match = /^(.+)-(\d+)$/.exec(item.id);
    assert.ok(match, `${item.id} ends with its target length`);
    const [, prefix, digits] = match;
    const target = Number(digits);
    assert.ok(text.startsWith(`${item.id.replaceAll("-", " ")}: Lorem`), item.id);
    assert.ok(target - text.length >= 0 && target - text.length <= 4, `${item.id} is ${text.length} characters`);
    assert.ok(text.length > (longest.get(prefix!) ?? 0), `${item.id} is longer than the previous ${prefix} source`);
    longest.set(prefix!, text.length);
  }
  // Short shouts use demo options; paragraphs get graded sets.
  for (const name of Object.keys(manifest.regions)) {
    const count = regionPool(collection, name).sources.filter(item => item.id.startsWith("lorem-")).length;
    if (name === "name" || name.startsWith("shout-")) assert.equal(count, 0, "short titles have no demo texts");
    else assert.ok(count >= 5, `${name} has a graded demo set`);
    assert.ok(collection.regions[name]?.default, `${name} has a default in its mode`);
  }
});

test("each mode defaults to an unused regular source before considering compact variants", () => {
  for (const mode of [production, collection]) {
    const used = new Set<string>();
    for (const [name, region] of Object.entries(manifest.regions)) {
      const pool = regionPool(mode, name);
      assert.deepEqual(mode.regions[name]?.tags, region.tags);
      const expected = pool.sources.find(item => !used.has(item.id) && !item.tags.includes("compact"))
        ?? pool.sources.find(item => !used.has(item.id));
      assert.ok(expected, `${name} has eligible sources`);
      assert.equal(pool.defaultId, expected.id, name);
      used.add(pool.defaultId);
    }
  }
  assert.notEqual(collection.regions["poetry-left"]?.default, collection.regions["poetry-right"]?.default);
  assert.deepEqual(regionPool(collection, "poetry-left").sources, regionPool(collection, "poetry-right").sources);
  assert.throws(() => regionPool(collection, "margin"), /not in content\/manifest.json/);
});

test("navigation destinations live only in the features pool and in every feature source", () => {
  for (const mode of [production, collection]) {
    for (const name of Object.keys(manifest.regions)) {
      for (const item of regionPool(mode, name).sources) {
        assert.deepEqual(destinationsOf(item), name === "features" ? ["poems", "sculptures", "software"] : [], `${name}/${item.id}`);
      }
    }
  }
});

test("the rendered page includes metadata, default passages and navigation before JavaScript", () => {
  for (const demo of [false, true]) {
    const compiled = compileContent(ROOT, { demo });
    const html = renderPage(ROOT, compiled);
    assert.ok(!html.includes("{{"), "All template slots resolve");
    assert.ok(html.includes(`<title>${site.title}</title>`));
    assert.ok(html.includes(`content="${site.description}"`));
    for (const name of ["name", "poetry-left", "poetry-right", "intro"]) {
      const chosen = compiled.sources.find(item => item.id === compiled.regions[name]!.default);
      assert.ok(chosen && html.includes(sourceText(chosen)), name);
    }
    for (const id of ["poems", "sculptures", "software"]) {
      assert.ok(html.includes(`href="#${id}"`));
      assert.equal([...html.matchAll(new RegExp(`id="${id}"`, "g"))].length, 1);
    }
    assert.equal(html.includes("Lorem"), demo, "Server-rendered copy uses the chosen mode too");
  }
});

test("Lorem-only and actual-source pools share only the authored name", () => {
  const actualIds = new Set(production.sources.map(item => item.id));
  const demoIds = new Set(collection.sources.map(item => item.id));
  assert.deepEqual(collection.sources.filter(item => actualIds.has(item.id)).map(item => item.id), ["peter-chinman"]);
  assert.ok(production.sources.every(item => !/\b(?:lorem|ipsum)\b/i.test(sourceText(item))), "Actual source mode has no placeholder passages");
  for (const name of Object.keys(manifest.regions)) {
    const pool = regionPool(collection, name);
    assert.ok(demoIds.has(pool.defaultId));
    if (name === "name") {
      assert.deepEqual(pool.sources, regionPool(production, name).sources);
    } else {
      assert.ok(pool.sources.every(item => !actualIds.has(item.id)), `${name} has no actual candidates`);
      assert.ok(pool.sources.every(item => /\b(?:lorem|amet)\b/i.test(sourceText(item))), `${name} contains Lorem Ipsum`);
    }
  }
});

test("content is escaped while the supported inline destinations remain markup", () => {
  const result = renderParts([{ text: '<script>alert("copy")</script> & ' }, { id: "poems", text: "<a>Poems</a>" }]);
  assert.ok(!result.includes("<script>"));
  assert.ok(result.includes("&lt;script&gt;"));
  assert.ok(result.includes('<span id="poems">&lt;a&gt;Poems&lt;/a&gt;</span>'));
});

test("front matter accepts block lists, quoted strings and comments, and joins soft-wrapped lines", () => {
  const { collection: compiled, error } = compileTree({
    "dusk.md": "---\n# A note for editors\ntags:\n  - poem-line\n  - excerpt # also long enough\nnote: \"Quotes: 'yes' # not a comment\"\n---\nLet them be drawn\nto one another\n",
    "muscle.md": source("poem-line", "Allow their mouths"),
    "pair.md": source("excerpt", "Twice: {{ dusk }}, {{ dusk }}."),
    "tale.md": source("excerpt", "A longer tale."),
  }, { ...rails, story: { tags: ["excerpt"] } });
  assert.equal(error, undefined);
  assert.deepEqual(compiled?.sources[0], { id: "dusk", tags: ["poem-line", "excerpt"], text: "Let them be drawn to one another" });
  assert.equal(compiled?.sources[2]?.text, "Twice: Let them be drawn to one another, Let them be drawn to one another.", "{{ id }} includes the referenced source");
  // dusk is eligible for the story too, but it is already the left rail's default.
  assert.deepEqual(compiled?.regions, {
    "poetry-left": { tags: ["poem-line"], default: "dusk" },
    "poetry-right": { tags: ["poem-line"], default: "muscle" },
    story: { tags: ["excerpt"], default: "pair" },
  });
});

test("content modes choose exclusive directories and never fall back to the other mode", () => {
  const real = {
    "name.md": source("name", "Peter Chinman"),
    "b.md": source("poem-line", "Real left line"),
    "c.md": source("poem-line", "Real right line"),
    "story.md": source("excerpt", "Real excerpt"),
  };
  const demo = {
    "a.md": source("poem-line", "Lorem left line"),
    "d.md": source("poem-line", "Lorem right line"),
    "lorem.md": source("excerpt", "Lorem excerpt"),
    "ignored-name.md": source("name", "Lorem name"),
  };
  const regions = { name: { tags: ["name"] }, ...rails, story: { tags: ["excerpt"] } };
  const dev = compileTree(real, regions, { demo, includeDemo: true });
  assert.equal(dev.error, undefined);
  assert.deepEqual(dev.collection?.regions, {
    name: { tags: ["name"], default: "name" },
    "poetry-left": { tags: ["poem-line"], default: "a" },
    "poetry-right": { tags: ["poem-line"], default: "d" },
    story: { tags: ["excerpt"], default: "lorem" },
  });
  assert.deepEqual(dev.collection?.sources.map(item => item.id), ["a", "d", "lorem", "name"]);
  const actual = compileTree(real, regions, { demo });
  assert.equal(actual.error, undefined);
  assert.deepEqual(actual.collection?.sources.map(item => item.id), ["b", "c", "name", "story"]);
  assert.match(compileTree(real, rails, { demo: { "a.md": demo["a.md"]! }, includeDemo: true }).error ?? "", /poetry-right needs an eligible source/);
  assert.match(compileTree(real, rails, { includeDemo: true }).error ?? "", /no source is tagged poem-line/);
  assert.match(compileTree({ ...real, "c.md": source("poem-line", "Frames {{ a }}") }, rails, { demo }).error ?? "", /c\.md: {{ a }} does not name a file/);
  assert.match(compileTree(real, rails, { demo: { ...demo, "a.md": source("poem-line", "Frames {{ b }}") }, includeDemo: true }).error ?? "", /a\.md: {{ b }} does not name a file/);
  assert.match(compileTree(real, rails, { demo: { "b.md": source("poem-line", "Shadow") }, includeDemo: true }).error ?? "", /content\/demo\/b\.md: a source named b already exists in content\/sources\/b\.md/);
});

test("compiling rejects mistakes with the file and the rule that failed", () => {
  const cases: [Record<string, string>, Record<string, { tags: string[] }>, RegExp][] = [
    [{ "a.md": source("poem-lne", "Line"), "b.md": source("poem-line", "Line") }, rails, /a\.md: unknown tag 'poem-lne'/],
    [{ "a.md": source("poem-line", "One {{ b }}"), "b.md": source("poem-line", "Two {{ a }}") }, rails, /includes itself through a -> b -> a/],
    [{ "a.md": source("poem-line", "One {{ missing }}"), "b.md": source("poem-line", "Two") }, rails, /a\.md: {{ missing }} does not name a file/],
    [{ "a.md": source("poem-line", "Only line") }, rails, /poetry-right needs an eligible source that is not already another region's default/],
    [{ "a.md": source("poem-line", "Line"), "b.md": source("poem-line", "Line") }, { ...rails, story: { tags: ["excerpt"] } }, /no source is tagged excerpt for region story/],
    [{ "a.md": source("poem-line", "First\n\nSecond"), "b.md": source("poem-line", "Line") }, rails, /a\.md: a source is one paragraph/],
    [{ "a.md": "---\nid: custom\ntags: [poem-line]\n---\nLine\n", "b.md": source("poem-line", "Line") }, rails, /a\.md: the file name is the source ID/],
    [{ "a.md": "---\ntags: [poem-line\n---\nLine\n", "b.md": source("poem-line", "Line") }, rails, /a\.md: front matter is not valid YAML/],
    [{ "a.md": "---\ntags: [poem-line, 7]\n---\nLine\n", "b.md": source("poem-line", "Line") }, rails, /a\.md: tags are lowercase names/],
    [{ "a.md": "---\nnote: x\n---\nLine\n", "b.md": source("poem-line", "Line") }, rails, /a\.md: add tags to the front matter/],
    [{ "a.md": "Line without front matter\n", "b.md": source("poem-line", "Line") }, rails, /a\.md: start with a front matter block/],
    [{ "a.md": source("poem-line", "Line"), "b.md": source("poem-line", "[Line]{#poems}") }, rails, /must carry the same in-page destinations \(a: none; b: poems\)/],
    [{ "a.md": source("poem-line", "Line"), "b.md": source("poem-line", "Half ]{#poems}") }, rails, /b\.md: unresolved markup near/],
    [{ "A Line.md": source("poem-line", "Line"), "b.md": source("poem-line", "Line") }, rails, /A Line\.md: name source files with lowercase/],
  ];
  for (const [files, regions, expected] of cases) {
    const { error } = compileTree(files, regions);
    assert.match(error ?? "(compiled without error)", expected);
  }
});
