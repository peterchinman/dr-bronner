# Label composition

An experimental typographic site built with HTML, CSS Grid and TypeScript.

## Run locally

Use Node.js 22.18 or later; nothing else is required:

```sh
npm install
npm run dev
```

Open **http://127.0.0.1:8000/**. Opening `index.html` through `file://` blocks the
JavaScript modules and does not render the content template. Use
`npm run dev -- --port 8081` for a different port. The dev server compiles the
content files and bundles the browser modules on every request, so refresh after
editing copy or code; no rebuild is needed. The scripts under `scripts/` are loaded
once per process, so the server restarts itself (`node --watch`) when one of them
changes.

Development uses **only Lorem Ipsum** by default, keeping Peter Chinman, Makes,
Poems, Sculptures and Software. To preview the actual texts, run
`npm run dev:sources` (equivalent to `npm run dev -- --no-demo`). Restart the server
to switch modes. Each mode supplies both the initial HTML and the fitter's entire
candidate collection, so resizing always uses the selected copy.

Everything is TypeScript. Node runs the scripts and tests directly through type
stripping, so they use only erasable syntax and explicit `.ts` import extensions.
esbuild bundles `src/main.ts` with the pinned Pretext package into
`js/main.js`: in memory for the dev server, on disk for the static build.
There is no runtime CDN dependency. `npm run typecheck` runs tsc over `src`,
`scripts` and `tests`.

For static deployment, run `npm run build` and publish **`dist/`**. It contains
rendered HTML, the compiled source collection, CSS, the bundled JavaScript with its
source map, and Pretext's MIT license beside the bundle.
The source `index.html` is a document shell; serve it through `npm run dev` locally.
`scripts/page.ts` generates the component tree from `src/regions.ts` and the
compiler fills it with the selected content mode. The complete page is rendered
before browser JavaScript runs.

## Editing copy

All authored page copy lives in **`content/`**:

- `site.json`: page title, description, navigation labels and “Makes”.
- `sources/*.md`: one source text per file. The file name is the source ID.
- `demo/*.md`: generated test texts in the same format, compiled only for development.
- `manifest.json`: the tag vocabulary. Which tags each region accepts belongs to its definition in `src/regions.ts`.

A source is a front matter block followed by one paragraph of plain text:

```markdown
---
tags: [bio]
---
Peter Chinman (b. 1990) spent 8 years writing poems for strangers in public in NYC.
He’d sit out with a sign that said “ASK ME FOR A POEM”.
```

Tags say what a text is: `bio`, `poem-line`, `excerpt` and so on. Every tag must
be declared under `tags` in `manifest.json`, so a misspelled tag is an error rather
than a text that silently never appears. Each region in `src/regions.ts` lists the
tags it accepts. A source is eligible for a region when it carries any of them, so
one text can be eligible for several regions. Soft-wrapped lines join with a space.
A blank line is an error, because a region holds one paragraph. No Markdown
formatting is rendered; the text is plain and HTML-escaped.

Two pieces of inline markup are supported. `[text]{#poems}` wraps text in an
in-page destination used by the navigation. Every source eligible for a region must
carry the same destinations, and a destination belongs to one region. `{{ excerpt-church }}`
includes another source's text in place, so a framing sentence can wrap a long passage
without duplicating it.

Front matter is YAML. Only `tags` is read; other keys are notes for editors. A file
whose front matter does not parse is reported by name.

**Hyphenation.** The compiler inserts soft hyphens into every text with the
`hyphen` package's American English patterns: words of at least six letters, never
leaving fewer than three letters on either side of a break, and never inside
numbers or hyphenated compounds. A word you mark yourself with a soft hyphen
(U+00AD, or `&shy;` pasted into the Markdown) keeps exactly your breaks and gets no
others. Sources that only serve regions set as a single line (`mode: "line"`
in `src/regions.ts`) are left alone. The limits are `hyphenationRules` in
`scripts/hyphenate.ts`. The soft hyphens reach `sources.json` and the rendered
HTML, so the page breaks long words sensibly even before JavaScript runs. An
optimally broken paragraph has none in its DOM and draws a hyphen only where a
line breaks; a passage the browser wraps keeps them, so a `copy` handler strips
them from copied text. `npm run dev -- --no-hyphenate` previews without them.

