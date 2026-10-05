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
esbuild bundles `src/composition.ts` with the pinned Pretext package into
`js/composition.js`: in memory for the dev server, on disk for the static build.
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
- `manifest.json`: the tag vocabulary and the tags each region accepts.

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
than a text that silently never appears. Each region in `manifest.json` lists the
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
without JavaScript: the first eligible regular source by ID that is not already
another region's default, assigned in manifest order, so the two poetry rails show
different lines. If no unused regular source exists, a compact variant can supply
the default. Rename a file to change the ordering.

`index.html` contains `{{ page.layout }}` for the generated page and
`{{ site.title }}` for a metadata string. `src/regions.ts` defines each region's
semantic element, grid area, type classes, fitting profile and line/block behavior.
`scripts/page.ts` composes those regions with the identity and navigation components.
A region name must match a region in the manifest. Edit wording in the content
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
ranges live in `DEMO_SETS` in `scripts/lorem.ts`; short shouts and brief topic/footer
variants live in `content/demo/` without an ID prefix so they fit small measures
even with enlarged type. Actual sources have separate compact variants; the two
sets never mix.
The additional `compact` tag reserves a brief source for cases where no regular
candidate fits. Compact texts keep their content tag as well, for example
`tags: [topics, compact]`. They pass the same fitting rules and browser verification,
but do not displace regular passages merely because they score a little better.
Pass `--tag` with `--min`,
`--max`, `--step`, `--prefix` or `--destinations` to add one custom set instead.

## Composition layers

| File | Responsibility |
| --- | --- |
| `layout.css` | Grid recipes and available region geometry. |
| `typography.css` | Authored type roles, independent of layout and fitting. |
| `content/sources/*.md` | Every source text, tagged in front matter. |
| `content/demo/*.md` | Generated test texts, compiled only for development. |
| `content/manifest.json` | Tag vocabulary and the tags each region accepts. |
| `src/regions.ts` | Semantic region definitions, type roles, profiles and line/block behavior. |
| `scripts/page.ts` | Generates the shared component tree from reusable region definitions. |
| `scripts/compile.ts` | Compiles sources and fills the generated page for development and static builds. |
| `scripts/hyphenate.ts` | Compile-time soft hyphens with the typographic limits. |
| `scripts/dev.ts`, `scripts/build.ts`, `scripts/bundle.ts` | Dev server, static build and their shared esbuild settings. |
| `src/collection.ts` | The compiled collection's types and tag-based region pools. |
| `src/content.ts` | Loads the compiled collection in the browser. |
| `src/fit-rules.ts` | Bounded size, tracking, leading and word-spacing rules; aesthetic scoring. |
| `src/line-breaks.ts` | Optimal (Knuth-Plass style) paragraph breaking over Pretext segment widths. |
| `src/text-measure.ts` | Cached Pretext predictions for horizontal and sideways text, paragraphs and single lines. |
| `src/text-fit.ts` | Candidate search, DOM measurement, prediction verification and rendering. |
| `src/text-selection.ts` | Keeps a reader's selection while a paragraph's lines are re-rendered. |
| `src/composition.ts` | Font readiness, resize scheduling, selection preservation and coverage reporting. |

A region uses `data-fit="name"` and contains one `[data-fit-text]` leaf. Its pool is
every source carrying one of the tags the manifest region of that name accepts; an
optional `data-fit-profile` attribute selects its type rules. The rendered default
is always a candidate. Eligible sources carry the same in-page IDs, so navigation
continues to work when the chosen passage changes.

A source appears in at most one region at a time. Candidates within `GOOD_FIT_MARGIN`
score points of the best are all good fits: the previously shown text wins inside that
band, so resizing does not churn, and otherwise the page picks one at random per visit.
`chooseFit` is deterministic unless given a pick function, which keeps tests and
prediction verification stable.
Regular candidates are considered first; compact variants compete only when none
of the regular candidates fits, preserving longer copy at wider measures.

Every generated region has `data-fit-measure="pretext"`. Pretext searches the
source pool for paragraphs and single lines in either horizontal or sideways
orientation; a hidden browser probe verifies the chosen candidate. Unsupported
typography or a prediction mismatch triggers a browser measurement search for
that region, with a stated reason in its report.

