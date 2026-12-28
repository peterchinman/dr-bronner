// The compiled source collection: what content/sources.json contains and how
// a region selects from it. Shared by the browser, the compiler and the tests.

/** A run of text, optionally wrapped in an in-page destination (`#id`) or hyperlink (`href`). */
export interface Part {
  text: string;
  id?: string;
  href?: string;
}

/** One item in a list-backed source, with an optional explicit link URL. */
export interface ListItem {
  readonly text: string;
  readonly href?: string;
}

/** Configuration for a list-backed source stored as one master list of items
 *  and expanded into shuffled, truncated prefixes (e.g. "With themes including: ..."). */
export interface ListConfig {
  readonly prefix?: string;
  readonly separator?: string;
  readonly suffix?: string;
  readonly minItems?: number;
  readonly shuffles?: number;
  /** Optional URL template (e.g. "/themes/{slug}") turning every list item into a link. */
  readonly linkPattern?: string;
  readonly items: readonly (string | ListItem)[];
}

/** One compiled source: plain text, or parts when it carries destinations.
 *  - `title` pairs a heading directly with the body in the same file.
 *  - `group` links multiple length versions of the same text so at most one
 *    version ever appears on the page simultaneously (defaults to `id`).
 *  - `list` expands one master item list into shuffled, truncated candidates. */
export type Source = {
  id: string;
  tags: string[];
  title?: string;
  group?: string;
  list?: ListConfig;
} & ({ text: string } | { parts: Part[] });

export interface Region {
  tags: string[];
  /** The source the server renders for readers without JavaScript. */
  default: string;
  /** When set, this heading region renders the `title` of the source filling the named partner region. */
  titleOf?: string;
}

export interface Collection {
  regions: Record<string, Region>;
  flows?: Record<string, Region>;
  sources: Source[];
}

export interface RegionPool {
  defaultId: string;
  sources: Source[];
}

export function sourceParts(source: Source): Part[] {
  return "parts" in source ? source.parts : [{ text: source.text }];
}

export function sourceText(source: Source): string {
  return sourceParts(source).map(part => part.text).join("");
}

/** Mutual-exclusion key for a source: versions sharing a `group` never appear simultaneously. */
export function sourceGroup(source: { readonly id: string; readonly group?: string }): string {
  return source.group ?? source.id;
}

/** Strip any generated variant suffix (`#s0-n12`) to recover the backing `.md` source ID. */
export function baseSourceId(id: string): string {
  const hash = id.indexOf("#");
  return hash >= 0 ? id.slice(0, hash) : id;
}

function hashSeed(text: string, seed: number): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(state: number): () => number {
  let t = state >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 0x100000000;
  };
}