**Defaults.** The server and static build render one source per region for readers
without JavaScript: the first eligible source by ID that is not already
another region's default, assigned in the order of `src/regions.ts`, so the two poetry rails show
different lines. Rename a file to change the ordering.

`index.html` contains `{{ page.layout }}` for the generated page and
`{{ site.title }}` for a metadata string. `src/regions.ts` defines each region
in one place; see "Adding a region" below. `scripts/page.ts` composes those
regions with the identity and navigation components. Edit wording in the content
files; change region definitions or the component tree to add structure. The dev
server and static build share this generator, so the page and navigation work
without JavaScript.

`node scripts/compile.ts --sources` prints the actual-source collection; add
`--demo` for the Lorem-only collection, preserving the authored name. The dev
server serves the selected collection at `content/sources.json`, and
`npm run build` writes it into `dist/content/`. The browser loads only that file,
never the Markdown.

**Demo texts.** `content/demo/` holds Lorem Ipsum texts for exercising the layout
engine. In default development, these are the only paragraph and shout candidates;
the authored name comes from `content/sources/` and the labels from `site.json`.
`npm run dev:sources` uses only `content/sources/`. `npm run build` also uses actual
sources by default; `npm run build -- --demo` makes a Lorem-only test deployment.
Demo texts share the ID space with real ones. Text includes must stay within the
selected mode, and a missing demo pool is an error rather than a fallback to actual
copy. Both modes render their own defaults before JavaScript loads.

`npm run lorem` regenerates `content/demo/` with a graded Lorem Ipsum set for every
pool except the title: `lorem-bio`, `lorem-line`, `lorem-topics`, `lorem-features`,
`lorem-excerpt`, `lorem-footer` and `lorem-note`, each ending in its target length in characters.
The features set carries the three navigation destinations. Each generated text begins with its
own ID displayed with spaces (`lorem features 300:`), so the label can wrap. Source
IDs and file names retain their hyphens for lookup and `?fit-debug`. The
ranges live in `DEMO_SETS` in `scripts/lorem.ts`; additional short passages
live in `content/demo/`. Every text carrying a region's tags competes under the
same fitting rules, regardless of length. Demo and actual sources never mix.
Bio variants reach 980 characters, and excerpts reach 9,000. Excerpt lengths
advance by 60 characters through 3,000 and by 240 after that, providing longer
copy for wide or tall regions while keeping the pool manageable.
The two `lorem-rail-a` and `lorem-rail-b` ranges cover 30–90 characters in
four-character steps, so symmetrical rails have distinct passages at comparable
lengths. Footer options also include a `lorem-byline` range up to 360 characters
for wide measures. These are ordinary candidates with the same content tags.
Pass `--tag` with `--min`,
`--max`, `--step`, `--prefix` or `--destinations` to add one custom set instead.

## Composition layers

