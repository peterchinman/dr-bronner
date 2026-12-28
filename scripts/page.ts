import { renderSiteHTML } from "../src/layout-spec.ts";
import type { StructureNode } from "../src/layout-spec.ts";
import { site } from "../src/site.ts";

export type PageNode = StructureNode;

/** One semantic component tree driven by src/site.ts. */
export const pageStructure: PageNode = site.structure;

/** Generate a copy-free template, subsequently filled by the content compiler. */
export function renderStructure(node: PageNode = pageStructure): string {
  return renderSiteHTML(site, node);
}