/** Convert visible display text (stripping soft hyphens) into a clean URL slug. */
export function slugifyText(text: string): string {
  return text
    .replaceAll("\u00ad", "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Build `Part[]` for a slice of list items, linking each item when `href` or `linkPattern` is present. */
export function buildListParts(
  items: readonly (string | ListItem)[],
  { prefix, separator = ", ", suffix = "", linkPattern }: Pick<ListConfig, "prefix" | "separator" | "suffix" | "linkPattern">,
): Part[] | null {
  const normalized = items.map(item => {
    const text = typeof item === "string" ? item : item.text;
    const explicitHref = typeof item === "string" ? undefined : item.href;
    const href = explicitHref ?? (linkPattern ? linkPattern.replaceAll("{slug}", slugifyText(text)) : undefined);
    return { text, href };
  });
  if (!normalized.some(item => item.href)) return null;
  const parts: Part[] = [];
  if (prefix) parts.push({ text: `${prefix} ` });
  normalized.forEach((item, index) => {
    if (index > 0) parts.push({ text: separator });
    parts.push(item.href ? { text: item.text, href: item.href } : { text: item.text });
  });
  if (suffix) parts.push({ text: suffix });
  return parts;
}

/** Expand a list-backed source into `shuffles` seeded Fisher–Yates permutations,
 *  each truncated across `minItems..items.length` so the layout engine can fit
 *  any viewport width with clean justified spacing from a single source list. */
export function expandListSource(source: Source, seed = 0): Source[] {
  const list = source.list;
  if (!list || !list.items.length) return [source];
  const items = list.items;
  const prefix = list.prefix ? `${list.prefix} ` : "";
  const separator = list.separator ?? ", ";
  const suffix = list.suffix ?? "";
  const minItems = Math.max(1, Math.min(items.length, list.minItems ?? 3));
  const shuffles = Math.max(1, list.shuffles ?? 12);
  const group = sourceGroup(source);
  const out: Source[] = [];
  const seenText = new Set<string>();

  for (let s = 0; s < shuffles; s++) {
    const order = [...items];
    const next = mulberry32(hashSeed(`${source.id}:${s}`, seed));
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      const tmp = order[i]!;
      order[i] = order[j]!;
      order[j] = tmp;
    }
    for (let k = minItems; k <= order.length; k++) {
      const slice = order.slice(0, k);
      const plainText = `${prefix}${slice.map(item => typeof item === "string" ? item : item.text).join(separator)}${suffix}`;
      if (seenText.has(plainText)) continue;
      seenText.add(plainText);
      const parts = buildListParts(slice, list);
      out.push(parts
        ? {
          id: `${source.id}#s${s}-n${k}`,
          tags: source.tags,
          ...(source.title ? { title: source.title } : {}),
          group,
          parts,
        }
        : {
          id: `${source.id}#s${s}-n${k}`,
          tags: source.tags,
          ...(source.title ? { title: source.title } : {}),
          group,
          text: plainText,
        });
    }
  }
  return out;
}

/** Expand any list-backed sources in `sources` while passing ordinary sources through unchanged. */
export function expandListSources(sources: readonly Source[], seed = 0): Source[] {
  let hasList = false;
  for (const s of sources) {
    if (s.list) { hasList = true; break; }
  }
  if (!hasList) return [...sources];
  return sources.flatMap(source => source.list ? expandListSource(source, seed) : [source]);
}

/** The in-page destinations a source carries, sorted. */
export function sourceDestinations(source: Source): string[] {
  return sourceParts(source).flatMap(part => part.id === undefined ? [] : [part.id]).sort();
}

export function isCollection(value: unknown): value is Collection {
  if (typeof value !== "object" || value === null) return false;
  const { regions, sources } = value as Partial<Collection>;
  return typeof regions === "object" && regions !== null && Array.isArray(sources);
}

/* A source is eligible for a region when it carries any of the region's tags.
   The default is the passage the server rendered into the region. */
export function regionPool(collection: Collection, name: string): RegionPool {
  const region = collection.regions[name];
  if (!region) throw new Error(`Region ${name} is not defined in src/regions.ts.`);
  if (region.titleOf) {
    const partner = collection.regions[region.titleOf];
    if (!partner) throw new Error(`Region ${name} references unknown titleOf partner ${region.titleOf}.`);
    return {
      defaultId: region.default,
      sources: collection.sources
        .filter(source => Boolean(source.title) && source.tags.some(tag => partner.tags.includes(tag)))
        .map(source => ({ id: source.id, tags: source.tags, ...(source.group ? { group: source.group } : {}), text: source.title! })),
    };
  }
  return {
    defaultId: region.default,
    sources: collection.sources.filter(source => source.tags.some(tag => region.tags.includes(tag))),
  };
}

/** Titled sources eligible for a dynamic flow container. */
export function flowPool(collection: Collection, name: string): RegionPool {
  const flow = collection.flows?.[name];
  if (!flow) throw new Error(`Flow ${name} is not defined in src/site.ts.`);
  return {
    defaultId: flow.default,
    sources: collection.sources.filter(source => Boolean(source.title) && source.tags.some(tag => flow.tags.includes(tag))),
  };
}
