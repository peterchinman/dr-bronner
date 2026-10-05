/**
 * Write Lorem Ipsum demo sources of graded lengths for testing the layout engine.
 *
 * Files go to content/demo, which only the dev server and the tests compile.
 * Each text begins with its ID displayed with spaces, so the label can wrap
 * and the source a region chose is visible. Lengths are character counts including that
 * prefix, within two characters. Output is deterministic for a given ID and
 * length, so rerunning the script rewrites identical files.
 *
 *     npm run lorem                                   # regenerate every set in DEMO_SETS
 *     npm run lorem -- --tag bio --min 120 --max 320 --step 40
 *     npm run lorem -- --tag features --min 100 --max 300 --step 20 --destinations poems,sculptures,software
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ROOT } from "./compile.ts";

export interface DemoSet {
  tag: string;
  prefix: string;
  min: number;
  max: number;
  step: number;
  /** In-page destinations every text must carry, as the real features texts do. */
  destinations?: string[];
}

/** One graded set per pool except the title. Ranges bracket what each region can
    hold; steps stay above a word so neighbouring texts differ in length. */
export const DEMO_SETS: DemoSet[] = [
  { tag: "bio", prefix: "lorem-bio", min: 40, max: 300, step: 20 },
  { tag: "poem-line", prefix: "lorem-line", min: 30, max: 70, step: 8 },
  { tag: "topics", prefix: "lorem-topics", min: 30, max: 180, step: 15 },
  { tag: "features", prefix: "lorem-features", min: 40, max: 300, step: 20, destinations: ["poems", "sculptures", "software"] },
  { tag: "excerpt", prefix: "lorem-excerpt", min: 60, max: 1200, step: 60 },
  { tag: "footer", prefix: "lorem-footer", min: 25, max: 60, step: 7 },
  { tag: "note", prefix: "lorem-note", min: 220, max: 460, step: 40 },
];

const SENTENCES = [
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.",
  "Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.",
  "Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.",
  "Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.",
  "Sed ut perspiciatis unde omnis iste natus error sit voluptatem accusantium doloremque laudantium.",
  "Totam rem aperiam, eaque ipsa quae ab illo inventore veritatis et quasi architecto beatae vitae dicta sunt explicabo.",
  "Nemo enim ipsam voluptatem quia voluptas sit aspernatur aut odit aut fugit.",
  "Sed quia consequuntur magni dolores eos qui ratione voluptatem sequi nesciunt.",
  "Neque porro quisquam est, qui dolorem ipsum quia dolor sit amet, consectetur, adipisci velit.",
  "Sed quia non numquam eius modi tempora incidunt ut labore et dolore magnam aliquam quaerat voluptatem.",
  "Ut enim ad minima veniam, quis nostrum exercitationem ullam corporis suscipit laboriosam, nisi ut aliquid ex ea commodi consequatur.",
  "Quis autem vel eum iure reprehenderit qui in ea voluptate velit esse quam nihil molestiae consequatur.",
  "Vel illum qui dolorem eum fugiat quo voluptas nulla pariatur.",
  "At vero eos et accusamus et iusto odio dignissimos ducimus qui blanditiis praesentium voluptatum deleniti atque corrupti.",
  "Quos dolores et quas molestias excepturi sint occaecati cupiditate non provident, similique sunt in culpa.",
  "Et harum quidem rerum facilis est et expedita distinctio.",
  "Nam libero tempore, cum soluta nobis est eligendi optio cumque nihil impedit quo minus id quod maxime placeat facere possimus.",
  "Omnis voluptas assumenda est, omnis dolor repellendus.",
  "Temporibus autem quibusdam et aut officiis debitis aut rerum necessitatibus saepe eveniet.",
  "Itaque earum rerum hic tenetur a sapiente delectus, ut aut reiciendis voluptatibus maiores alias consequatur aut perferendis doloribus asperiores repellat.",
];

/** Short words that top a text up to its target once the next sentence word no longer fits. */
const FILLERS = ["et", "ut", "in", "ad", "sed", "non", "quis", "nisi", "enim", "amet", "dolor", "magna", "velit", "nulla", "ipsum", "labore"];

/** A small deterministic generator, so the same ID and length give the same text. */
function seededRandom(seed: string): () => number {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.codePointAt(0)!, 16777619);
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822507);
    state = Math.imul(state ^ (state >>> 13), 3266489909);
    return ((state ^= state >>> 16) >>> 0) / 4294967296;
  };
}

