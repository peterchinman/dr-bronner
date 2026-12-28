/**
 * Generate regions.css from the declarative site specification (src/site.ts).
 * The dev server serves it from memory and the static build writes it to dist;
 * styles.css imports it last so recipe visibility and layout rules outrank
 * base fitting defaults.
 */
import { pathToFileURL } from "node:url";
import { renderSiteCSS } from "../src/layout-spec.ts";
import { site } from "../src/site.ts";

export function renderRegionsCSS(): string {
  return renderSiteCSS(site);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(renderRegionsCSS());
}
