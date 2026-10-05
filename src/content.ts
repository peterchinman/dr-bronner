// Source texts live in content/sources/*.md with front matter tags. The build
// compiles them into content/sources.json and renders each region's default
// passage; the browser loads that same compiled collection.
import { isCollection } from "./collection.ts";
import type { Collection } from "./collection.ts";

const collectionURL = new URL("../content/sources.json", import.meta.url);

async function fetchJSON(url: URL): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url.pathname}: HTTP ${response.status}`);
  return response.json();
}

export async function loadCollection(readJSON: (url: URL) => Promise<unknown> = fetchJSON): Promise<Collection> {
  const collection = await readJSON(collectionURL);
  if (!isCollection(collection)) throw new Error("content/sources.json is not a compiled collection.");
  return collection;
}
