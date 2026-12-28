import test from "node:test";
import assert from "node:assert/strict";
import { breakParagraph, breakParagraphs, greedyBreaks, lineNaturalWidth, wordGap } from "../src/line-breaks.ts";
import type { BreakOptions, BreakRules, PreparedSegments } from "../src/line-breaks.ts";
import { justificationRules } from "../src/fit-rules.ts";

const SHY = "­";

interface Metrics {
  charWidth?: number;
  spaceWidth?: number;
  letterSpacing?: number;
  hyphenWidth?: number;
}

/* A stand-in for Pretext's prepared text: every character is charWidth wide,
   letter-spacing follows each grapheme as in the browser, and a soft hyphen
   is its own zero-width segment. */
function prepare(text: string, { charWidth = 10, spaceWidth = 10, letterSpacing = 0, hyphenWidth = 4 }: Metrics = {}): PreparedSegments {
  const segments = text.split(/( |­)/).filter(Boolean);
  const kinds = segments.map(segment => segment === " " ? "space" : segment === SHY ? "soft-hyphen" : "text");
  const graphemes = segments.map((segment, index) => kinds[index] === "soft-hyphen" ? 0 : segment.length);
  const widths = segments.map((segment, index) => {
    if (kinds[index] === "soft-hyphen") return 0;
    const base = kinds[index] === "space" ? spaceWidth : segment.length * charWidth;
    return base + Math.max(0, graphemes[index]! - 1) * letterSpacing;
  });
  return {
    segments, widths, kinds, letterSpacing,
    spacingGraphemeCounts: letterSpacing === 0 ? [] : graphemes,
    discretionaryHyphenWidth: hyphenWidth + (letterSpacing === 0 ? 0 : 2 * letterSpacing),
  };
}

/* Ten pixels per character, so one em is 10px: the synthetic space is a wide
   1em gap, so the river limit is raised to keep ordinary lines below it. */
const options = (width: number, extra: Partial<BreakOptions> = {}, rules: Partial<BreakRules> = {}): BreakOptions =>
  ({ width, size: 10, rules: { ...justificationRules, riverGap: 2.5, maxGap: Infinity, minLineFill: 0, ...rules }, ...extra });

const text = (prepared: PreparedSegments, line: { start: number; end: number }): string =>
  prepared.segments.slice(line.start, line.end).join("");

const SAMPLE = "aaa bb cccc dd eee ffff g hh iii jjjj kk lll mm nnnn oo ppp qq";

test("every line with a space fills the measure, the last line included", () => {
  const prepared = prepare(SAMPLE);
  const result = breakParagraph(prepared, options(150));
  assert.ok(result);
  assert.ok(result.lines.length > 2);
  for (const line of result.lines) {
    assert.equal(line.natural, lineNaturalWidth(prepared, line.start, line.end, line.hyphenated));
    if (!line.spaces) continue;
    assert.equal(line.justified, true, `${text(prepared, line)} is justified`);
    // Each space is rounded down to the browser's 1/64px layout unit.
    assert.ok(150 - line.width <= line.spaces / 64 + 1e-9, `${text(prepared, line)} paints ${line.width}`);
    assert.ok(line.width <= 150, "rounding never pushes a line past the measure");
  }
  const last = result.lines.at(-1)!;
  assert.equal(last.end, prepared.segments.length);
  assert.equal(last.justified, last.spaces > 0, "a last line with a space is justified; a lone word cannot be");
  // Lines partition the words: each starts right after the previous one's trailing space.
  for (let index = 1; index < result.lines.length; index++) {
    assert.equal(result.lines[index]!.start, result.lines[index - 1]!.end + 1);
  }
});