## Adding a layout

`layout.css` is the single source of truth for responsive recipes. Below 640px,
the `mobile` recipe has three columns. At 640px, `spread` uses five columns with
two shouts above rotated side notes, matching Figma frame `2073:2`. The spread
fills the available width. Each side note is exactly six lines and its column
follows that width; the center takes the remaining space. Actual side-region copy
from Figma lives in `content/sources/note-*.md` and `shout-*.md`; Lorem placeholders
live in `content/demo/`.

**Line bounds.** A recipe can bound a region's line count instead of fixing its
size, with one custom property set per region inside the recipe block:

```css
[data-fit="intro"] { --fit-lines: 3 5; }   /* any count from 3 to 5 */
[data-fit="note-left"] { --fit-lines: 6; } /* exactly 6 */
```

The fitter reads `--fit-lines` from the region's computed style, so media queries,
container queries and the print recipe switch it with no JavaScript breakpoint
list; `--fit-lines: initial` removes a bound at a breakpoint. The region is at
least the first and at most the second number of lines high. Within the range
every count is acceptable and the fitter picks by quality alone (spacing, type
adjustments, last line), so a three-line and a five-line intro compete on looks. A
text with fewer lines than the minimum underfills the region, scored as unused
fill, so a text that reaches the range wins whenever the pool has one; a text that
needs more lines than the maximum never fits. Give such a region an `auto` track:
after fitting, the fitter sets the region's block size to its lines (at least the
minimum) times its line height, plus padding; the track follows, and `1fr` tracks
take what remains. Line-bounded regions are fitted first, before
single lines and the paragraphs that fill fixed tracks, so the geometry they set is
known when the rest is fitted. A region without `--fit-lines` fills its fixed
track as before. The mobile recipe bounds the intro to three to five lines; the
spread keeps its fixed intro row and sets each note to six lines.

Three independent names describe a region:

- `data-area="l-panel"` places it in the CSS grid.
- `class="text-note"` supplies typography; `text-shout` supplies the short calls.
- `data-fit="note-left"` selects a manifest content pool and records fit results.

To add a breakpoint, add a media query that sets `--layout-name`, the grid columns
and areas, `--canvas-rows`, the dimensions it uses and the line bounds of regions
whose tracks are `auto`. Adjust `--panel-rows` when the central panel needs
different proportions. Show or hide regions with CSS;
the fitter reads the recipe name and measures only visible regions, so no
JavaScript breakpoint list or separate HTML template needs updating. Use
`data-area` to move existing components without changing their copy or type role.

The note and shout roles are independent of orientation and placement. Their
bounded fitting profiles live in `src/fit-rules.ts`, like the existing body and
rail profiles. Before JavaScript runs, rows grow with their content and notes
are ordinary horizontal paragraphs. Once composition starts, a failed fit never
switches the page to document flow: the recipe stays active and the report
identifies missing source coverage.

Run `npm run check:coverage` after changing a recipe, source pool or type role.
It checks both Lorem-only and actual-source modes at widths from 320px to 1920px,
including the 639/640/641px boundary, plus 32px body text at 393px and 640px.
A missing readable fit or an overflowing region fails the check. Compose a
shorter or longer variant in the selected content directory and rerun it;
`npm run lorem` regenerates graded demo variants after changing `DEMO_SETS`.
When geometry cannot hold even one line, its dimensions must follow the type
role: the footer row, for example, reserves at least one line plus padding.
This keeps the grid recipe intact instead of reducing readability.

## Measurement contract

Pretext prepares each combination of text, font, size, tracking and language once.
Width and line-height are independent, so changing a grid width can reuse prepared
text. The adapter keeps every handle the current composition pass uses, so large
pools never thrash, and evicts handles from earlier passes once more than 512 are
held. It measures CSS case transforms and invalidates its cache when fonts finish
loading. Measurements use pixels;
the rendered adjustments remain relative CSS values.

The adapter accepts uniform Latin text, including plain inline spans used for
navigation IDs. Sideways text uses horizontal font metrics with the logical axes
exchanged: available height is the line length, while six line boxes occupy the
region's width. Single-line measurement takes the complete unwrapped advance.
Horizontal and sideways justified passages both use optimal breaks. Upright or
mixed vertical typesetting, custom word spacing, font features and mixed inline
typography stay on the DOM path, where the browser wraps greedily and CSS
justifies. Ordinary wrapping uses `overflow-wrap: break-word`.