| File | Responsibility |
| --- | --- |
| `layout.css` | Each recipe's grid tracks, areas and dimensions. |
| `typography.css` | Authored type roles, independent of layout and fitting. |
| `content/sources/*.md` | Every source text, tagged in front matter. |
| `content/demo/*.md` | Generated test texts, compiled only for development. |
| `content/manifest.json` | The tag vocabulary. |
| `src/regions.ts` | Every region in one place: element, type role, tags, profile, mode, its own CSS, and its visibility and line bounds per recipe. |
| `src/recipes.ts` | Recipe names and the media conditions that select them. |
| `scripts/regions-css.ts` | Generates `regions.css` from the region definitions: grid areas, region rules, visibility and line bounds per recipe. |
| `scripts/page.ts` | Generates the shared component tree from reusable region definitions. |
| `scripts/compile.ts` | Compiles sources and fills the generated page for development and static builds. |
| `scripts/hyphenate.ts` | Compile-time soft hyphens with the typographic limits. |
| `scripts/dev.ts`, `scripts/build.ts`, `scripts/bundle.ts` | Dev server, static build and their shared esbuild settings. |
| `scripts/pretext-patch.ts` | Reviewed compatibility fixes for the pinned Pretext version, shared by dev and static bundles. |
| `src/collection.ts` | The compiled collection's types and tag-based region pools. |
| `src/content.ts` | Loads the compiled collection in the browser. |
| `src/text-scale.ts` | One bounded viewport scale shared by every text style. |
| `src/fit-rules.ts` | Bounded tracking, leading and word-spacing rules; aesthetic scoring at a fixed font size. |
| `src/line-breaks.ts` | Optimal (Knuth-Plass style) paragraph breaking over Pretext segment widths. |
| `src/text-measure.ts` | Cached Pretext predictions for horizontal and sideways text, paragraphs and single lines. |
| `src/fit-search.ts` | The candidate search over plain values: no DOM, unit-tested with a synthetic measurer. |
| `src/column-search.ts` | Fits the regions stacked in a column together, so their text fills the column. |
| `src/coverage.ts` | Separates unused height whole lines force from height more copy could fill, and names the copy. |
| `src/region.ts` | Regions on the page, and reading one region's geometry and type as search input. |
| `src/render.ts` | Painting a fit or a plain passage, and the final painted-overflow check. |
| `src/text-selection.ts` | Keeps a reader's selection while a paragraph's lines are re-rendered, and strips soft hyphens from copied text. |
| `src/composition.ts` | `startComposition`: fit order, resize scheduling, selection preservation and coverage reporting. |
| `src/main.ts` | The page entry: loads the collection, waits for fonts and starts the composition. |

A region uses `data-fit="name"` and contains one `[data-fit-text]` leaf. Its pool is
every source carrying one of the tags its definition accepts; the generated
`data-fit-profile` attribute selects its type rules. The rendered default
is always a candidate. Eligible sources carry the same in-page IDs, so navigation
continues to work when the chosen passage changes.

A source appears in at most one region at a time. Candidates within `GOOD_FIT_MARGIN`
score points of the best are good fits, and a visit draws one random position among
them once. Variety never costs fill: a good fit must also leave no more than
`VARIETY_FILL_SLACK` points of unused fill beyond the best, half a percent of the
box, so the draw varies copy, breaks and tracking among fits that fill alike. The
same geometry therefore shows the same passages for the rest of the visit, while
every resize chooses on fit alone: what was shown before carries no weight.
`chooseFit` takes the best unless given a pick function, which keeps tests stable.
All eligible source lengths compete together on their measured fit and spacing.
Source tags describe content; they do not create fitting priorities.

Pretext measures all candidate paragraphs and single lines in either horizontal or sideways
orientation. There are no hidden measurement probes or browser measurement
fallbacks. Unsupported typography raises an explicit adapter error; the browser
only checks the final painted result for overflow.

Font size never participates in an individual region's search. Every type role
in `typography.css`, including the name, Makes and navigation, multiplies its
authored size by the same `--text-scale`. The composition sets that multiplier
once before fitting any regions. The name has no separate fluid-size rule.

Each CSS recipe supplies `--text-reference-width` and `--text-reference-height`
as numbers in CSS pixels: currently 393×852 for mobile and 757×808 for spread.
The shared factor is the smaller of viewport width/reference width and viewport
height/reference height, clamped to `--text-scale-min` and `--text-scale-max`
in `typography.css` (currently 0.9 and 1.1). Within one recipe and those bounds, a 5% larger
viewport with the same aspect ratio makes every text style 5% larger. Changing
the aspect ratio uses the more constrained dimension. The authored font-size
ratios stay fixed across recipes, and height-only resizes also update the scale.
Rails and the footer reserve space for the globally scaled type.
The canvas follows `100svh`, without a minimum height that extends below the
viewport. Panel tracks can shrink from their preferred height on short screens,
reserving space for the intro, story and footer.

The region fitter then chooses copy, breaks, tracking and leading at exactly
the resulting CSS font size. It cannot shrink a difficult paragraph or enlarge
a short passage. A missing fit remains a source-coverage or geometry error.

## Adding a layout