test("total-fit breaks never score worse than first-fit and usually score better", () => {
  let seed = 7;
  const random = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let better = 0;
  for (let sample = 0; sample < 40; sample++) {
    const words = Array.from({ length: 30 + Math.floor(random() * 40) }, () => "a".repeat(1 + Math.floor(random() * 9)));
    const prepared = prepare(words.join(" "));
    const width = 250 + Math.floor(random() * 250);
    const optimal = breakParagraph(prepared, options(width));
    const greedy = greedyBreaks(prepared, options(width));
    assert.ok(optimal && greedy, `sample ${sample} is feasible`);
    assert.ok(optimal.demerits <= greedy.demerits + 1e-6, `sample ${sample}: ${optimal.demerits} vs ${greedy.demerits}`);
    if (optimal.demerits < greedy.demerits - 1e-6) better++;
  }
  assert.ok(better > 20, `optimization improved ${better} of 40 paragraphs`);
});

test("layouts come per line count, fewest first, and maxLines bounds them", () => {
  const prepared = prepare(SAMPLE);
  const variants = breakParagraphs(prepared, options(150));
  assert.ok(variants.length >= 2);
  for (let index = 1; index < variants.length; index++) {
    assert.ok(variants[index]!.lines.length > variants[index - 1]!.lines.length);
  }
  const fewest = Math.min(...variants.map(variant => variant.demerits));
  assert.equal(breakParagraph(prepared, options(150))?.demerits, fewest);
  const bounded = breakParagraphs(prepared, options(150, { maxLines: variants[0]!.lines.length }));
  assert.equal(bounded.length, 1);
  assert.equal(bounded[0]!.lines.length, variants[0]!.lines.length);
  assert.deepEqual(breakParagraphs(prepared, options(150, { maxLines: 1 })), [], "the sample does not fit on one line");
});

test("bounded search retains the optimal paths from the full paragraph search", () => {
  let seed = 17;
  const random = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let sample = 0; sample < 30; sample++) {
    const words = Array.from({ length: 12 + Math.floor(random() * 18) }, () => {
      const length = 2 + Math.floor(random() * 7);
      return length > 5 ? `aaa${SHY}${"a".repeat(length - 3)}` : "a".repeat(length);
    });
    const prepared = prepare(words.join(" "), { letterSpacing: sample % 2 ? -0.2 : 0.3 });
    const width = 140 + Math.floor(random() * 100);
    const variants = breakParagraphs(prepared, options(width));
    assert.ok(variants.length, `sample ${sample} has feasible layouts`);
    for (const limit of [1, variants[0]!.lines.length, variants.at(-1)!.lines.length - 1]) {
      assert.deepEqual(breakParagraphs(prepared, options(width, { maxLines: limit })),
        variants.filter(variant => variant.lines.length <= limit),
        `sample ${sample} preserves breaks, spacing and demerits with ${limit} lines`);
    }
  }
});

test("an oversized discretionary hyphen does not reject a whole word that fits", () => {
  const prepared = prepare(`aaa${SHY}a bb`, { hyphenWidth: 20 });
  const result = breakParagraph(prepared, options(40));
  assert.ok(result);
  assert.equal(result.lines.length, 2);
  assert.equal(result.lines[0]!.hyphenated, false);
  assert.equal(text(prepared, result.lines[0]!).replaceAll(SHY, ""), "aaaa");
});

test("every line costs demerits, so extra lines are never free", () => {
  const prepared = prepare(SAMPLE);
  const cheap = breakParagraph(prepared, options(150, {}, { linePenalty: 0 }));
  const dear = breakParagraph(prepared, options(150, {}, { linePenalty: 100000 }));
  assert.ok(cheap && dear);
  assert.equal(dear.lines.length, breakParagraphs(prepared, options(150))[0]!.lines.length, "a steep line penalty picks the fewest lines");
  assert.ok(cheap.lines.length >= dear.lines.length);
});

test("a lone word on a line is a last resort", () => {
  // "aaaaaaaa aa aa aa aa" at 100: stretching four short words beats leaving "aaaaaaaa" alone.
  const prepared = prepare("aaaaaaaa aa aa aa aa aa aa aa aa");
  const result = breakParagraph(prepared, options(120));
  assert.ok(result);
  assert.equal(result.spacing.short, 0, "no line is left short");
  assert.ok(result.lines.every(line => line.spaces > 0));
  const forced = breakParagraph(prepare("aaaaaaaaaaaa aa"), options(120));
  assert.equal(forced?.spacing.short, 1, "a word too wide to share a line stands alone");
});

