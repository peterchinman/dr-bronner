import test from "node:test";
import assert from "node:assert/strict";
import { hyphenationRules, insertSoftHyphens, SOFT_HYPHEN } from "../scripts/hyphenate.ts";

const shown = (text: string): string => text.replaceAll(SOFT_HYPHEN, "|");

test("soft hyphens go only inside words long enough, leaving whole fragments on both sides", () => {
  const text = "A typographic sentence about photography, extensively hyphenated, with poems and journals.";
  const result = insertSoftHyphens(text);
  assert.equal(result.replaceAll(SOFT_HYPHEN, ""), text, "only soft hyphens are added");
  // "sive|ly" would leave two letters, so "extensively" keeps only its first break.
  assert.equal(shown(result), "A typo|graphic sen|tence about pho|tog|ra|phy, exten|sively hyphen|ated, with poems and jour|nals.");
  for (const word of result.split(/[^\p{L}­]+/u)) {
    const fragments = word.split(SOFT_HYPHEN);
    if (fragments.length < 2) continue;
    assert.ok(fragments[0]!.length >= hyphenationRules.minLeft, word);
    assert.ok(fragments.at(-1)!.length >= hyphenationRules.minRight, word);
    assert.ok(fragments.join("").length >= hyphenationRules.minWordLength, word);
  }
});

test("authored soft hyphens are kept as written and nothing else is added to their words", () => {
  assert.equal(shown(insertSoftHyphens("dis­tance photography")), "dis|tance pho|tog|ra|phy");
  assert.equal(shown(insertSoftHyphens("photog­raphy")), "photog|raphy", "even a break the patterns would not choose");
});

test("numbers, compounds, acronyms and short words stay whole; capitals are hyphenated like lowercase", () => {
  assert.equal(shown(insertSoftHyphens("10,000 people in NYC with multi-year plans since 1990")), "10,000 peo|ple in NYC with multi-year plans since 1990");
  assert.equal(shown(insertSoftHyphens("LANGUAGE, Distance.")), "LAN|GUAGE, Dis|tance.");
  assert.equal(insertSoftHyphens("He’d sit out with a sign"), "He’d sit out with a sign");
});

test("hyphenation is idempotent and respects custom limits", () => {
  const once = insertSoftHyphens("photography and journals");
  assert.equal(insertSoftHyphens(once), once);
  assert.equal(shown(insertSoftHyphens("photography and journals", { minWordLength: 12, minLeft: 3, minRight: 3 })), "photography and journals");
  assert.equal(shown(insertSoftHyphens("extensively", { minWordLength: 6, minLeft: 2, minRight: 2 })), "ex|ten|sive|ly");
  assert.equal(insertSoftHyphens(""), "");
});