A recipe is a name and a media condition in `src/recipes.ts`. `layout.css` holds
each recipe's grid: the first recipe's as its base rules, every other recipe's in an
`@media` block with the same condition. Each region states where it appears, and
with what line bounds, in its own definition. Below 640px,
the `mobile` recipe has three columns. At 640px, `spread` uses five columns with
two shouts above rotated side notes, matching Figma frame `2073:2`. The spread
fills the available width. Each side note is exactly six lines and its column
follows that width; the center takes the remaining space. Actual side-region copy
from Figma lives in `content/sources/note-*.md` and `shout-*.md`; Lorem placeholders
live in `content/demo/`.

**Line bounds.** A recipe can bound a region's line count instead of fixing its
size. The region's definition says so for that recipe:

```ts
recipes: { mobile: { lines: [3, 5] }, spread: {} },  // any count from 3 to 5 on mobile
recipes: { spread: { lines: 6 } },                  // exactly 6, and hidden on mobile
```

The generator writes these as `--fit-lines` inside each recipe's media block, and
the fitter reads `--fit-lines` from the region's computed style, so no JavaScript
breakpoint list is involved. The region is at
least the first and at most the second number of lines high. Within the range
every count is acceptable and the fitter picks by quality alone (spacing and type
adjustments), so a three-line and a five-line intro compete on looks. A
text with fewer lines than the minimum of a range underfills the region, scored as unused
fill, so a text that reaches the range wins whenever the pool has one; a text that
needs more lines than the maximum never fits. Give such a region an `auto` track:
after fitting, the fitter sets the region's block size to its lines (at least the
minimum) times its line height, plus padding; the track follows, and `1fr` tracks
take what remains. Line-bounded regions are fitted first, before
single lines and the paragraphs that fill fixed tracks, so the geometry they set is
known when the rest is fitted. A region without `--fit-lines` fills its fixed
track as before. The mobile recipe bounds the intro to three to five lines; the
spread keeps its fixed intro row and sets each note to exactly six lines. A
single-number bound is strict: a five-line passage cannot occupy a six-line slot.

**Columns.** Regions stacked in one container can share its height instead of each
filling a fixed track. The label's white panel stacks topics above features in the
`panel` column, defined in `columnDefinitions` in `src/regions.ts`:

```ts
panel: {
  members: ["topics", "features"],
  shares: {
    mobile: { topics: 0.425, features: 0.575 },
    spread: { topics: 0.375, features: 0.625 },
  },
  // shareTolerance: 0.1,   // optional; columnRules.shareTolerance (0.15) otherwise
},
```

A share is a member's designed fraction of the column's text height, which is the
column minus its gaps and its members' padding; a recipe's shares sum to 1. The
composition chooses all members' lines together so their text fills the column.
Each member is allotted its designed share plus or minus the share tolerance:
`columnRules.shareTolerance` in `src/fit-rules.ts`, `0.15`, so topics designed
at 42.5% may take from 27.5% to 57.5%. Its text never takes more than its upper
bound, nor so much that another member is left less than its lower bound. Text
shorter than its allotment leaves the difference as space. Raise the tolerance to
let content move the split further; lower it to hold the designed proportions
more tightly; a column's own `shareTolerance` overrides the default. Within the
bounds, a small `share` penalty in `scoringWeights` prefers the designed
proportions when fills are equal.

The members move their leading by one shared factor, within every member's
profile, so the column keeps one rhythm. Each member then takes the height of its
own lines, and whatever whole lines leave is shared equally above each member by
auto margins in `fitting.css`. The last member's text meets the column's foot, so
no space collects at the bottom. Before JavaScript runs, and whenever no choice of
lines can share the column, each member fills exactly its designed share as a fixed
box. Members must be block regions without line bounds. In the page tree,
`column("panel")` places the column; its grid row in `layout.css` is
`minmax(0, 1fr)`, so its height never depends on its content. Columns are fitted
with the paragraphs that fill fixed tracks, after line-bounded regions and single
lines.

Three independent names describe a region, all generated from its definition:

- `data-area="l-panel"` places it in the CSS grid.
- `class="text-note"` supplies typography; `text-shout` supplies the short calls.
- `data-fit="note-left"` selects its content pool and records fit results.