test("a soft hyphen is used when nothing else fits and avoided otherwise", () => {
  const forced = prepare(`aaaaaa${SHY}aaaaaa aaa`);
  const result = breakParagraph(forced, options(100));
  assert.ok(result);
  assert.equal(result.lines.length, 2);
  const [first, second] = result.lines as [typeof result.lines[0], typeof result.lines[0]];
  assert.equal(first.hyphenated, true);
  assert.equal(text(forced, first), "aaaaaa", "the soft hyphen itself is outside the line's segments");
  assert.equal(first.natural, 60 + 4);
  assert.equal(text(forced, second), "aaaaaa aaa");
  assert.equal(second.width, 100);
  assert.equal(result.spacing.hyphens, 1);

  const optional = prepare(`aa${SHY}aa aa aa aa aa`);
  const relaxed = breakParagraph(optional, options(80));
  assert.ok(relaxed);
  assert.ok(relaxed.lines.every(line => !line.hyphenated), "hyphenation is penalized when a space break serves");
});

test("letter-spacing follows every grapheme, including the last one on a line", () => {
  const prepared = prepare(`aaa bb${SHY}cccc`, { letterSpacing: 1 });
  // "aaa" is 30 plus two internal units; the space adds its own unit on each side; "bb" adds one inside and one after.
  assert.equal(lineNaturalWidth(prepared, 0, 3), 32 + (1 + 10) + (1 + 21) + 1);
  // Hyphenated: "aaa bb" plus a hyphen that carries spacing on both sides, replacing the terminal unit.
  assert.equal(lineNaturalWidth(prepared, 0, 3, true), 32 + (1 + 10) + (1 + 21) + 6);
  assert.equal(wordGap(prepared), 12);
  const result = breakParagraph(prepared, options(70));
  assert.ok(result);
  assert.equal(result.lines[0]?.hyphenated, true);
  assert.equal(result.lines[0]?.natural, 71);
  assert.equal(result.lines[0]?.justified, true);
  assert.equal(result.lines[0]?.ratio, (12 - 1) / 12, "the single space shrinks to absorb the overrun");
});

test("unbreakable ranges keep a destination on one line", () => {
  const prepared = prepare("aa bb cc dd");
  const free = breakParagraph(prepared, options(50));
  assert.deepEqual(free?.lines.map(line => text(prepared, line)), ["aa bb", "cc dd"]);
  const kept = breakParagraph(prepared, options(50, { unbreakable: [[2, 5]] }));
  assert.deepEqual(kept?.lines.map(line => text(prepared, line)), ["aa", "bb cc", "dd"]);
});

test("the last line is justified like the others unless the rules leave it natural", () => {
  const prepared = prepare("aaaaaaaaaaaaaaaaaaaa aa aa aa aa aa aa");
  const full = breakParagraph(prepared, options(200));
  assert.ok(full);
  assert.equal(full.lines.length, 2);
  assert.deepEqual([full.lines[0]?.justified, full.lines[0]?.width], [false, 200], "a single word is as wide as it is");
  assert.deepEqual([full.lines[1]?.justified, full.lines[1]?.wordSpacing, full.lines[1]?.width, full.lines[1]?.stretch], [true, 6, 200, 0.6]);
  const natural = breakParagraph(prepared, options(200, {}, { lastLine: "natural" }));
  assert.deepEqual([natural?.lines[1]?.justified, natural?.lines[1]?.width], [false, 170]);
  assert.equal(natural?.spacing.short, 1);
  assert.equal(full.spacing.short, 0, "a word as wide as the measure is not short");
});