## Justification

Paragraphs are fully justified: every line with a space fills the measure, the
last line included. Justified Pretext paragraphs are not wrapped by the browser.
For every candidate source, size and tracking, `line-breaks.ts` chooses all of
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
free. A lone word on a line, which cannot be justified, costs as much as
stretching one gap by all of its slack, so it is a last resort. Soft hyphens in
the source text are the only hyphenation points. Spacing quality (mean and worst
stretch, rivers, lines left short) joins the fit score through `spacingPenalty`,
cubically: fill leads for modest stretch, so a full block with open spacing beats
a short one, while gaps approaching an em cost more than any amount of unused
fill, so a box is never filled by doubling its word spaces. Evenness decides
between candidates that fill alike.

The page then paints exactly those lines: the fitter renders one inline-block
span per line, separated by ordinary spaces, and the browser stretches each span
to the measure with `text-align-last: justify`. A line whose spaces must shrink
carries a negative `word-spacing` computed from its width as measured in the
probe, so it ends at the measure too. A line broken inside a word ends with an
unselectable hyphen, and soft hyphens never reach the DOM, so copying a paragraph
yields the plain passage without line breaks. A destination such as
`[poems]{#poems}` may run over several lines; its ID stays on the first fragment,
where navigation lands. `text-selection.ts` saves a reader's selection as offsets
into that visible text and restores it after the lines are rebuilt. A paragraph
the breaker cannot model, such as one with a word wider than the measure, keeps
the greedy prediction, and CSS justifies its lines, the last one included.

After scoring the predictions, the fitter checks the winning candidate in a hidden
DOM probe: for optimal breaks every line span must sit on its own line with its
natural width within 0.5px of the prediction; for greedy wrapping the natural line
count and widths must match. A difference triggers a complete DOM search for that
region, which keeps the predicted source when the browser agrees it fits. It then
checks the actual rendered content for overflow. The 0.5px prediction threshold
does **not** allow overflow: the existing box tolerance remains 0.1px, stretched
lines are filled by the browser itself, and shrunk lines take their spacing from
the measured width, so a justified line never exceeds its measure. A missing
readable fit is a coverage error: the grid stays active, successful fits remain,
and stale explicit breaks are cleared in the uncovered region so text can wrap
at its new measure. The report returns `complete: false`, a reason, and each
missing region's logical dimensions, line bounds, tags and source-length range.
Missing copy is composed during development, never synthesized in the browser
or borrowed from the other content mode. A reader's selected passage stays
pinned across resizing; if that specific passage cannot fit, the report shows
the gap until the selection is released and the pool can be searched again.

Preparation has an initial cost; warm refits get the caching benefit. Keep type
adjustments deliberate and bounded. Pretext predicts widths, the breaker chooses
lines, while our scoring still determines acceptable fullness, last-line length,
spacing evenness and typography changes.

## Inspect and verify

- `?fit-debug` shows region/source/fill labels.
- `?fit-measure=dom` forces browser measurement for comparisons.
- `labelComposition.report()` returns engine choices, prediction errors, fallback
  reasons, spacing quality per paragraph (`spacing` is null for greedy wrapping),
  cache statistics, composition timing and source coverage in the browser console.
- `labelComposition.refit({ measurement: "dom" })` runs a manual DOM comparison;
  `labelComposition.refit()` returns to the configured engine.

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

It checks mobile widths including 393×852, the 639/640/641px boundary, shared edges
in the five-column spread, desktop-to-mobile resizing, selection
preservation, navigation, enlarged text, deliberate missing coverage without a
layout change, and the no-JavaScript page. It also compares
36 typography cases with browser measurements, checks the breaker's widths against
Pretext's lines, verifies that justified line spans reach the measure and that
copying a paragraph yields its plain text, re-renders a selected paragraph at a new
width, exercises prediction fallback and font-cache invalidation, and reports warm
timings for both engines. Results and a
393px and 640px screenshots are written to the system temporary directory. Timings describe
the machine running the test, not performance on physical phones.
