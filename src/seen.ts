/* Per-browser seen-count tracking so reloads prioritize lesser-seen pieces
   without ever reshuffling or double-counting during resizes in one visit. */
import { baseSourceId, sourceGroup } from "./collection.ts";
import type { Collection } from "./collection.ts";
import type { CompositionReport } from "./composition.ts";

export const SEEN_STORAGE_KEY = "dr-bronner:seen:v1";

export type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Load `{ [groupId]: count }` from storage, safely ignoring missing or corrupt data. */
export function loadSeenCounts(storage: StorageLike | null = defaultStorage()): Map<string, number> {
  const counts = new Map<string, number>();
  if (!storage) return counts;
  try {
    const raw = storage.getItem(SEEN_STORAGE_KEY);
    if (!raw) return counts;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return counts;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key === "string" && key.length > 0 && typeof value === "number" && Number.isInteger(value) && value > 0) {
        counts.set(key, value);
      }
    }
  } catch {
    // Storage disabled or corrupt JSON: start fresh without blocking layout.
  }
  return counts;
}

/** Persist seen counts to storage, silently ignoring private-mode or quota failures. */
export function saveSeenCounts(counts: ReadonlyMap<string, number>, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    const serialized: Record<string, number> = {};
    for (const [key, value] of counts) {
      if (Number.isInteger(value) && value > 0) serialized[key] = value;
    }
    storage.setItem(SEEN_STORAGE_KEY, JSON.stringify(serialized));
  } catch {
    // Ignore storage write errors (e.g. Safari private mode / quota exceeded).
  }
}

/** Build a fast `sourceId -> versionGroup` lookup from a compiled collection. */
export function buildGroupLookup(collection: Collection | null): ReadonlyMap<string, string> {
  const lookup = new Map<string, string>();
  if (!collection) return lookup;
  for (const source of collection.sources) {
    lookup.set(source.id, baseSourceId(sourceGroup(source)));
  }
  return lookup;
}

/** Collect every displayed version-group ID from a composition report (regions + dynamic flows). */
export function displayedGroups(
  report: Pick<CompositionReport, "regions" | "flows">,
  groupBySourceId: ReadonlyMap<string, string> = new Map(),
): Set<string> {
  const groups = new Set<string>();
  const resolve = (sourceId: string): string => {
    const base = baseSourceId(sourceId);
    return groupBySourceId.get(base) ?? groupBySourceId.get(sourceId) ?? base;
  };
  for (const region of report.regions) {
    if (region.status === "no-fit" || !region.source) continue;
    groups.add(resolve(region.source));
  }
  for (const flow of report.flows) {
    if (flow.status !== "composed") continue;
    for (const item of flow.items) {
      if (item.source) groups.add(resolve(item.source));
    }
  }
  return groups;
}

export interface VisitSeenTracker {
  /** Immutable snapshot of prior-visit seen counts, frozen for the duration of this visit. */
  readonly initial: ReadonlyMap<string, number>;
  /** Live counts reflecting anything already recorded during this visit. */
  readonly current: ReadonlyMap<string, number>;
  /** Increment each not-yet-recorded group by 1 and persist. Returns true if anything changed. */
  record(groups: Iterable<string>): boolean;
}

/** Create a visit-scoped tracker: `initial` stays frozen across resizes so the layout never
 *  jumps mid-visit, while `record()` increments each shown group at most once per visit. */
export function createVisitSeenTracker(storage: StorageLike | null = defaultStorage()): VisitSeenTracker {
  const loaded = loadSeenCounts(storage);
  const initial = new Map(loaded);
  const current = new Map(loaded);
  const recordedThisVisit = new Set<string>();

  return {
    initial,
    current,
    record(groups: Iterable<string>): boolean {
      let changed = false;
      for (const raw of groups) {
        const group = baseSourceId(raw);
        if (!group || recordedThisVisit.has(group)) continue;
        recordedThisVisit.add(group);
        current.set(group, (current.get(group) ?? 0) + 1);
        changed = true;
      }
      if (changed) saveSeenCounts(current, storage);
      return changed;
    },
  };
}