test("rivers are gaps wider than the em-based limit, whatever the font's natural space", () => {
  const prepared = prepare("aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa");
  // Three words of 40 and two spaces of 10 need 140; at 146 each gap opens by 3px, 0.3em, to 1.3em.
  const wide = breakParagraph(prepared, options(146, {}, { riverGap: 2.5 }));
  const strict = breakParagraph(prepared, options(146, {}, { riverGap: 1.2 }));
  assert.ok(wide && strict);
  assert.equal(wide.lines.length, 3);
  assert.equal(wide.lines[0]?.stretch, 3 / 10, "stretch is reported in ems");
  assert.equal(wide.spacing.rivers, 0);
  assert.equal(strict.spacing.rivers, 3, "the same lines are rivers under a stricter limit");
  assert.ok(strict.demerits > wide.demerits);
});

test("words wider than the measure and unsupported segments reject the candidate", () => {
  assert.equal(breakParagraph(prepare("aaaaaaaaaaaa aa"), options(100)), null);
  assert.deepEqual(breakParagraphs(prepare("aaaaaaaaaaaa aa"), options(100)), []);
  const tabbed: PreparedSegments = { ...prepare("aa bb"), kinds: ["text", "tab", "text"] };
  assert.equal(breakParagraph(tabbed, options(100)), null);
  assert.equal(breakParagraph(prepare(""), options(100)), null);
});

test("spaces may shrink only to the minimum", () => {
  const prepared = prepare("aaaa aaaa aaa aaaa aaaa aaa");
  // Six words of 220 need 270 with natural spaces; at 236 they fit only by shrinking every gap below 85%.
  const squeezed = breakParagraph(prepared, options(236, {}, { minSpace: 0.7 }));
  assert.ok(squeezed);
  assert.ok(squeezed.lines.length >= 2, "a line that tight costs more than breaking");
  // With 30px to spare, one line stretched 0.6em per gap beats any split.
  const loose = breakParagraph(prepared, options(300));
  assert.equal(loose?.lines.length, 1);
  assert.equal(loose?.lines[0]?.justified, true, "even a lone line is stretched when the last line is justified");
  assert.equal(loose?.lines[0]?.stretch, 0.6);
});

test("rounding shrunken spaces never makes the line wider than its measure", () => {
  const result = breakParagraph(prepare("aaaa aaaa", { charWidth: 11.3 }), options(100));
  assert.ok(result);
  assert.equal(result.lines.length, 1);
  assert.ok(result.lines[0]!.width <= 100);
  assert.equal(result.lines[0]!.wordSpacing, -0.40625);
});

test("a tall box cannot buy another line with huge gaps or an isolated word", () => {
  const prepared = prepare("aaaa aaaa aaaa aaaa aaaa aaaa");
  const layouts = breakParagraphs(prepared, options(155, { maxLines: 20 }, { maxGap: 1.75, minLineFill: 0.75 }));
  assert.ok(layouts.length);
  assert.ok(layouts.every(layout => layout.lines.length === 2));
  assert.ok(layouts.every(layout => layout.spacing.maxGap <= 1.75));
  assert.equal(breakParagraph(prepare("aa aa"), options(300, {}, { maxGap: 1.75, minLineFill: 0.75 })), null);
});

test("font shaping corrections participate in both line widths and break decisions", () => {
  const prepared: PreparedSegments = { ...prepare("aaaa aaaa"), widthCorrection: () => 2 };
  assert.equal(lineNaturalWidth(prepared, 0, prepared.segments.length), 92);
  const layout = breakParagraph(prepared, options(92));
  assert.equal(layout?.lines[0]?.natural, 92);
  assert.equal(layout?.lines[0]?.wordSpacing, 0);
});

test("tight lines below tightSpace are counted in spacing quality", () => {
  // Two words of 40 + one space of 10 = 90px. At 88px the space shrinks to 8px (0.8 < tightSpace 0.85).
  const tight = breakParagraph(prepare("aaaa aaaa"), options(88, {}, { minSpace: 0.75, tightSpace: 0.85 }));
  assert.ok(tight);
  assert.equal(tight.spacing.tight, 1);
  // At 89px the space is 9px (0.9 >= 0.85): not tight.
  const comfortable = breakParagraph(prepare("aaaa aaaa"), options(89, {}, { minSpace: 0.75, tightSpace: 0.85 }));
  assert.ok(comfortable);
  assert.equal(comfortable.spacing.tight, 0);
});