/** Lorem text of about `length` characters, starting with a wrappable ID label. */
export function lorem(identifier: string, length: number): string {
  const random = seededRandom(`${identifier}:${length}`);
  const order = SENTENCES.slice(1);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const supply = [SENTENCES[0]!, ...Array.from({ length: Math.floor(length / 800) + 1 }, () => order).flat()];
  const head = `${identifier.replaceAll("-", " ")}:`;
  let text = head;
  for (const sentence of supply) {
    if (text.length >= length - 1) break;
    if (text.length + 1 + sentence.length <= length) {
      text = `${text} ${sentence}`;
      continue;
    }
    // Finish with a sentence fragment to land within a word of the target.
    for (const word of sentence.split(" ")) {
      if (text.length + 1 + word.length + 1 > length) break;
      text = `${text} ${word}`;
    }
    break;
  }
  // Land within two characters of the target, keeping one for the final period,
  // so neighbouring lengths in a set always differ even at a short step.
  for (;;) {
    const room = length - text.length - 1;
    const filler = FILLERS.filter(word => word.length + 1 <= room).sort((a, b) => b.length - a.length)[0];
    if (!filler) break;
    text = `${text} ${filler}`;
  }
  if (text === head) throw new Error(`${identifier}: ${length} characters leaves no room for text after the ID.`);
  return `${text.replace(/[,.;]+$/, "")}.`;
}

/** Wrap the words after the ID in destination spans, in equal contiguous shares. */
export function markDestinations(text: string, identifier: string, destinations: string[]): string {
  const words = text.slice(identifier.length + 2).split(" ");
  if (words.length < destinations.length) throw new Error(`${identifier}: too short to carry ${destinations.length} destinations.`);
  const share = words.length / destinations.length;
  const spans = destinations.map((id, index) => `[${words.slice(Math.round(index * share), Math.round((index + 1) * share)).join(" ")}]{#${id}}`);
  return `${identifier.replaceAll("-", " ")}: ${spans.join(" ")}`;
}

export function writeSet({ tag, prefix, min, max, step, destinations = [] }: DemoSet, directory = join(ROOT, "content", "demo")): [string, number][] {
  if (![min, max, step].every(Number.isInteger) || step <= 0 || min <= 0 || max < min) {
    throw new Error(`${prefix}: min, max and step must be positive integers with max >= min.`);
  }
  mkdirSync(directory, { recursive: true });
  const written: [string, number][] = [];
  for (let length = min; length <= max; length += step) {
    const identifier = `${prefix}-${String(length).padStart(String(max).length, "0")}`;
    const text = lorem(identifier, length);
    const body = destinations.length ? markDestinations(text, identifier, destinations) : text;
    writeFileSync(join(directory, `${identifier}.md`), `---\ntags: [${tag}]\nnote: Generated by scripts/lorem.ts for layout testing; only the dev server and tests compile content/demo.\n---\n${body}\n`);
    written.push([identifier, text.length]);
  }
  return written;
}

const { values } = parseArgs({
  options: {
    tag: { type: "string" },
    prefix: { type: "string" },
    min: { type: "string" },
    max: { type: "string" },
    step: { type: "string" },
    destinations: { type: "string" },
  },
});
const custom = Object.values(values).some(value => value !== undefined);
const directory = join(ROOT, "content", "demo");
let written: [string, number][];
if (custom) {
  if (!values.tag) throw new Error("A custom set needs --tag; the other options have defaults.");
  written = writeSet({
    tag: values.tag,
    prefix: values.prefix ?? `lorem-${values.tag}`,
    min: Number(values.min ?? 200),
    max: Number(values.max ?? 1200),
    step: Number(values.step ?? 100),
    destinations: values.destinations?.split(",").map(id => id.trim()).filter(Boolean) ?? [],
  }, directory);
} else {
  // Regenerate the whole demo set, dropping stale lorem files from earlier plans.
  mkdirSync(directory, { recursive: true });
  for (const name of readdirSync(directory)) if (/^lorem-.*\.md$/.test(name)) rmSync(join(directory, name));
  written = DEMO_SETS.flatMap(set => writeSet(set, directory));
}
for (const [identifier, length] of written) console.log(`${identifier}.md  ${length} characters`);
