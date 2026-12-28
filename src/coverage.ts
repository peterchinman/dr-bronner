/* Coverage: what the copy pool cannot fill at the current geometry.

   A region or column can leave height unused for two reasons. Some is
   unavoidable: lines come whole and leading only flexes within its profile,
   so a height between N and N+1 lines' reach stays partly empty whatever the
   copy. The rest is missing copy: no source justifies into the line count
   that would fill the box. Only the second is something to compose, so the
   coverage check lists a gap when what the copy leaves exceeds what the
   geometry forces by more than coverageRules.unusedLines. For each listed
   gap it names the line counts the pool lacks and roughly how much text
   would set in them. */
import { coverageRules } from "./fit-rules.ts";
import { maxLinesFor, setCandidates } from "./fit-search.ts";
import type { FitInput } from "./fit-search.ts";
import { columnFactor, leadingFactorRange, maxMemberLines, shareBounds } from "./column-search.ts";
import type { ColumnInput } from "./column-search.ts";
import type { Measurer } from "./text-measure.ts";

export interface WantedLines {
  lines: number;
  /** Roughly how many characters set in that many lines at the measure. */
  characters: number;
}

export interface CoverageGap {
  /** The region, or the column. */
  name: string;
  kind: "region" | "column";
  /** Height the text leaves empty, and the part of it no copy could fill. */
  unused: number;
  unavoidable: number;
  members: {
    region: string;
    measure: number;
    feasibleLines: number[];
    /** Line counts the pool lacks that would fill more, fullest first. */
    wanted: WantedLines[];
  }[];
}

const round = (value: number): number => Number(value.toFixed(1));

/** The line counts the whole pool can justify into at the region's measure. */
function feasibleLines(input: FitInput, measurer: Measurer, maxLines: number): number[] {
  const counts = new Set<number>();
  for (const set of setCandidates(input, measurer, {}, maxLines)) counts.add(set.metrics.lines);
  return [...counts].sort((a, b) => a - b);
}

/** How many characters fill this many lines, from the pool's own average advance. */
function characters(input: FitInput, measurer: Measurer, lines: number): number {
  let width = 0;
  let length = 0;
  for (const source of input.sources) {
    width += measurer.unwrappedWidth({ text: source.text, style: input.style, size: input.size, tracking: input.baseTracking, width: input.inline, language: input.language });
    length += source.text.replaceAll("­", "").length;
  }
  return width > 0 ? Math.round(lines * input.inline * length / width) : 0;
}

/* A block region filling a fixed track. Line-bounded regions size themselves
   from their lines, and single lines report missing coverage as no-fit, so
   neither has unused height to explain. */
export function regionGap(input: FitInput, used: number, measurer: Measurer): CoverageGap | null {
  if (input.mode !== "block" || input.lineBounds || input.block <= 0) return null;
  const { size, baseLeading, profile, block } = input;
  const low = size * (baseLeading + profile.leading[0]);
  const high = size * (baseLeading + profile.leading[1]);
  const maxLines = maxLinesFor(input);
  const reach = (lines: number): number => lines * low <= block + 0.1 ? Math.min(lines * high, block) : 0;
  const unavoidable = block - Math.max(0, ...Array.from({ length: maxLines }, (_, index) => reach(index + 1)));
  const unused = block - used;
  const allowance = coverageRules.unusedLines * size * baseLeading;
  if (unused - unavoidable <= allowance) return null;
  const feasible = feasibleLines(input, measurer, maxLines);
  const wanted = Array.from({ length: maxLines }, (_, index) => index + 1)
    .filter(lines => !feasible.includes(lines) && reach(lines) > used + allowance)
    .sort((a, b) => reach(b) - reach(a))
    .slice(0, 2)
    .map(lines => ({ lines, characters: characters(input, measurer, lines) }));
  return { name: input.name, kind: "region", unused: round(unused), unavoidable: round(unavoidable),
    members: [{ region: input.name, measure: round(input.inline), feasibleLines: feasible, wanted }] };
}

/* A column: the geometry's best is the fullest choice of line counts that
   can share it, whatever the copy; the copy's best is what the column fit
   used. Wanted counts come from the choices that would fill more but need
   a count some member's pool lacks. */
export function columnGap(column: ColumnInput, used: number, measurer: Measurer): CoverageGap | null {
  const { members, height } = column;
  if (height <= 0 || !members.length) return null;
  const bounds = shareBounds(column);
  const [lowFactor] = leadingFactorRange(members);
  const maxLines = members.map((member, index) => maxMemberLines(member, bounds[index]!, lowFactor));
  const feasible = members.map((member, index) => feasibleLines(member.input, measurer, maxLines[index]!));
  const choices: { lines: number[]; used: number }[] = [];
  const tuple: number[] = [];
  const visit = (index: number): void => {
    if (index < members.length) {
      for (let lines = 1; lines <= maxLines[index]!; lines++) {
        tuple[index] = lines;
        visit(index + 1);
      }
      return;
    }
    const factor = columnFactor(column, tuple, bounds);
    if (factor === null) return;
    const filled = members.reduce((sum, { input }, member) => sum + tuple[member]! * Math.floor(input.size * input.baseLeading * factor * 64) / 64, 0);
    choices.push({ lines: [...tuple], used: filled });
  };
  visit(0);
  const unavoidable = height - Math.max(0, ...choices.map(choice => choice.used));
  const unused = height - used;
  const allowance = coverageRules.unusedLines * Math.max(...members.map(({ input }) => input.size * input.baseLeading));
  if (unused - unavoidable <= allowance) return null;
  const better = choices.filter(choice => choice.used > used + allowance).sort((a, b) => b.used - a.used);
  return {
    name: column.name, kind: "column", unused: round(unused), unavoidable: round(unavoidable),
    members: members.map(({ input }, index) => {
      const wanted = [...new Set(better.map(choice => choice.lines[index]!).filter(lines => !feasible[index]!.includes(lines)))]
        .slice(0, 2)
        .map(lines => ({ lines, characters: characters(input, measurer, lines) }));
      return { region: input.name, measure: round(input.inline), feasibleLines: feasible[index]!, wanted };
    }),
  };
}
