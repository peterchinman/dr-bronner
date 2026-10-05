import { regionDefinitions } from "../src/regions.ts";
import type { RegionDefinition, RegionName } from "../src/regions.ts";

type Attributes = Record<string, string>;
export type PageNode =
  | { region: RegionName }
  | { site: string }
  | { tag: string; attributes: Attributes; children: readonly PageNode[] };

const region = (name: RegionName): PageNode => ({ region: name });
const site = (key: string): PageNode => ({ site: key });
const element = (tag: string, attributes: Attributes, ...children: PageNode[]): PageNode => ({ tag, attributes, children });

/* One semantic component tree for the responsive recipes. CSS rearranges
   and shows its regions; new compositions can reuse these same definitions. */
export const pageStructure: PageNode = element("main", { class: "label", "aria-labelledby": "site-title" },
  region("intro"), region("shout-left"), region("note-left"), region("poetry-left"),
  element("section", { class: "label__panel", "data-area": "panel", "aria-labelledby": "site-title" },
    element("header", { class: "identity" },
      region("name"),
      element("p", { class: "text-label text-label--wide text-label--solid" }, site("makes"))),
    element("nav", { class: "work-links text-title", "aria-label": "{{ site.navigationLabel }}" },
      ...["poems", "sculptures", "software"].map(key => element("a", { href: `#${key}` }, site(key)))),
    region("topics"), region("features")),
  region("poetry-right"), region("shout-right"), region("note-right"), region("story"), region("footer"));

const escapeAttribute = (value: string): string => value.replace(/[&<>"']/g,
  char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** Generate a copy-free template, subsequently filled by the content compiler. */
export function renderStructure(node: PageNode = pageStructure): string {
  if ("site" in node) return `{{ site.${node.site} }}`;
  if ("region" in node) {
    const definition: RegionDefinition = regionDefinitions[node.region];
    const attributes: Attributes = { ...definition.attributes, class: definition.className,
      "data-fit": node.region, "data-fit-measure": "pretext" };
    if (definition.area) attributes["data-area"] = definition.area;
    if (definition.profile) attributes["data-fit-profile"] = definition.profile;
    if (definition.mode) attributes["data-fit-mode"] = definition.mode;
    const textTag = definition.textTag ?? "p";
    return renderElement(definition.tag, attributes, `<${textTag} data-fit-text>{{ region.${node.region} }}</${textTag}>`);
  }
  return renderElement(node.tag, node.attributes, node.children.map(child => renderStructure(child)).join("\n"));
}

function renderElement(tag: string, attributes: Attributes, content: string): string {
  const attrs = Object.entries(attributes).map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`).join("");
  return `<${tag}${attrs}>${content}</${tag}>`;
}