To add a breakpoint, add the recipe to `src/recipes.ts`, then an `@media` block with
the same condition in `layout.css` that sets the grid columns and areas,
`--canvas-rows`, `--text-reference-width`, `--text-reference-height` and the
dimensions it uses. Adjust `--panel-rows` when the central panel needs different
proportions. Then list the recipe in each region that appears in it, with line
bounds for regions whose tracks are `auto`. A region left out of a recipe is
hidden there. The fitter reads the recipe name and measures only visible regions,
so no JavaScript breakpoint list or separate HTML template needs updating.
`npm test` checks that every recipe has its block in `layout.css` and that every
region a recipe shows has its area in that recipe's grid.

## Adding a region

A region is one entry in `src/regions.ts`:

```ts
colophon: {
  tag: "aside", className: "label__colophon text-label text-justify", area: "colophon",
  tags: ["colophon"], profile: "footer", mode: "line",
  style: `padding: 4px 8px;`,
  recipes: { spread: {} },
},
```

1. Declare its tags in `content/manifest.json` and write sources carrying them.
2. Add the entry. `tags` choose its pool; `profile` names a key of `fitProfiles`,
   so a misspelling fails typecheck; `mode: "line"` sets a single unwrapped line.
   `style` holds the region's own CSS, with `&` for its children; `recipes` lists
   where it appears and with what line bounds.
3. Place it in the component tree in `scripts/page.ts` with `region("colophon")`.
4. Name its `area` in the grid of every recipe that shows it, in `layout.css`.
5. To stack it with others in a shared height, list it in a column's `members` in
   `columnDefinitions` and give it a share in each recipe, instead of placing it with
   `region()`; the column's `column()` node places it.

`npm test` reports a missing tag, an unplaced region or a missing grid area.
Run `npm run check:coverage` to see whether its pool covers every viewport.

The note and shout roles are independent of orientation and placement. Their
bounded fitting profiles live in `src/fit-rules.ts`, like the existing body and
rail profiles. Before JavaScript runs, rows grow with their content and notes
are ordinary horizontal paragraphs. Once composition starts, a failed fit never
switches the page to document flow: the recipe stays active and the report
identifies missing source coverage.

Run `npm run check:coverage` after changing a recipe, demo pool or type role.
It checks Lorem-only mode at widths from 320px to 1920px, including every pixel
from 740px to 774px at 808px height, and the 639/640/641px boundary. At 393px and
640px it also doubles body text to 32px: the spacing rules stay the same, so
coverage may be missing there, but every region must stay contained and readable. Actual-source coverage is deferred during Lorem
development; `npm run check:coverage:sources` explicitly checks that mode when
its copy is ready for review.
A missing readable fit or an overflowing region fails the check. A missing fit
flags necessary source composition with the region's tags, dimensions, font size
and existing source lengths. Underfill does not fail the check, but the check
prints it after the sweep. A region or column whose text leaves more than
`coverageRules.unusedLines` lines of height beyond what whole lines force is listed
by recipe, with the viewports, the unused height, and each member's missing line
counts and roughly how many characters would set in them. Compose a shorter or longer passage as needed in
the selected content directory and rerun it;
`npm run lorem` regenerates graded demo variants after changing `DEMO_SETS`.
When geometry cannot hold even one line, its dimensions must follow the type
role: the footer row, for example, reserves at least one line plus padding.
This keeps the grid recipe intact instead of reducing readability.

## Measurement contract

Pretext prepares each combination of text, font, size, tracking and language once.
Width and line-height are independent, so changing a grid width can reuse prepared
text. The adapter keeps every handle the current composition pass uses, so large
pools never thrash, and evicts handles from earlier passes once more than 512 are
held. Each handle also keeps the paragraph searches run on it, keyed by measure,
line budget and rules, so a refit at unchanged geometry searches nothing again.
Before searching, the fitter rules out any source whose unwrapped width exceeds
what the region's line budget could hold even at the tightest spacing. Text that
`text-transform` changes in length, or that Pretext cannot map back to the
source, is an explicit adapter error rather than a candidate that never fits. It measures CSS case transforms and invalidates its cache when fonts finish
loading. Measurements use pixels;
the rendered adjustments remain relative CSS values.

