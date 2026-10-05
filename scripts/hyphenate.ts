/**
 * Compile-time hyphenation. Soft hyphens (U+00AD) go into the compiled
 * collection and the rendered HTML, so the page can break long words before
 * JavaScript runs and the optimal breaker has the same opportunities. The
 * fitted page never shows a soft hyphen: it draws a hyphen only where a line
 * breaks, and copied text is the plain word.
 *
 * Patterns come from the `hyphen` package (Liang's algorithm with the TeX
 * American English patterns). The package only bounds the word length, so the
 * typographic limits are applied here: a break must leave whole fragments on
 * both sides, and a word the author marked keeps exactly the author's breaks.
 */
import { createRequire } from "node:module";
import type { HyphenationFunctionSync } from "hyphen";

const require = createRequire(import.meta.url);
const { hyphenateSync } = require("hyphen/en-us") as { hyphenateSync: HyphenationFunctionSync };

export const SOFT_HYPHEN = "­";

export interface HyphenationRules {
  /** Shorter words are never broken. */
  minWordLength: number;
  /** The fewest letters a break may leave at the start of a word. */
  minLeft: number;
  /** The fewest letters a break may carry to the next line. */
  minRight: number;
}

/* Editorial: six letters and three on each side is stricter than TeX's two
   before and three after, which keeps fragments such as "ex-" off line ends. */
export const hyphenationRules: HyphenationRules = { minWordLength: 6, minLeft: 3, minRight: 3 };

/** Stands in for authored soft hyphens while the patterns run, so they are told apart afterwards. */
const AUTHORED = "";
/** A word: letters and marks, with any soft hyphens inside it. Digits and punctuation end a word. */
const WORD = /[\p{L}\p{M}­]+/gu;

export function insertSoftHyphens(text: string, rules: HyphenationRules = hyphenationRules): string {
  if (!text.trim()) return text;
  const marked = text.replaceAll(SOFT_HYPHEN, AUTHORED);
  const hyphenated = hyphenateSync(marked, { minWordLength: Math.max(5, rules.minWordLength) });
  return hyphenated.replace(WORD, word => {
    if (word.includes(AUTHORED)) return word.replaceAll(SOFT_HYPHEN, "").replaceAll(AUTHORED, SOFT_HYPHEN);
    const letters = [...word].filter(char => char !== SOFT_HYPHEN).length;
    if (letters < rules.minWordLength) return word.replaceAll(SOFT_HYPHEN, "");
    let before = 0;
    let result = "";
    for (const char of word) {
      if (char !== SOFT_HYPHEN) {
        result += char;
        before++;
      } else if (before >= rules.minLeft && letters - before >= rules.minRight) result += SOFT_HYPHEN;
    }
    return result;
  });
}
