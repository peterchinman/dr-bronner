import type { FitMode } from "./fit-rules.ts";

/** Shared semantic regions. Breakpoint geometry and visibility live in CSS. */
export interface RegionDefinition {
  tag: string;
  className: string;
  area?: string;
  profile?: string;
  mode?: FitMode;
  textTag?: string;
  attributes?: Record<string, string>;
}

export const regionDefinitions = {
  intro: { tag: "header", className: "label__intro text-body text-body--compact text-justify", area: "intro" },
  "shout-left": { tag: "aside", className: "label__shout text-shout", area: "l-shout", profile: "shout", mode: "line" },
  "note-left": { tag: "aside", className: "label__note text-note text-justify", area: "l-panel", profile: "note" },
  "poetry-left": { tag: "aside", className: "label__side text-caption", area: "l-line", profile: "rail", mode: "line" },
  name: { tag: "h1", className: "text-display text-display--fluid", profile: "display", mode: "line", textTag: "span", attributes: { id: "site-title" } },
  topics: { tag: "div", className: "topics text-label text-label--wide text-justify", profile: "label" },
  features: { tag: "div", className: "features text-body text-justify" },
  "poetry-right": { tag: "aside", className: "label__side text-caption", area: "r-line", profile: "rail", mode: "line" },
  "shout-right": { tag: "aside", className: "label__shout text-shout", area: "r-shout", profile: "shout", mode: "line" },
  "note-right": { tag: "aside", className: "label__note text-note text-justify", area: "r-panel", profile: "note" },
  story: { tag: "blockquote", className: "label__story text-body text-body--compact text-justify", area: "story" },
  footer: { tag: "footer", className: "label__footer text-label text-justify", area: "footer", profile: "footer", mode: "line" },
} satisfies Record<string, RegionDefinition>;

export type RegionName = keyof typeof regionDefinitions;

export const singleLineRegions = new Set<string>(Object.entries(regionDefinitions)
  .filter(([, definition]) => "mode" in definition && definition.mode === "line")
  .map(([name]) => name));
