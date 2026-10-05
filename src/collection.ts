// The compiled source collection: what content/sources.json contains and how
// a region selects from it. Shared by the browser, the compiler and the tests.

/** A run of text, optionally wrapped in an in-page destination such as #poems. */
export interface Part {
  text: string;
  id?: string;
}

/** One compiled source. Plain texts use `text`; texts with destinations use `parts`. */
export interface Source {
  id: string;
  tags: string[];
  text?: string;
  parts?: Part[];
}

export interface Region {
  tags: string[];
  /** The source the server renders for readers without JavaScript. */
  default: string;
}

export interface Collection {
  regions: Record<string, Region>;
  sources: Source[];
}

export interface RegionPool {
  defaultId: string;
  sources: Source[];
}

export function sourceParts(source: Source): Part[] {
  return source.parts ?? [{ text: source.text ?? "" }];
}

export function sourceText(source: Source): string {
  return sourceParts(source).map(part => part.text).join("");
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
  if (!region) throw new Error(`Region ${name} is not in content/manifest.json.`);
  return {
    defaultId: region.default,
    sources: collection.sources.filter(source => source.tags.some(tag => region.tags.includes(tag))),
  };
}