The adapter accepts uniform Latin text, including plain inline spans used for
navigation IDs. Sideways text uses horizontal font metrics with the logical axes
exchanged: available height is the line length, while six line boxes occupy the
region's width. Natural single lines measure the complete unwrapped advance.
Justified single lines use that whole passage as one unbreakable line, with
the same word-spacing limits as paragraphs.
Horizontal and sideways justified passages both use optimal breaks. Upright or
mixed vertical typesetting, custom word spacing, custom font features and mixed
inline typography require an explicit Pretext adapter before a recipe can use
them. They raise an error instead of selecting another measurement engine.
Ordinary unjustified wrapping is also measured by Pretext.

The pinned Pretext 0.0.9 bundle receives compatibility fixes in
`scripts/pretext-patch.ts`. Canvas shapes with the requested tracking so optional
ligatures match the rendered font, then Pretext adds tracking exactly once.
Long words use shaped prefixes and fresh suffix advances rather than sums of
isolated graphemes. Overfull discretionary hyphens retain the preceding legal
space break. The adapter also measures whole words and boundary fragments with
Pretext to restore kerning lost at unused soft-hyphen joins. Exact patch anchors
fail the build if a package upgrade needs review; installed package files are
never modified.

## Justification

Paragraphs are fully justified: every line with a space fills the measure, the
last line included. Justified Pretext paragraphs are not wrapped by the browser.
The vertical rails and footer also justify their single line. Their text leaf
spans the available inline axis: height for a rail and width for a footer.
Identity and shout lines keep their natural centered alignment. A pool that
cannot supply a justified line within the spacing bounds reports missing
coverage; the fit never substitutes a shorter centered line.
For every candidate source and tracking at the shared size, `line-breaks.ts` chooses all of
the paragraph's breaks together so that the stretch and shrink of word spaces is
shared evenly, after Knuth and Plass, and returns the best breaks for each
feasible number of lines. Each is a candidate, so the fitter weighs block fill
against even spacing when it chooses. The breaker works on Pretext's segment
widths and reproduces Pretext's own line arithmetic: letter-spacing after every
grapheme including a line's last, hanging trailing spaces, and a discretionary
hyphen drawn as `-`. The browser test cross-checks that arithmetic against
Pretext's greedy lines.

The limits live in `justificationRules` in `fit-rules.ts` and are editorial.
Shrinking is relative to the font's own space: a space may shrink to three
quarters of its natural width and is tight below 85%. Stretching is measured in
ems, because Oswald's space is narrow and opening it is not a fault: a gap wider
than half an em reads as a river. A hyphen at a line end costs as much as a
0.14em stretch on one line, twice that after another hyphenated line, and every
line costs as much as a 0.1em stretch, so the breaker does not add lines for
free. A gap above 0.75em rejects the candidate, and a line without word spaces
must occupy at least 75% of the measure. These hard limits apply to the final
line too, so extra available height cannot buy isolated words or excessive
spacing. Within those limits, a line without spaces costs as much as stretching
one gap by all its slack. Soft hyphens in
the source text are the only hyphenation points. Spacing quality (mean and worst
stretch, rivers, lines left short) joins the fit score through `penalties` in
`fit-rules.ts`, cubically: fill leads for modest stretch, so a full block with open spacing beats
a short one, while gaps approaching an em cost more than any amount of unused
fill, so a box is never filled by doubling its word spaces. Evenness decides
between candidates that fill alike. Every penalty is a named entry with its
weight in `scoringWeights`. A rule added there appears in every region's report.
There is no last-line penalty: under full justification every last line with a
space reaches the measure, and a lone last word must fill 75% of it.

The page then paints exactly those lines: the fitter renders one inline-block
span per line, separated by ordinary spaces, and the browser stretches each span
to the measure with `text-align-last: justify`. A line whose spaces must shrink
carries a negative `word-spacing` computed from its Pretext width and rounded
down to the browser's 1/64px layout unit, so rounding cannot push it beyond the
measure. A line broken inside a word ends with an
unselectable hyphen, and soft hyphens never reach the DOM, so copying a paragraph
yields the plain passage without line breaks. A destination such as
`[poems]{#poems}` may run over several lines; its ID stays on the first fragment,
where navigation lands. `text-selection.ts` saves a reader's selection as offsets
into that visible text and restores it after the lines are rebuilt. A paragraph
the breaker cannot fit within these limits is rejected; a different source or
bounded tracking/leading variant must fit.

After painting the chosen Pretext fit, the fitter checks actual content for
overflow with a 0.1px box tolerance. This check reports an adapter or geometry
error; it never remeasures candidates or switches engines. Independent browser
measurements live only in the regression tests. A missing
readable fit is a coverage error: the grid stays active, successful fits remain,
and the uncovered region shows the fullest passage of its pool that the browser can
set inside the box at natural spacing. This display is not a fit. No spacing rule
is relaxed for it, and the region stays marked `no-fit`, so a gap reads as unused
space, never as stretched gaps or overflow. When no passage is contained, the
current one stays and the painted-overflow check reports it. The report returns `complete: false`, a reason, and each
missing region's logical dimensions, line bounds, tags, font size and source-length range.
Missing copy is composed during development, never synthesized in the browser
or borrowed from the other content mode. A reader's selected passage stays
pinned across resizing; if that specific passage cannot fit, the report shows
the gap until the selection is released and the pool can be searched again.

Preparation has an initial cost; warm refits get the caching benefit. Keep type
adjustments deliberate and bounded. Pretext predicts widths, the breaker chooses
lines, while our scoring still determines acceptable fullness, spacing evenness
and typography changes.

## Inspect and verify

- `?fit-debug` shows region/source/fill labels.
- `labelComposition.report()` returns, per region, the chosen source, its score and
  each penalty's share of it in `terms`, and spacing quality (`spacing` is null for
  greedy wrapping). It also returns cache statistics, the shared `textScale`,
  composition timing, painted overflow and source coverage.
- `labelComposition.report().columns` gives each column's status, height, used
  height, residual, shared leading factor, actual and designed shares, and score.
- `labelComposition.coverage()` explains the last composition's unused height:
  for each region or column it lists, it gives the unused and unavoidable height
  and the line counts and lengths the pool lacks.
- `labelComposition.refit()` runs another composition pass.
- `labelComposition.measurer` is the page's measurer, and `stop()` detaches the
  composition from resizes, font loads and selection changes.

```sh
npm run typecheck
npm test
npm run test:browser
npm run check:coverage
```

Use `npm run test:browser -- --layout-only` to run the viewport, region geometry,
selection, navigation and accessibility checks without the measurement-engine
integration and benchmarks.

The browser check uses an isolated installed Chrome, a temporary profile and a
temporary local server. On macOS it finds Google Chrome in `/Applications`; set
`CHROME_PATH` for another location. Internet access is needed to load the site's
actual Google-hosted Oswald font.

It checks 122 viewport cases, including footer visibility at 375×667 and nearby
dimensions, 814×763, 757×808 and every pixel from 740px to
774px at that height, mobile widths including 393×852, the 639/640/641px boundary,
shared edges in the five-column spread, uniform font scaling across every role,
proportional and height-only resizing, desktop-to-mobile resizing, selection
preservation, navigation, contained enlarged text, deliberate missing coverage
without a layout change, and the no-JavaScript page. It also compares
270 typography cases with browser measurements and 267 fractional-width or tall-box
Lorem cases, checks the breaker's widths against
Pretext's lines, verifies that justified line spans reach the measure and that
copying a paragraph yields its plain text, re-renders a selected paragraph at a new
width, verifies explicit unsupported-style errors and that candidate fitting
does not read browser text geometry, exercises font-cache invalidation, and
reports warm Pretext timings. Each integration check is a named, independent case;
a failure lists every failing case rather than stopping at the first. Results and
375×667, 393px, 640px, 757px, 814px and 1440px screenshots are written to the system temporary directory. Timings describe
the machine running the test, not performance on physical phones.
