/* Local-only Content Authoring & Coverage Studio application.
   100% driven by `src/site.ts` + `describeSiteCatalog(site)` + `src/audit.ts`
   + `/api/studio/*` with zero hardcoded region, tag, or recipe names. */
import { baseSourceId } from "../collection.ts";
import type { Collection } from "../collection.ts";
import type { LabelComposition } from "../composition.ts";
import { contentSize, outerBlockSize, readLineBounds } from "../fit-geometry.ts";
import { clamp, fitProfiles } from "../fit-rules.ts";
import type { FitProfileName } from "../fit-rules.ts";
import { fitCandidates } from "../fit-search.ts";
import type { FitInput } from "../fit-search.ts";
import {
  auditViewportsForSpec,
  describeSiteCatalog,
  structureAreaMap,
  visibleRegions,
} from "../layout-spec.ts";
import type {
  AuditViewport,
  Orientation,
  PoolCatalogEntry,
  RegionCatalogEntry,
  SiteCatalog,
  SiteSpec,
} from "../layout-spec.ts";
import {
  evaluateDraft,
  evaluateSnippetAcrossSite,
  extractSnapshotFromRegion,
  runSiteAudit,
  snapshotToFitInput,
  suggestSourcesForPoolBuckets,
} from "../audit.ts";
import type {
  BucketSuggestion,
  CrossSiteSnippetEvaluation,
  DraftEvaluation,
  DraftSlotEvaluation,
  DraftSlotStatus,
  FlowGeometrySnapshot,
  LengthBucket,
  PoolAudit,
  RegionGeometrySnapshot,
  SiteAuditReport,
  SnippetSectionMatch,
} from "../audit.ts";
import { overrideLineBounds } from "../region.ts";
import { site } from "../site.ts";
import { createMeasurer } from "../text-measure.ts";
import type { Measurer } from "../text-measure.ts";
import { groupRecipes, renderBlueprint } from "./blueprint.ts";
import type { CoverageTone } from "./blueprint.ts";
import { parseDraftMarkup, renderSlotPreview } from "./preview.ts";
import type { PreviewFitData, PreviewPairedTitle, PreviewSlot } from "./preview.ts";

// --- Studio API Types (matches scripts/studio-api.ts contract) --------------

interface StudioSourceRecord {
  readonly id: string;
  readonly tags: string[];
  readonly title: string | null;
  readonly group: string | null;
  readonly note: string | null;
  readonly body: string;
  readonly raw: string;
  readonly file: string;
  readonly chars: number;
}

interface StudioStatePayload {
  readonly manifest: { readonly site: string; readonly tags: Record<string, string> };
  readonly siteCopy: Record<string, string>;
  readonly sources: StudioSourceRecord[];
  readonly compiled: Collection & { readonly site: Record<string, string> };
}

interface HyphenateResponse {
  readonly text: string;
  readonly hyphenated: string;
  readonly chars: number;
}

interface SaveResponse {
  readonly ok: true;
  readonly id: string;
  readonly file: string;
  readonly state: StudioStatePayload;
}

interface DeleteResponse {
  readonly ok: true;
  readonly id: string;
  readonly state: StudioStatePayload;
}

const siteSpec: SiteSpec = site;

// --- Pure Formatting & Catalog Helpers --------------------------------------

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isProfileName = (name: string): name is FitProfileName => Object.hasOwn(fitProfiles, name);

const slotKey = (recipe: string, viewport: readonly [number, number], region: string): string =>
  `${recipe}@${viewport[0]}x${viewport[1]}:${region}`;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

function titleCaseTag(tag: string): string {
  return tag.split(/[-_]+/).filter(Boolean).map(w => w[0]!.toUpperCase() + w.slice(1)).join(" ");
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

function parseTagList(value: string): string[] {
  return [...new Set(value.split(/[,\s]+/).map(t => t.trim()).filter(Boolean))];
}

/** Derive a clean plain-English pool display title solely from catalog region labels (zero hardcoding). */
function poolDisplayTitle(
  pool: PoolCatalogEntry,
  regionByName: ReadonlyMap<string, RegionCatalogEntry>,
): string {
  const labels = pool.regions.map(name => regionByName.get(name)?.label ?? name);
  if (labels.length === 1) return labels[0]!;

  // Find longest common trailing word sequence across the pool's region labels.
  const tokenLists = labels.map(label => label.split(/\s+/).filter(Boolean));
  const minLen = Math.min(...tokenLists.map(t => t.length));
  const suffix: string[] = [];
  for (let offset = 1; offset <= minLen; offset++) {
    const word = tokenLists[0]![tokenLists[0]!.length - offset]!;
    if (tokenLists.every(tokens => tokens[tokens.length - offset] === word)) {
      suffix.unshift(word);
    } else {
      break;
    }
  }
  const cleanedSuffix = suffix.join(" ").replace(/^[—–-]+\s*/, "").trim();
  const suffixWords = cleanedSuffix.split(/\s+/).filter(w => w && w !== "—");
  if (suffixWords.length >= 2) return cleanedSuffix;
  if (suffixWords.length === 1 && !pool.tag.toLowerCase().includes(suffixWords[0]!.toLowerCase())) {
    return `${titleCaseTag(pool.tag)} — ${cleanedSuffix}`;
  }
  return titleCaseTag(pool.tag);
}

/** Determine whether a computed text color is light (cobalt background) or dark (paper background). */
function surfaceFromColor(colorStr: string): "paper" | "cobalt" {
  const nums = colorStr.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (nums.length < 3) return "paper";
  const lum = (0.2126 * nums[0]! + 0.7152 * nums[1]! + 0.0722 * nums[2]!) / 255;
  return lum > 0.55 ? "cobalt" : "paper";
}

function nextFrame(win: Window): Promise<void> {
  return new Promise(resolve => {
    win.requestAnimationFrame(() => resolve());
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    window.setTimeout(resolve, ms);
  });
}

function statusLabel(status: DraftSlotStatus): string {
  switch (status) {
    case "fills-gap": return "Fills Gap";
    case "fits": return "Fits";
    case "underfilled": return "Underfilled";
    case "too-long": return "Too Long";
    case "spacing-issue": return "Spacing";
    case "needs-title": return "Needs Title";
  }
}

function flattenParagraph(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]*\n+[ \t]*/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

// --- Studio Application State -----------------------------------------------

const catalog: SiteCatalog = describeSiteCatalog(site);
const recipeGroups = groupRecipes(site);
const { regionArea } = structureAreaMap(site);
const regionByName = new Map<string, RegionCatalogEntry>(catalog.regions.map(r => [r.name, r]));
const poolByTag = new Map<string, PoolCatalogEntry>(catalog.pools.map(p => [p.tag, p]));
const regionLabels = new Map<string, string>([
  ...catalog.regions.map(r => [r.name, r.label] as const),
  ...catalog.flows.map(f => [f.name, f.label] as const),
]);
const measurer: Measurer = createMeasurer();

interface AppState {
  studioState: StudioStatePayload | null;
  snapshots: RegionGeometrySnapshot[];
  flowSnapshots: FlowGeometrySnapshot[];
  snapshotSurfaces: Map<string, "paper" | "cobalt">;
  audit: SiteAuditReport | null;
  scanning: boolean;
  scanDone: number;
  scanTotal: number;
  scanLabel: string;

  // Blueprint & Navigation
  activeRecipeBase: string;
  blueprintTall: boolean;
  poolFilter: "all" | "outstanding";
  selectedTag: string;
  selectedRegion: string | null;

  // Primary Drafting Workbench
  editingSourceId: string | null;
  draftIdAuto: boolean;
  draftNoteAuto: boolean;
  draftId: string;
  draftTags: string[];
  draftTitle: string;
  draftGroup: string;
  draftNote: string;
  draftBody: string;
  draftHyphenated: string;
  draftEvaluation: DraftEvaluation | null;
  selectedPreviewSlotKey: string | null;
  rotateVerticalToHorizontal: boolean;

  // UI feedback
  saving: boolean;
  formError: string | null;
  sourcesError: string | null;
  saveNotice: string | null;
  confirmDeleteId: string | null;

  // Workspace mode & Snippet-focused workbench
  workspaceMode: "sections" | "snippets";
  snippetSearch: string;
  snippetFilter: "all" | "unused" | "multi" | "versions";
  snippetSort: "length-asc" | "length-desc" | "used-desc" | "alpha";
  snippetEditingId: string | null;
  snippetIdAuto: boolean;
  snippetId: string;
  snippetTitle: string;
  snippetGroup: string;
  snippetNote: string;
  snippetBody: string;
  snippetHyphenated: string;
  snippetAllowedTags: string[];
  snippetEval: CrossSiteSnippetEvaluation | null;
  snippetPreviewTag: string | null;
  snippetPreviewSlotKey: string | null;
  snippetRotateVertical: boolean;
  snippetSaving: boolean;
  snippetError: string | null;
  snippetNotice: string | null;
  snippetConfirmDelete: boolean;
}

const initialGroup = recipeGroups[Math.min(recipeGroups.length - 1, 2)] ?? recipeGroups[0]!;
const initialPool = catalog.pools[0];

const app: AppState = {
  studioState: null,
  snapshots: [],
  flowSnapshots: [],
  snapshotSurfaces: new Map(),
  audit: null,
  scanning: false,
  scanDone: 0,
  scanTotal: 0,
  scanLabel: "",

  activeRecipeBase: initialGroup.baseName,
  blueprintTall: false,
  poolFilter: "all",
  selectedTag: initialPool?.tag ?? "",
  selectedRegion: initialPool?.regions[0] ?? null,

  editingSourceId: null,
  draftIdAuto: true,
  draftNoteAuto: true,
  draftId: "",
  draftTags: initialPool ? [initialPool.tag] : [],
  draftTitle: "",
  draftGroup: "",
  draftNote: "",
  draftBody: "",
  draftHyphenated: "",
  draftEvaluation: null,
  selectedPreviewSlotKey: null,
  rotateVerticalToHorizontal: false,

  saving: false,
  formError: null,
  sourcesError: null,
  saveNotice: null,
  confirmDeleteId: null,

  workspaceMode: location.hash === "#snippets" ? "snippets" : "sections",
  snippetSearch: "",
  snippetFilter: "all",
  snippetSort: "length-asc",
  snippetEditingId: null,
  snippetIdAuto: true,
  snippetId: "",
  snippetTitle: "",
  snippetGroup: "",
  snippetNote: "",
  snippetBody: "",
  snippetHyphenated: "",
  snippetAllowedTags: [],
  snippetEval: null,
  snippetPreviewTag: null,
  snippetPreviewSlotKey: null,
  snippetRotateVertical: false,
  snippetSaving: false,
  snippetError: null,
  snippetNotice: null,
  snippetConfirmDelete: false,
};

// --- DOM References ---------------------------------------------------------

const $ = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing Studio DOM element #${id}`);
  return node as T;
};

const elCoverageSummary = $<HTMLDivElement>("coverage-summary");
const elModeBtnSections = $<HTMLButtonElement>("mode-btn-sections");
const elModeBtnSnippets = $<HTMLButtonElement>("mode-btn-snippets");
const elModeSnippetsCount = $<HTMLSpanElement>("mode-snippets-count");
const elWorkspaceSections = $<HTMLElement>("workspace-sections");
const elWorkspaceSnippets = $<HTMLElement>("workspace-snippets");
const elRecipeSwitcher = $<HTMLElement>("recipe-switcher");
const elRescanBtn = $<HTMLButtonElement>("rescan-btn");
const elScanProgress = $<HTMLDivElement>("scan-progress");
const elScanProgressFill = $<HTMLDivElement>("scan-progress-fill");
const elScanProgressText = $<HTMLDivElement>("scan-progress-text");

const elBlueprintHost = $<HTMLDivElement>("blueprint-host");
const elBlueprintSubtitle = $<HTMLParagraphElement>("blueprint-subtitle");
const elPoolList = $<HTMLDivElement>("pool-list");
const elPoolsSubtitle = $<HTMLParagraphElement>("pools-subtitle");

const elSectionHeader = $<HTMLDivElement>("section-header");
const elTargetsCount = $<HTMLSpanElement>("targets-count");
const elTargetsList = $<HTMLDivElement>("targets-list");
const elSourcesFeedback = $<HTMLDivElement>("sources-feedback");
const elSourcesList = $<HTMLDivElement>("sources-list");
const elNewDraftBtn = $<HTMLButtonElement>("new-draft-btn");

const elDraftModeLabel = $<HTMLDivElement>("draft-mode-label");
const elWorkbenchTitle = $<HTMLHeadingElement>("workbench-title");
const elResetDraftBtn = $<HTMLButtonElement>("reset-draft-btn");
const elCoachingBanner = $<HTMLDivElement>("coaching-banner");
const elPreviewSlotSelect = $<HTMLSelectElement>("preview-slot-select");
const elPreviewRotateBtn = $<HTMLButtonElement>("preview-rotate-btn");
const elPreviewStage = $<HTMLDivElement>("preview-stage");

const elDraftForm = $<HTMLFormElement>("draft-form");
const elDraftId = $<HTMLInputElement>("draft-id");
const elDraftTags = $<HTMLInputElement>("draft-tags");
const elDraftGroup = $<HTMLInputElement>("draft-group");
const elDraftNote = $<HTMLInputElement>("draft-note");
const elDestinationsBar = $<HTMLDivElement>("destinations-bar");
const elDraftTitleGroup = $<HTMLDivElement>("draft-title-group");
const elDraftTitleLabel = $<HTMLSpanElement>("draft-title-label");
const elDraftTitleMetrics = $<HTMLSpanElement>("draft-title-metrics");
const elDraftTitle = $<HTMLInputElement>("draft-title");
const elDraftTitleMeter = $<HTMLDivElement>("draft-title-meter");
const elDraftBodyLabel = $<HTMLSpanElement>("draft-body-label");
const elDraftMetrics = $<HTMLSpanElement>("draft-metrics");
const elDraftBody = $<HTMLTextAreaElement>("draft-body");

const elFormFeedback = $<HTMLDivElement>("form-feedback");
const elSaveBtn = $<HTMLButtonElement>("save-btn");
const elSaveStatus = $<HTMLSpanElement>("save-status");
const elMatrixSummary = $<HTMLSpanElement>("matrix-summary");
const elMatrixBody = $<HTMLTableSectionElement>("matrix-body");
const elAuditIframe = $<HTMLIFrameElement>("audit-iframe");

// Snippets Mode DOM References
const elSnippetLibrarySub = $<HTMLParagraphElement>("snippet-library-sub");
const elSnippetNewBtn = $<HTMLButtonElement>("snippet-new-btn");
const elSnippetSearch = $<HTMLInputElement>("snippet-search");
const elSnippetSort = $<HTMLSelectElement>("snippet-sort");
const elSnippetList = $<HTMLDivElement>("snippet-list");
const elSnippetModeLabel = $<HTMLDivElement>("snippet-mode-label");
const elSnippetEditorTitle = $<HTMLHeadingElement>("snippet-editor-title");
const elSnippetNewVersionBtn = $<HTMLButtonElement>("snippet-new-version-btn");
const elSnippetDeleteBtn = $<HTMLButtonElement>("snippet-delete-btn");
const elSnippetClearBtn = $<HTMLButtonElement>("snippet-clear-btn");
const elSnippetVersionsBar = $<HTMLDivElement>("snippet-versions-bar");
const elSnippetImpactBanner = $<HTMLDivElement>("snippet-impact-banner");
const elSnippetForm = $<HTMLFormElement>("snippet-form");
const elSnippetTitleMetrics = $<HTMLSpanElement>("snippet-title-metrics");
const elSnippetTitle = $<HTMLInputElement>("snippet-title");
const elSnippetMetrics = $<HTMLSpanElement>("snippet-metrics");
const elSnippetBody = $<HTMLTextAreaElement>("snippet-body");
const elSnippetDestinationsBar = $<HTMLDivElement>("snippet-destinations-bar");
const elSnippetId = $<HTMLInputElement>("snippet-id");
const elSnippetGroup = $<HTMLInputElement>("snippet-group");
const elSnippetNote = $<HTMLInputElement>("snippet-note");
const elGroupsDatalist = $<HTMLDataListElement>("studio-groups-datalist");
const elSnippetSelectedTags = $<HTMLDivElement>("snippet-selected-tags");
const elSnippetFeedback = $<HTMLDivElement>("snippet-feedback");
const elSnippetSaveBtn = $<HTMLButtonElement>("snippet-save-btn");
const elSnippetSaveStatus = $<HTMLSpanElement>("snippet-save-status");
const elSnippetPreviewSlotSelect = $<HTMLSelectElement>("snippet-preview-slot-select");
const elSnippetPreviewRotateBtn = $<HTMLButtonElement>("snippet-preview-rotate-btn");
const elSnippetPreviewStage = $<HTMLDivElement>("snippet-preview-stage");
const elSnippetMatchesSub = $<HTMLParagraphElement>("snippet-matches-sub");
const elSnippetBlueprintHost = $<HTMLDivElement>("snippet-blueprint-host");
const elSnippetBlueprintSubtitle = $<HTMLParagraphElement>("snippet-blueprint-subtitle");
const elSnippetSelectGapsBtn = $<HTMLButtonElement>("snippet-select-gaps-btn");
const elSnippetClearTagsBtn = $<HTMLButtonElement>("snippet-clear-tags-btn");
const elSnippetAllowedCount = $<HTMLSpanElement>("snippet-allowed-count");
const elSnippetMatchesList = $<HTMLDivElement>("snippet-matches-list");

// --- API Helpers ------------------------------------------------------------

async function fetchStudioState(): Promise<StudioStatePayload> {
  const response = await fetch("/api/studio/state", { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Failed to load Studio state (HTTP ${response.status})`);
  }
  return response.json() as Promise<StudioStatePayload>;
}

const hyphenateCache = new Map<string, string>();

async function requestHyphenate(plainText: string, singleLine: boolean): Promise<string> {
  const key = `${singleLine ? "1" : "0"}:${plainText}`;
  const cached = hyphenateCache.get(key);
  if (cached !== undefined) return cached;
  if (!plainText.trim()) return "";
  try {
    const response = await fetch("/api/studio/hyphenate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: plainText, singleLine }),
    });
    if (!response.ok) return plainText;
    const data = await response.json() as HyphenateResponse;
    hyphenateCache.set(key, data.hyphenated);
    return data.hyphenated;
  } catch {
    return plainText;
  }
}

async function saveSourceApi(payload: { id: string; tags: string[]; title?: string; group?: string; note?: string; body: string }): Promise<SaveResponse> {
  const response = await fetch("/api/studio/save", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json() as SaveResponse | { error?: string };
  if (!response.ok || !("ok" in data)) {
    throw new Error(("error" in data && data.error) ? data.error : `Save failed (HTTP ${response.status})`);
  }
  return data;
}

async function deleteSourceApi(id: string): Promise<DeleteResponse> {
  const response = await fetch(`/api/studio/source/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  const data = await response.json() as DeleteResponse | { error?: string };
  if (!response.ok || !("ok" in data)) {
    throw new Error(("error" in data && data.error) ? data.error : `Delete failed (HTTP ${response.status})`);
  }
  return data;
}

// --- Live In-Browser Iframe Geometry Scanner --------------------------------

function loadProbeIframe(url: string): Promise<Window> {
  return new Promise((resolve, reject) => {
    const onLoad = (): void => {
      elAuditIframe.removeEventListener("load", onLoad);
      elAuditIframe.removeEventListener("error", onError);
      const win = elAuditIframe.contentWindow;
      if (!win) {
        reject(new Error("Audit iframe window unavailable."));
        return;
      }
      resolve(win);
    };
    const onError = (): void => {
      elAuditIframe.removeEventListener("load", onLoad);
      elAuditIframe.removeEventListener("error", onError);
      reject(new Error("Failed to load live site inside audit iframe."));
    };
    elAuditIframe.addEventListener("load", onLoad);
    elAuditIframe.addEventListener("error", onError);
    elAuditIframe.src = url;
  });
}

async function waitForProbeComposition(win: Window, timeoutMs = 8000): Promise<LabelComposition> {
  const start = performance.now();
  await win.document.fonts.ready;
  while (performance.now() - start < timeoutMs) {
    const comp = (win as Window & { labelComposition?: LabelComposition }).labelComposition;
    if (comp && comp.report()) {
      return comp;
    }
    await sleep(30);
  }
  throw new Error("Timed out waiting for live site composition inside audit iframe.");
}

/** Read settled RegionGeometrySnapshots and FlowGeometrySnapshots from the live iframe DOM at one viewport without mutating layout. */
function captureViewportSnapshots(
  win: Window,
  viewport: AuditViewport,
  textScale: number,
  activeRecipe: string,
): { snapshots: RegionGeometrySnapshot[]; flowSnapshots: FlowGeometrySnapshot[]; surfaces: Map<string, "paper" | "cobalt"> } {
  const doc = win.document;
  const recipeSpec = siteSpec.recipes.find(r => r.name === activeRecipe);
  const snapshots: RegionGeometrySnapshot[] = [];
  const flowSnapshots: FlowGeometrySnapshot[] = [];
  const surfaces = new Map<string, "paper" | "cobalt">();
  const lang = doc.documentElement.lang || "en";

  const elements = [...doc.querySelectorAll<HTMLElement>("[data-fit]")];
  for (const element of elements) {
    const regionName = element.dataset.fit;
    if (!regionName || !(regionName in siteSpec.regions)) continue;
    const def = siteSpec.regions[regionName]!;
    const computed = win.getComputedStyle(element);
    if (computed.display === "none" || element.getClientRects().length === 0) continue;

    const override = recipeSpec?.overrides?.[regionName];
    const key = slotKey(activeRecipe, [viewport.width, viewport.height], regionName);

    if (def.mode === "ribbon") {
      const svg = element.querySelector<SVGSVGElement>("[data-fit-ribbon]");
      const ribbonPath = element.querySelector<SVGGeometryElement>("[data-fit-ribbon-path]");
      const target = element.querySelector<SVGElement>("[data-fit-text]");
      if (!svg || !ribbonPath || !target || !def.ribbon) continue;

      const prevFontSize = target.style.fontSize;
      const prevLetterSpacing = target.style.letterSpacing;
      target.style.removeProperty("font-size");
      target.style.removeProperty("letter-spacing");
      const svgStyle = win.getComputedStyle(target);
      const cssSize = parseFloat(svgStyle.fontSize) || def.ribbon.fontSize;
      const cssTracking = parseFloat(svgStyle.letterSpacing) || 0;
      const { fontStyle, fontWeight, fontFamily, textTransform } = svgStyle;
      target.style.fontSize = prevFontSize;
      target.style.letterSpacing = prevLetterSpacing;

      const vbParts = (svg.getAttribute("viewBox") ?? def.ribbon.viewBox).trim().split(/\s+/).map(Number);
      const viewBoxWidth = Number.isFinite(vbParts[2]) && vbParts[2]! > 0 ? vbParts[2]! : def.ribbon.width;
      const activeInset = parseFloat(element.dataset.fitRibbonInset ?? "");
      const inset = Number.isFinite(activeInset) ? activeInset : def.ribbon.inset;
      const usableArc = Math.max(0, ribbonPath.getTotalLength() - 2 * inset);
      const renderedWidth = svg.getBoundingClientRect().width;
      const svgScale = renderedWidth > 0 ? renderedWidth / viewBoxWidth : 1;
      const [minSize, maxSize] = def.ribbon.fontSizeRange ?? [def.ribbon.fontSize * 0.8, def.ribbon.fontSize * 1.15];
      const size = clamp((def.ribbon.fontSize * textScale) / svgScale, minSize, maxSize);
      const baseTracking = (cssTracking / cssSize) * size;
      const profileName = def.profile && isProfileName(def.profile) ? def.profile : "label";

      const fitInput: FitInput = {
        name: regionName,
        mode: "line",
        profile: fitProfiles[profileName],
        style: { fontStyle, fontWeight, fontFamily, textTransform },
        size,
        baseTracking,
        baseLeading: 1,
        inline: usableArc,
        block: def.ribbon.bandHeight,
        lineBounds: null,
        optimizeBreaks: false,
        language: lang,
        sources: [],
      };
      snapshots.push(extractSnapshotFromRegion(regionName, fitInput, {
        spec: site,
        recipe: activeRecipe,
        viewport: [viewport.width, viewport.height],
        area: regionArea.get(regionName) ?? def.area ?? null,
        orientation: "horizontal",
        ribbon: { viewBoxWidth, inset },
      }));
      surfaces.set(key, "cobalt");
      continue;
    }

    const space = contentSize(computed);
    const size = parseFloat(computed.fontSize);
    const lineHeight = parseFloat(computed.lineHeight);
    if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(lineHeight) || lineHeight <= 0) continue;

    const mode = def.mode === "line" ? "line" : "block";
    const effectiveBlock = mode === "line" && space.block <= 1 ? lineHeight : space.block;
    if (space.inline <= 1 || effectiveBlock <= 1) continue;

    const profileName: FitProfileName = def.profile && isProfileName(def.profile) ? def.profile : "body";
    const specBounds = overrideLineBounds(override);
    const lineBounds = mode === "block" ? (specBounds ?? readLineBounds(computed)) : null;

    let orientation: Orientation = "horizontal";
    if (space.vertical) {
      const transform = computed.transform;
      orientation = transform && transform !== "none" ? "vertical-up" : "vertical-down";
    }

    const fitInput: FitInput = {
      name: regionName,
      mode,
      profile: fitProfiles[profileName],
      style: {
        fontStyle: computed.fontStyle,
        fontWeight: computed.fontWeight,
        fontFamily: computed.fontFamily,
        textTransform: computed.textTransform,
      },
      size,
      baseTracking: parseFloat(computed.letterSpacing) || 0,
      baseLeading: lineHeight / size,
      inline: space.inline,
      block: effectiveBlock,
      lineBounds: lineBounds
        ? { ...lineBounds, ...(override?.targetLines !== undefined ? { preferredLines: override.targetLines } : {}) }
        : null,
      optimizeBreaks: computed.textAlign === "justify",
      ...(def.trackToFill ? { trackToFill: true } : {}),
      language: lang,
      sources: [],
    };

    snapshots.push(extractSnapshotFromRegion(regionName, fitInput, {
      spec: site,
      recipe: activeRecipe,
      viewport: [viewport.width, viewport.height],
      area: regionArea.get(regionName) ?? def.area ?? null,
      orientation,
    }));
    surfaces.set(key, surfaceFromColor(computed.color));
  }

  // Capture dynamic modular flow stacks ([data-fit-flow]).
  for (const flowEl of doc.querySelectorAll<HTMLElement>("[data-fit-flow]")) {
    const flowName = flowEl.dataset.fitFlow;
    const flowDef = flowName ? siteSpec.flows?.[flowName] : undefined;
    if (!flowName || !flowDef) continue;
    const containerStyle = win.getComputedStyle(flowEl);
    if (containerStyle.display === "none" || flowEl.getClientRects().length === 0) continue;
    const space = contentSize(containerStyle);
    if (space.inline <= 1 || space.block <= 1) continue;

    const headingEl = flowEl.querySelector<HTMLElement>("[data-fit-flow-heading]");
    const bodyEl = flowEl.querySelector<HTMLElement>("[data-fit-flow-body]");
    if (!headingEl || !bodyEl) continue;
    const hStyle = win.getComputedStyle(headingEl);
    const bStyle = win.getComputedStyle(bodyEl);
    const hSize = parseFloat(hStyle.fontSize);
    const hLineHeight = parseFloat(hStyle.lineHeight);
    const bSize = parseFloat(bStyle.fontSize);
    const bLineHeight = parseFloat(bStyle.lineHeight);
    if (!Number.isFinite(hSize) || hSize <= 0 || !Number.isFinite(bSize) || bSize <= 0) continue;

    const hrEl = flowEl.querySelector<HTMLElement>(".wing-divider");
    const hrStyle = hrEl ? win.getComputedStyle(hrEl) : null;
    const dividerHeight = hrStyle ? outerBlockSize(hrStyle, parseFloat(hrStyle.height) || 0) : 1;
    const gap = parseFloat(containerStyle.rowGap) || parseFloat(containerStyle.gap) || 0;
    const hOuterHeight = hLineHeight
      + (parseFloat(hStyle.paddingTop) || 0) + (parseFloat(hStyle.paddingBottom) || 0)
      + (parseFloat(hStyle.borderTopWidth) || 0) + (parseFloat(hStyle.borderBottomWidth) || 0)
      + (parseFloat(hStyle.marginTop) || 0) + (parseFloat(hStyle.marginBottom) || 0);
    const bOuterEdges = (parseFloat(bStyle.paddingTop) || 0) + (parseFloat(bStyle.paddingBottom) || 0)
      + (parseFloat(bStyle.borderTopWidth) || 0) + (parseFloat(bStyle.borderBottomWidth) || 0)
      + (parseFloat(bStyle.marginTop) || 0) + (parseFloat(bStyle.marginBottom) || 0);

    const bodyProfileName: FitProfileName = flowDef.bodyProfile && isProfileName(flowDef.bodyProfile) ? flowDef.bodyProfile : "note";
    const hProfileName: FitProfileName = flowDef.headingProfile && isProfileName(flowDef.headingProfile) ? flowDef.headingProfile : "label";

    flowSnapshots.push({
      flow: flowName,
      recipe: activeRecipe,
      viewport: [viewport.width, viewport.height],
      area: flowDef.area,
      tags: flowDef.tags,
      minItems: flowDef.minItems ?? 1,
      maxItems: flowDef.maxItems ?? 5,
      ...(flowDef.itemCounts ? { itemCounts: flowDef.itemCounts } : {}),
      inline: space.inline,
      block: space.block,
      gap,
      dividerHeight,
      heading: {
        style: {
          fontStyle: hStyle.fontStyle,
          fontWeight: hStyle.fontWeight,
          fontFamily: hStyle.fontFamily,
          textTransform: hStyle.textTransform,
        },
        size: hSize,
        baseTracking: parseFloat(hStyle.letterSpacing) || 0,
        baseLeading: hLineHeight / hSize,
        profile: fitProfiles[hProfileName],
        language: lang,
        outerHeight: hOuterHeight,
      },
      body: {
        style: {
          fontStyle: bStyle.fontStyle,
          fontWeight: bStyle.fontWeight,
          fontFamily: bStyle.fontFamily,
          textTransform: bStyle.textTransform,
        },
        size: bSize,
        baseTracking: parseFloat(bStyle.letterSpacing) || 0,
        baseLeading: bLineHeight / bSize,
        profile: fitProfiles[bodyProfileName],
        optimizeBreaks: bStyle.textAlign === "justify",
        language: lang,
        outerEdges: bOuterEdges,
      },
    });
  }

  return { snapshots, flowSnapshots, surfaces };
}

let activeScanToken = 0;

async function scanLiveLayout(forceReload = false): Promise<void> {
  const token = ++activeScanToken;
  const viewports = auditViewportsForSpec(site);

  app.scanning = true;
  app.scanDone = 0;
  app.scanTotal = viewports.length;
  app.scanLabel = "Loading live site in hidden audit viewport…";
  renderHeaderAndScanBar();

  try {
    // Probe geometry against demo copy so every section keeps its full designed
    // dimensions even if the author deletes all real snippets for a section.
    const url = forceReload ? `/?mode=demo&_scan=${Date.now()}` : "/?mode=demo";
    const win = await loadProbeIframe(url);
    if (token !== activeScanToken) return;
    const composition = await waitForProbeComposition(win);
    if (token !== activeScanToken) return;

    const allSnapshots: RegionGeometrySnapshot[] = [];
    const allFlowSnapshots: FlowGeometrySnapshot[] = [];
    const allSurfaces = new Map<string, "paper" | "cobalt">();

    for (let i = 0; i < viewports.length; i++) {
      if (token !== activeScanToken) return;
      const vp = viewports[i]!;
      app.scanDone = i;
      app.scanLabel = `Measuring ${i + 1}/${viewports.length}: ${vp.recipe} (${vp.width}×${vp.height})`;
      renderHeaderAndScanBar();

      elAuditIframe.style.width = `${vp.width}px`;
      elAuditIframe.style.height = `${vp.height}px`;
      await nextFrame(win);
      let report = composition.refit();
      if (report.layout !== vp.recipe) {
        await nextFrame(win);
        report = composition.refit();
      }
      const activeRecipe = report.layout || vp.recipe;
      const { snapshots, flowSnapshots, surfaces } = captureViewportSnapshots(win, vp, report.textScale, activeRecipe);
      for (const snap of snapshots) allSnapshots.push(snap);
      for (const fsnap of flowSnapshots) allFlowSnapshots.push(fsnap);
      for (const [k, v] of surfaces) allSurfaces.set(k, v);
    }

    if (token !== activeScanToken) return;
    app.snapshots = allSnapshots;
    app.flowSnapshots = allFlowSnapshots;
    app.snapshotSurfaces = allSurfaces;
    app.scanDone = viewports.length;
    app.scanning = false;
    recomputeAuditInMemory();
    await triggerLiveEvaluation(true);
    if (app.workspaceMode === "snippets") {
      await triggerSnippetEvaluation(true);
    }
    renderAll();
  } catch (error) {
    if (token !== activeScanToken) return;
    app.scanning = false;
    app.scanLabel = error instanceof Error ? error.message : String(error);
    renderHeaderAndScanBar();
  }
}

const bucketSuggestionsCache = new Map<string, Map<string, BucketSuggestion[]>>();

function recomputeAuditInMemory(): void {
  bucketSuggestionsCache.clear();
  if (!app.studioState || !app.snapshots.length) {
    app.audit = null;
    return;
  }
  app.audit = runSiteAudit(site, app.snapshots, app.studioState.compiled, measurer, app.flowSnapshots);
}

function getBucketSuggestionsForPool(poolTag: string): Map<string, BucketSuggestion[]> {
  if (!app.audit || !app.studioState || !app.snapshots.length) return new Map();
  const cacheKey = `${app.audit.generatedAt}:${poolTag}`;
  const cached = bucketSuggestionsCache.get(cacheKey);
  if (cached) return cached;
  const computed = suggestSourcesForPoolBuckets(
    poolTag,
    site,
    app.snapshots,
    app.audit,
    app.studioState.compiled,
    measurer,
  );
  bucketSuggestionsCache.set(cacheKey, computed);
  return computed;
}

async function handleAddTagToSource(sourceId: string, tag: string, button?: HTMLButtonElement): Promise<void> {
  const source = app.studioState?.sources.find(s => s.id === sourceId);
  if (!source || source.tags.includes(tag)) return;
  app.sourcesError = null;
  app.formError = null;
  app.saveNotice = null;
  if (button) {
    button.disabled = true;
    button.textContent = "Adding…";
  }
  try {
    const nextTags = [...source.tags, tag];
    const res = await saveSourceApi({
      id: source.id,
      tags: nextTags,
      ...(source.title ? { title: source.title } : {}),
      ...(source.group ? { group: source.group } : {}),
      ...(source.note ? { note: source.note } : {}),
      body: source.body,
    });
    app.studioState = res.state;
    app.saveNotice = `Added #${tag} to ${source.id}.md`;
    recomputeAuditInMemory();
    await triggerLiveEvaluation(true);
    if (app.workspaceMode === "snippets") {
      await triggerSnippetEvaluation(true);
    }
    renderAll();
  } catch (error) {
    if (button) {
      button.disabled = false;
      button.textContent = `+ Add #${tag}`;
    }
    app.sourcesError = error instanceof Error ? error.message : String(error);
    renderAuditCenterPane();
  }
}

// --- Paired Module & Selection Helpers --------------------------------------

function activeRecipeName(): string {
  const group = recipeGroups.find(g => g.baseName === app.activeRecipeBase) ?? recipeGroups[0]!;
  if (app.blueprintTall && group.tall) return group.tall.name;
  return group.standard.name;
}

const headingRegionByBody = new Map<string, string>();
for (const [regionName, def] of Object.entries(siteSpec.regions)) {
  if (def.titleOf) headingRegionByBody.set(def.titleOf, regionName);
}

function pairedHeadingSnapshotsForTags(tags: readonly string[]): RegionGeometrySnapshot[] {
  const headingRegions = new Set<string>();
  for (const tag of tags) {
    const pool = poolByTag.get(tag);
    if (!pool) continue;
    for (const h of pool.pairedHeadingRegions) headingRegions.add(h);
  }
  if (!headingRegions.size) return [];
  return app.snapshots.filter(snap => headingRegions.has(snap.region));
}

function pairedHeadingSnapshotFor(bodySnap: RegionGeometrySnapshot): RegionGeometrySnapshot | null {
  const headingRegion = headingRegionByBody.get(bodySnap.region);
  if (!headingRegion) return null;
  return app.snapshots.find(
    snap => snap.region === headingRegion
      && snap.recipe === bodySnap.recipe
      && snap.viewport[0] === bodySnap.viewport[0]
      && snap.viewport[1] === bodySnap.viewport[1],
  ) ?? null;
}

function buildPairedTitlePreview(bodySnap: RegionGeometrySnapshot, rawTitle: string): PreviewPairedTitle | undefined {
  const headingSnap = pairedHeadingSnapshotFor(bodySnap);
  if (!headingSnap) return undefined;
  const text = rawTitle.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  let tracking = headingSnap.baseTracking;
  let measuredInline = 0;
  let overflows = false;
  if (text) {
    const hFit = fitCandidates(snapshotToFitInput(headingSnap, [{ id: "__title_preview__", text }]), measurer);
    if (hFit) {
      tracking = hFit.tracking;
      measuredInline = hFit.inline;
    } else {
      measuredInline = measurer.unwrappedWidth({
        text,
        style: headingSnap.style,
        size: headingSnap.size,
        tracking: headingSnap.baseTracking,
        width: headingSnap.inline,
        language: headingSnap.language,
      });
      overflows = measuredInline > headingSnap.inline;
    }
  }
  return {
    text,
    size: headingSnap.size,
    inline: headingSnap.inline,
    tracking,
    style: headingSnap.style,
    measuredInline,
    overflows,
  };
}

function activeTagsRequireTitle(tags: readonly string[]): "all" | "some" | "none" {
  let some = false;
  let all = tags.length > 0;
  for (const tag of tags) {
    const req = poolByTag.get(tag)?.requiresTitle ?? "none";
    if (req !== "none") some = true;
    if (req !== "all") all = false;
  }
  return all ? "all" : some ? "some" : "none";
}

function requiredDestinationsForTags(tags: readonly string[]): string[] {
  const dests = new Set<string>();
  for (const region of catalog.regions) {
    if (region.tags.some(t => tags.includes(t)) && region.requiredDestinations) {
      for (const d of region.requiredDestinations) dests.add(d);
    }
  }
  return [...dests];
}

function isSingleLineForTags(tags: readonly string[]): boolean {
  const matching = catalog.pools.filter(p => tags.includes(p.tag));
  return matching.length > 0 && matching.every(p => p.mode !== "block");
}

function suggestSlugForTag(tag: string, suffix = "new"): string {
  const existing = new Set((app.studioState?.sources ?? []).map(s => s.id));
  const base = slugify(`${tag}-${suffix}`) || "draft";
  if (!existing.has(base)) return base;
  for (let i = 2; i < 99; i++) {
    const candidate = `${base}-${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base}-${Date.now() % 1000}`;
}

function selectPoolOrRegion(tag: string, regionName: string | null = null): void {
  const prevTag = app.selectedTag;
  app.selectedTag = tag;
  const pool = poolByTag.get(tag);
  app.selectedRegion = regionName ?? pool?.regions[0] ?? null;
  app.confirmDeleteId = null;
  app.sourcesError = null;

  // Keep the workbench tags & auto-suggested slug aligned when navigating sections
  // (unless actively editing an existing saved file or composing in-place in the same section).
  if (!app.editingSourceId && (prevTag !== tag || !app.draftBody.trim())) {
    app.draftTags = tag ? [tag] : [];
    if (app.draftIdAuto || !app.draftId.trim()) {
      app.draftId = tag ? suggestSlugForTag(tag, "draft") : "";
      app.draftIdAuto = true;
    }
    if (app.draftNoteAuto) {
      app.draftNote = "";
    }
    syncFormInputsFromState();
  }

  // Update preview slot selection if current slot doesn't belong to active tags
  ensureValidPreviewSlot();
  renderAll();
  const activePoolEl = elPoolList.querySelector<HTMLElement>(".studio-pool-item.is-selected");
  activePoolEl?.scrollIntoView({ block: "nearest" });
  void triggerLiveEvaluation(true);
}

function effectiveGroupOf(source: { readonly id: string; readonly group: string | null }): string {
  return source.group || source.id;
}

function sourceFamilies(): Map<string, StudioSourceRecord[]> {
  const map = new Map<string, StudioSourceRecord[]>();
  for (const source of app.studioState?.sources ?? []) {
    const key = effectiveGroupOf(source);
    const list = map.get(key) ?? [];
    list.push(source);
    map.set(key, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => a.chars - b.chars || a.id.localeCompare(b.id));
  }
  return map;
}

function suggestVersionSlug(groupSlug: string): string {
  const existing = new Set((app.studioState?.sources ?? []).map(s => s.id));
  const base = slugify(groupSlug) || "snippet";
  for (let i = 2; i < 99; i++) {
    const candidate = `${base}-v${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base}-v${Date.now() % 1000}`;
}

function renderGroupsDatalist(): void {
  const families = sourceFamilies();
  const keys = [...families.keys()].sort();
  elGroupsDatalist.replaceChildren(
    ...keys.map(key => {
      const opt = document.createElement("option");
      const count = families.get(key)?.length ?? 1;
      opt.value = key;
      opt.label = count > 1 ? `${key} (${count} versions)` : key;
      return opt;
    }),
  );
}

function startNewVersionInSection(source: StudioSourceRecord): void {
  const group = effectiveGroupOf(source);
  app.editingSourceId = null;
  app.draftIdAuto = false;
  app.draftId = suggestVersionSlug(group);
  app.draftTags = [...source.tags];
  app.draftTitle = source.title ?? "";
  app.draftGroup = group;
  app.draftNote = source.note ?? "";
  app.draftBody = source.body;
  app.formError = null;
  app.saveNotice = `Drafting a new length version of "${group}" — trim or expand text, then Save.`;
  syncFormInputsFromState();
  ensureValidPreviewSlot();
  renderAll();
  void triggerLiveEvaluation(true);
  elDraftBody.focus();
}

function startNewVersionInSnippets(): void {
  const existing = app.snippetEditingId
    ? (app.studioState?.sources ?? []).find(s => s.id === app.snippetEditingId) ?? null
    : null;
  const group = app.snippetGroup.trim()
    || (existing ? effectiveGroupOf(existing) : (app.snippetId.trim() || slugFromSnippetText(app.snippetBody, app.snippetAllowedTags[0])));
  app.snippetEditingId = null;
  app.snippetIdAuto = false;
  app.snippetGroup = group;
  app.snippetId = suggestVersionSlug(group);
  app.snippetError = null;
  app.snippetNotice = `Drafting a new length version of "${group}" — trim or expand text; only 1 version displays at a time.`;
  app.snippetConfirmDelete = false;
  syncSnippetInputsFromState();
  void triggerSnippetEvaluation(true);
  renderSnippetsWorkspace();
  elSnippetBody.focus();
}

function startDraftForBucket(bucket: LengthBucket): void {
  app.editingSourceId = null;
  app.draftTags = [bucket.tag];
  app.draftId = suggestSlugForTag(bucket.tag, bucket.flexibleWidth ? "title" : `${bucket.minChars}c`);
  app.draftIdAuto = true;
  app.draftNoteAuto = true;
  app.draftTitle = "";
  app.draftGroup = "";
  app.draftNote = bucket.flexibleWidth
    ? `Flexible-width title (up to ~${bucket.maxChars} chars)`
    : `Target ${bucket.minChars}–${bucket.maxChars} chars${bucket.targetLines ? ` (${bucket.targetLines[0]}–${bucket.targetLines[1]} lines)` : ""}`;
  app.draftBody = "";
  app.draftHyphenated = "";
  app.formError = null;
  app.saveNotice = null;

  const firstSample = bucket.sampleSlots[0];
  if (firstSample) {
    app.selectedPreviewSlotKey = slotKey(firstSample.recipe, firstSample.viewport, firstSample.region);
    app.selectedRegion = firstSample.region;
  }
  syncFormInputsFromState();
  renderAll();
  void triggerLiveEvaluation(true);
  if (activeTagsRequireTitle(app.draftTags) !== "none") elDraftTitle.focus();
  else elDraftBody.focus();
}

function startNewDraftForPool(tag: string): void {
  app.editingSourceId = null;
  app.draftTags = [tag];
  app.draftId = suggestSlugForTag(tag, "draft");
  app.draftIdAuto = true;
  app.draftTitle = "";
  app.draftGroup = "";
  app.draftNote = "";
  app.draftBody = "";
  app.draftHyphenated = "";
  app.formError = null;
  app.saveNotice = null;
  syncFormInputsFromState();
  ensureValidPreviewSlot();
  renderAll();
  void triggerLiveEvaluation(true);
  if (activeTagsRequireTitle(app.draftTags) !== "none") elDraftTitle.focus();
  else elDraftBody.focus();
}

function loadSourceForEditing(source: StudioSourceRecord): void {
  app.editingSourceId = source.id;
  app.draftId = source.id;
  app.draftIdAuto = false;
  app.draftTags = [...source.tags];
  app.draftTitle = source.title ?? "";
  app.draftGroup = source.group ?? "";
  app.draftNote = source.note ?? "";
  app.draftBody = source.body;
  app.formError = null;
  app.saveNotice = null;
  syncFormInputsFromState();
  ensureValidPreviewSlot();
  renderAll();
  void triggerLiveEvaluation(true);
  elDraftBody.focus();
}

function syncFormInputsFromState(): void {
  elDraftId.value = app.draftId;
  elDraftTags.value = app.draftTags.join(", ");
  elDraftTitle.value = app.draftTitle;
  elDraftGroup.value = app.draftGroup;
  elDraftNote.value = app.draftNote;
  elDraftBody.value = app.draftBody;
}

// --- Live Debounced Hyphenation + Pretext Evaluation (< 20ms) ---------------

let evalTimer: number | undefined;
let evalSequence = 0;

function scheduleLiveEvaluation(): void {
  if (evalTimer !== undefined) window.clearTimeout(evalTimer);
  evalTimer = window.setTimeout(() => {
    evalTimer = undefined;
    void triggerLiveEvaluation(false);
  }, 80);
}

async function triggerLiveEvaluation(immediate: boolean): Promise<void> {
  if (immediate && evalTimer !== undefined) {
    window.clearTimeout(evalTimer);
    evalTimer = undefined;
  }
  const seq = ++evalSequence;

  const parsedPrimary = parseDraftMarkup(app.draftBody);
  const primarySingleLine = isSingleLineForTags(app.draftTags);
  const hyphenatedPrimary = parsedPrimary.plain
    ? await requestHyphenate(parsedPrimary.plain, primarySingleLine)
    : "";

  if (seq !== evalSequence) return;
  app.draftHyphenated = hyphenatedPrimary;

  if (app.audit && app.snapshots.length) {
    app.draftEvaluation = evaluateDraft(
      {
        text: hyphenatedPrimary,
        title: app.draftTitle,
        group: app.draftGroup.trim() || undefined,
        tags: app.draftTags,
        id: app.draftId || "__draft__",
        destinations: parsedPrimary.destinations,
      },
      app.snapshots,
      app.audit,
      measurer,
    );
  } else {
    app.draftEvaluation = null;
  }

  ensureValidPreviewSlot();
  renderWorkbenchLive();
}

function matchingSnapshotsForDraft(): RegionGeometrySnapshot[] {
  const tags = app.draftTags.length ? app.draftTags : (app.selectedTag ? [app.selectedTag] : []);
  return app.snapshots.filter(snap => snap.tags.some(t => tags.includes(t)));
}

function ensureValidPreviewSlot(): void {
  const matching = matchingSnapshotsForDraft();
  if (!matching.length) {
    app.selectedPreviewSlotKey = null;
    return;
  }
  if (app.selectedPreviewSlotKey && matching.some(s => slotKey(s.recipe, s.viewport, s.region) === app.selectedPreviewSlotKey)) {
    return;
  }
  // Prefer an uncovered slot for the selectedRegion, then any uncovered slot, then selectedRegion, then first.
  const auditMap = new Map((app.audit?.slots ?? []).map(s => [slotKey(s.snapshot.recipe, s.snapshot.viewport, s.snapshot.region), s]));
  const pick =
    matching.find(s => s.region === app.selectedRegion && auditMap.get(slotKey(s.recipe, s.viewport, s.region))?.status !== "covered")
    ?? matching.find(s => auditMap.get(slotKey(s.recipe, s.viewport, s.region))?.status !== "covered")
    ?? matching.find(s => s.region === app.selectedRegion)
    ?? matching[0]!;
  app.selectedPreviewSlotKey = slotKey(pick.recipe, pick.viewport, pick.region);
}

// --- Rendering Functions ----------------------------------------------------

function computeRegionTones(): Map<string, CoverageTone> {
  const tones = new Map<string, CoverageTone>();
  if (!app.audit) return tones;

  // Group slots by region across ALL audited viewports (or prioritize current recipe if visible).
  const byRegion = new Map<string, { covered: number; underfilled: number; noFit: number }>();
  for (const slot of app.audit.slots) {
    const entry = byRegion.get(slot.snapshot.region) ?? { covered: 0, underfilled: 0, noFit: 0 };
    if (slot.status === "covered") entry.covered++;
    else if (slot.status === "underfilled") entry.underfilled++;
    else entry.noFit++;
    byRegion.set(slot.snapshot.region, entry);
  }

  for (const [region, counts] of byRegion) {
    if (counts.noFit > 0 && counts.covered === 0) tones.set(region, "missing");
    else if (counts.noFit > 0 || counts.underfilled > 0) tones.set(region, counts.covered > 0 ? "partial" : "missing");
    else tones.set(region, "covered");
  }
  for (const [regionName, def] of Object.entries(siteSpec.regions)) {
    if (def.titleOf && tones.has(def.titleOf)) {
      tones.set(regionName, tones.get(def.titleOf)!);
    }
  }
  return tones;
}

function poolCoverageTone(poolAudit: PoolAudit | undefined): CoverageTone {
  if (!poolAudit || poolAudit.totalSlots === 0) return "neutral";
  if (poolAudit.coveredSlots >= poolAudit.totalSlots && poolAudit.buckets.length === 0) return "covered";
  if (poolAudit.coveredSlots === 0) return "missing";
  return "partial";
}

function renderHeaderAndScanBar(): void {
  // Coverage pill
  const dot = elCoverageSummary.querySelector<HTMLElement>(".studio-coverage-pill__dot")!;
  const label = elCoverageSummary.querySelector<HTMLElement>(".studio-coverage-pill__label")!;
  if (app.scanning) {
    dot.dataset.tone = "scanning";
    label.textContent = `Scanning layout (${app.scanDone}/${app.scanTotal})…`;
  } else if (app.audit) {
    const outstandingTexts = app.audit.pools.reduce(
      (sum, pool) => sum + pool.buckets.reduce((bSum, b) => bSum + b.outstandingCount, 0),
      0,
    );
    const pct = app.audit.totalSlots > 0 ? Math.round((app.audit.coveredSlots / app.audit.totalSlots) * 100) : 100;
    dot.dataset.tone = outstandingTexts === 0
      ? "covered"
      : pct >= 70 ? "partial" : "missing";
    label.textContent = outstandingTexts === 0
      ? `100% covered · 0 snippets left`
      : `${pct}% covered · ${outstandingTexts} snippet${outstandingTexts === 1 ? "" : "s"} left`;
    elCoverageSummary.title = `${app.audit.coveredSlots} of ${app.audit.totalSlots} audited (viewport × section) boxes covered across ${app.audit.viewports.length} screen sizes.`;
  } else {
    dot.dataset.tone = "neutral";
    label.textContent = app.scanLabel || "Ready";
  }

  // Scan progress bar
  elScanProgress.hidden = !app.scanning;
  if (app.scanning) {
    const pct = app.scanTotal > 0 ? Math.round((app.scanDone / app.scanTotal) * 100) : 10;
    elScanProgressFill.style.width = `${Math.max(6, pct)}%`;
    elScanProgressText.textContent = app.scanLabel;
  }
  elRescanBtn.disabled = app.scanning;
  elRescanBtn.textContent = app.scanning ? "Scanning…" : "Re-scan Layout";
}

function renderRecipeBar(): void {
  const tabs = document.createElement("div");
  tabs.className = "studio-recipe-tabs";
  for (const group of recipeGroups) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "studio-recipe-tab";
    if (group.baseName === app.activeRecipeBase) btn.classList.add("is-active");
    btn.textContent = group.baseName;
    btn.addEventListener("click", () => {
      app.activeRecipeBase = group.baseName;
      renderRecipeBar();
      renderBlueprintPane();
    });
    tabs.appendChild(btn);
  }

  const children: HTMLElement[] = [tabs];
  const activeGroup = recipeGroups.find(g => g.baseName === app.activeRecipeBase);
  const anyTall = recipeGroups.some(g => g.tall !== null);
  if (anyTall) {
    const tallBtn = document.createElement("button");
    tallBtn.type = "button";
    tallBtn.className = "studio-tall-toggle";
    if (app.blueprintTall && activeGroup?.tall) tallBtn.classList.add("is-active");
    tallBtn.disabled = !activeGroup?.tall;
    tallBtn.innerHTML = `<span class="studio-tall-toggle__box" aria-hidden="true"></span><span>Tall</span>`;
    tallBtn.title = activeGroup?.tall
      ? `Toggle tall viewport variant (height ≥ ${activeGroup.tall.minHeight}px)`
      : "No tall variant for this recipe";
    tallBtn.addEventListener("click", () => {
      app.blueprintTall = !app.blueprintTall;
      renderRecipeBar();
      renderBlueprintPane();
    });
    children.push(tallBtn);
  }

  elRecipeSwitcher.replaceChildren(...children);
}

function renderBlueprintPane(): void {
  const recipeName = activeRecipeName();
  const regionTones = computeRegionTones();
  const selectedTags = new Set(app.selectedTag ? [app.selectedTag] : []);

  renderBlueprint({
    container: elBlueprintHost,
    spec: site,
    recipeName,
    regionLabels,
    regionTones,
    selectedRegion: app.selectedRegion,
    selectedTags,
    onSelectRegion: (regionName) => {
      const flowDef = siteSpec.flows?.[regionName];
      if (flowDef) {
        selectPoolOrRegion(flowDef.tags[0] ?? app.selectedTag, regionName);
        return;
      }
      const def = siteSpec.regions[regionName];
      if (def?.titleOf) {
        const partner = siteSpec.regions[def.titleOf];
        const tag = partner?.tags[0] ?? app.selectedTag;
        selectPoolOrRegion(tag, def.titleOf);
        return;
      }
      const tag = def?.tags[0] ?? app.selectedTag;
      selectPoolOrRegion(tag, regionName);
    },
  });

  const activeRegionLabel = app.selectedRegion ? regionLabels.get(app.selectedRegion) : null;
  elBlueprintSubtitle.textContent = activeRegionLabel
    ? `Selected: ${activeRegionLabel}`
    : "Click any box to inspect or draft copy";
}

function renderPoolNavigator(): void {
  const auditByTag = new Map((app.audit?.pools ?? []).map(p => [p.tag, p]));
  const pairedRegions = new Set(catalog.pairs.flatMap(p => [p.heading, p.body]));

  const items: HTMLElement[] = [];
  let shownCount = 0;

  for (const pool of catalog.pools) {
    const poolAudit = auditByTag.get(pool.tag);
    const outstandingTexts = poolAudit
      ? poolAudit.buckets.reduce((sum, b) => sum + b.outstandingCount, 0)
      : 0;
    const tone = poolCoverageTone(poolAudit);

    if (app.poolFilter === "outstanding" && outstandingTexts === 0 && tone === "covered") {
      continue;
    }
    shownCount++;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "studio-pool-item";
    if (pool.tag === app.selectedTag) btn.classList.add("is-selected");

    const title = poolDisplayTitle(pool, regionByName);
    const hasPair = pool.regions.some(r => pairedRegions.has(r));

    const badgeText = !poolAudit
      ? "…"
      : outstandingTexts > 0
        ? `${outstandingTexts} needed`
        : "✓ Covered";

    const metaParts: string[] = [`#${pool.tag}`];
    if (pool.maxSimultaneous > 1) metaParts.push(`Needs ${pool.maxSimultaneous} distinct`);
    if (pool.flexibleWidth) metaParts.push("Flexible width");
    if (hasPair) metaParts.push("Paired");

    btn.innerHTML = `
      <div class="studio-pool-item__top">
        <span class="studio-pool-item__name">${escapeHtml(title)}</span>
        <span class="studio-pill" data-tone="${tone}">${escapeHtml(badgeText)}</span>
      </div>
      <div class="studio-pool-item__meta">
        ${metaParts.map(m => `<span>${escapeHtml(m)}</span>`).join(" · ")}
      </div>
    `;
    btn.addEventListener("click", () => selectPoolOrRegion(pool.tag, pool.regions[0] ?? null));
    items.push(btn);
  }

  elPoolsSubtitle.textContent = `${shownCount} of ${catalog.pools.length} content pools`;
  if (!items.length) {
    elPoolList.innerHTML = `<div class="studio-empty-state" data-tone="covered">Every section is covered! Switch to “All” to browse existing copy.</div>`;
  } else {
    elPoolList.replaceChildren(...items);
  }
}

function renderAuditCenterPane(): void {
  const pool = poolByTag.get(app.selectedTag);
  const poolAudit = app.audit?.pools.find(p => p.tag === app.selectedTag);
  const focusedRegion = (app.selectedRegion ? regionByName.get(app.selectedRegion) : null)
    ?? (pool?.regions[0] ? regionByName.get(pool.regions[0]) : null);

  if (!pool) {
    elSectionHeader.innerHTML = `<p class="studio-section-hero__desc">Select a section on the left to inspect coverage.</p>`;
    elTargetsList.replaceChildren();
    elSourcesList.replaceChildren();
    return;
  }

  const title = focusedRegion && pool.regions.length === 1
    ? focusedRegion.label
    : poolDisplayTitle(pool, regionByName);
  const manifestDesc = app.studioState?.manifest.tags[pool.tag] ?? "";
  const description = focusedRegion?.description || manifestDesc;
  const activeRecipes = [...new Set(pool.regions.flatMap(r => regionByName.get(r)?.recipes ?? []))];

  const eyebrowChips: string[] = [
    `<span class="studio-pill" data-tone="cobalt">tag: ${escapeHtml(pool.tag)}</span>`,
    `<span class="studio-mono-badge">${pool.regions.map(r => escapeHtml(r)).join(", ")}</span>`,
  ];
  if (pool.maxSimultaneous > 1) {
    eyebrowChips.push(`<span class="studio-pill" data-tone="partial">Needs ${pool.maxSimultaneous} distinct (${escapeHtml(pool.maxSimultaneousRecipe)})</span>`);
  }

  let calloutHtml = "";
  if (pool.flexibleWidth) {
    calloutHtml = `<div class="studio-section-hero__callout">Title length is flexible — any single-line text up to the narrowest column width fits cleanly without being flagged as underfilled.</div>`;
  }
  if (pool.requiresTitle === "all") {
    calloutHtml += `<div class="studio-section-hero__callout"><strong>Title + Body stored together:</strong> each snippet carries both its heading (<code class="studio-inline-code">title:</code>) and body in one file so titles always stay paired with their copy.</div>`;
  } else if (pool.requiresTitle === "some") {
    calloutHtml += `<div class="studio-section-hero__callout"><strong>Optional Title + Body:</strong> add a heading (<code class="studio-inline-code">title:</code>) to fill titled inner wing modules and dynamically stacked outer broadside columns; untitled snippets fill the unpaired upper wing slots.</div>`;
  }

  elSectionHeader.innerHTML = `
    <div class="studio-section-hero__eyebrow">${eyebrowChips.join(" ")}</div>
    <h2 class="studio-section-hero__title">${escapeHtml(title)}</h2>
    ${focusedRegion && pool.regions.length > 1 ? `<div class="studio-mono-badge">Focused slot: ${escapeHtml(focusedRegion.label)} (${escapeHtml(focusedRegion.name)})</div>` : ""}
    <p class="studio-section-hero__desc">${escapeHtml(description)}</p>
    ${calloutHtml}
    <div class="studio-section-hero__recipes">
      <span class="studio-micro-label">Recipes:</span>
      ${activeRecipes.map(r => `<span class="studio-pill">${escapeHtml(r)}</span>`).join("")}
    </div>
  `;

  elSectionHeader.querySelector<HTMLButtonElement>("[data-jump-partner]")?.addEventListener("click", (event) => {
    const btn = event.currentTarget as HTMLButtonElement;
    const tag = btn.dataset.jumpPartner ?? "";
    const region = btn.dataset.jumpRegion ?? null;
    if (tag) selectPoolOrRegion(tag, region);
  });

  // Outstanding Length Targets
  const buckets = poolAudit?.buckets ?? [];
  const totalOutstanding = buckets.reduce((sum, b) => sum + b.outstandingCount, 0);
  elTargetsCount.textContent = !app.audit
    ? "Waiting for scan…"
    : totalOutstanding > 0
      ? `${buckets.length} target ${buckets.length === 1 ? "bucket" : "buckets"} · ${totalOutstanding} text${totalOutstanding === 1 ? "" : "s"} needed`
      : "0 gaps";

  if (!app.audit) {
    elTargetsList.innerHTML = `<div class="studio-empty-state">Running live viewport layout audit…</div>`;
  } else if (!buckets.length) {
    elTargetsList.innerHTML = `<div class="studio-empty-state" data-tone="covered">✓ All ${poolAudit?.totalSlots ?? 0} audited slots for this section are covered!</div>`;
  } else {
    const suggestionsByBucket = getBucketSuggestionsForPool(pool.tag);
    const rawById = new Map((app.studioState?.sources ?? []).map(s => [s.id, s]));

    const cards = buckets.map(bucket => {
      const card = document.createElement("div");
      card.className = "studio-target-card";
      const hasNoFit = bucket.sampleSlots.some(s => s.status === "no-fit");
      card.dataset.severity = hasNoFit ? "missing" : "partial";

      const rangeText = bucket.flexibleWidth
        ? `Up to ~${bucket.maxChars} chars`
        : `${bucket.minChars}–${bucket.maxChars} chars`;
      const linesText = bucket.targetLines
        ? (bucket.targetLines[0] === bucket.targetLines[1]
          ? `${bucket.targetLines[0]} lines`
          : `${bucket.targetLines[0]}–${bucket.targetLines[1]} lines`)
        : "Single line";
      const countText = bucket.outstandingCount > 1
        ? `Needs ${bucket.outstandingCount} distinct (${bucket.coveredCount}/${bucket.neededCount} covered)`
        : `Needs 1 text (${bucket.coveredCount}/${bucket.neededCount} covered)`;

      card.innerHTML = `
        <div class="studio-target-card__top">
          <div>
            <div class="studio-target-card__range">${escapeHtml(rangeText)}</div>
            <div class="studio-target-card__sub">${escapeHtml(linesText)} · ${escapeHtml(countText)}</div>
          </div>
          <button type="button" class="studio-btn studio-btn--small studio-btn--primary" data-draft-bucket>Draft for this target</button>
        </div>
        <div class="studio-target-card__slots">
          ${bucket.sampleSlots.map(s =>
            `<span class="studio-pill" data-tone="${s.status === "no-fit" ? "missing" : "partial"}">${escapeHtml(s.recipe)} ${s.viewport[0]}×${s.viewport[1]} (${escapeHtml(s.region)})</span>`,
          ).join("")}
        </div>
      `;
      card.querySelector<HTMLButtonElement>("[data-draft-bucket]")!.addEventListener("click", () => startDraftForBucket(bucket));

      const suggestions = suggestionsByBucket.get(bucket.id) ?? [];
      if (suggestions.length > 0) {
        const tray = document.createElement("div");
        tray.className = "studio-suggestions";
        const heading = document.createElement("div");
        heading.className = "studio-suggestions__head";
        heading.textContent = `Suggested existing snippets (${suggestions.length} already ${suggestions.length === 1 ? "fits" : "fit"} — click to add #${pool.tag})`;
        tray.appendChild(heading);

        const listEl = document.createElement("div");
        listEl.className = "studio-suggestions__list";

        const renderRows = (limit: number): void => {
          const rows = suggestions.slice(0, limit).map(item => {
            const raw = rawById.get(item.sourceId);
            const row = document.createElement("div");
            row.className = "studio-suggestion-row";

            const info = document.createElement("div");
            info.className = "studio-suggestion-row__info";
            const slotNote = item.closesPoolSlots > item.closesBucketSlots
              ? `Closes ${item.closesBucketSlots} here (${item.closesPoolSlots} total)`
              : `Closes ${item.closesBucketSlots} slot${item.closesBucketSlots === 1 ? "" : "s"}`;
            const excerpt = raw?.body ?? "";
            info.innerHTML = `
              <div class="studio-suggestion-row__top">
                <span class="studio-suggestion-row__id">${escapeHtml(item.sourceId)}</span>
                <span class="studio-mono-badge">${item.chars}c</span>
                <span class="studio-pill" data-tone="covered">${escapeHtml(slotNote)}</span>
                ${item.currentTags.map(t => `<span class="studio-mono-badge">#${escapeHtml(t)}</span>`).join("")}
              </div>
              ${item.title ? `<div class="studio-suggestion-row__title">${escapeHtml(item.title)}</div>` : ""}
              ${excerpt ? `<div class="studio-suggestion-row__excerpt">${escapeHtml(excerpt)}</div>` : ""}
            `;
            if (raw) {
              info.title = "Click to inspect this snippet in the editor";
              info.style.cursor = "pointer";
              info.addEventListener("click", () => loadSourceForEditing(raw));
            }

            const addBtn = document.createElement("button");
            addBtn.type = "button";
            addBtn.className = "studio-btn studio-btn--tiny studio-btn--secondary studio-suggestion-row__btn";
            addBtn.textContent = `+ Add #${pool.tag}`;
            addBtn.title = `Allow ${item.sourceId} to appear in #${pool.tag}`;
            addBtn.addEventListener("click", () => {
              void handleAddTagToSource(item.sourceId, pool.tag, addBtn);
            });

            row.append(info, addBtn);
            return row;
          });

          if (suggestions.length > limit) {
            const moreBtn = document.createElement("button");
            moreBtn.type = "button";
            moreBtn.className = "studio-btn studio-btn--tiny studio-btn--ghost";
            moreBtn.textContent = `Show all ${suggestions.length} suggestions`;
            moreBtn.addEventListener("click", () => renderRows(suggestions.length));
            listEl.replaceChildren(...rows, moreBtn);
          } else {
            listEl.replaceChildren(...rows);
          }
        };

        renderRows(4);
        tray.appendChild(listEl);
        card.appendChild(tray);
      }

      return card;
    });
    elTargetsList.replaceChildren(...cards);
  }

  // Existing Authored Sources
  const allSources = app.studioState?.sources ?? [];
  const families = sourceFamilies();
  const poolSources = allSources.filter(source => source.tags.includes(pool.tag));
  const auditSourceMap = new Map((poolAudit?.existingSources ?? []).map(s => [s.id, s]));

  if (!poolSources.length) {
    elSourcesList.innerHTML = `<div class="studio-empty-state">No real sources authored yet for <code>${escapeHtml(pool.tag)}</code>. Click “+ New Draft” to write the first one.</div>`;
  } else {
    const cards = poolSources.map(source => {
      const stats = auditSourceMap.get(source.id);
      const famKey = effectiveGroupOf(source);
      const famCount = families.get(famKey)?.length ?? 1;
      const card = document.createElement("article");
      card.className = "studio-source-card";
      if (app.editingSourceId === source.id) card.classList.add("is-editing");

      const versionPill = famCount > 1
        ? `<span class="studio-pill" data-tone="cobalt" title="Only one version of '${escapeHtml(famKey)}' appears on the page at a time">${famCount} versions · ${escapeHtml(famKey)}</span>`
        : "";
      const coveragePills = !stats
        ? `<span class="studio-pill">Unscanned</span>`
        : stats.usedInSlots > 0
          ? `<span class="studio-pill" data-tone="covered">Covers ${stats.usedInSlots} slot${stats.usedInSlots === 1 ? "" : "s"}</span>`
            + stats.recipes.map(r => `<span class="studio-pill">${escapeHtml(r)}</span>`).join("")
          : `<span class="studio-pill" data-tone="neutral">Unused</span>`;

      const isConfirming = app.confirmDeleteId === source.id;
      const deleteLabel = isConfirming ? "Confirm Delete" : "Delete";

      card.innerHTML = `
        <div class="studio-source-card__head">
          <span class="studio-source-card__id">${escapeHtml(source.id)} <span class="studio-mono-badge">(${source.chars} chars)</span></span>
          <div class="studio-source-card__actions">
            <button type="button" class="studio-btn studio-btn--tiny studio-btn--ghost" data-action="version" title="Create a shorter or longer version of this text">+ Version</button>
            <button type="button" class="studio-btn studio-btn--tiny studio-btn--secondary" data-action="edit">Edit</button>
            <button type="button" class="studio-btn studio-btn--tiny studio-btn--danger" data-action="delete">${deleteLabel}</button>
          </div>
        </div>
        ${source.title ? `<p class="studio-source-card__title">${escapeHtml(source.title)}</p>` : ""}
        <p class="studio-source-card__excerpt">${escapeHtml(source.body)}</p>
        ${source.note ? `<p class="studio-source-card__note">${escapeHtml(source.note)}</p>` : ""}
        <div class="studio-source-card__foot">${versionPill}${coveragePills}</div>
      `;

      card.querySelector<HTMLButtonElement>('[data-action="version"]')!.addEventListener("click", () => {
        startNewVersionInSection(source);
      });
      card.querySelector<HTMLButtonElement>('[data-action="edit"]')!.addEventListener("click", () => {
        loadSourceForEditing(source);
      });
      card.querySelector<HTMLButtonElement>('[data-action="delete"]')!.addEventListener("click", () => {
        if (app.confirmDeleteId !== source.id) {
          app.confirmDeleteId = source.id;
          renderAuditCenterPane();
          return;
        }
        void handleDeleteSource(source.id);
      });
      return card;
    });
    elSourcesList.replaceChildren(...cards);
  }

  if (app.sourcesError) {
    elSourcesFeedback.hidden = false;
    elSourcesFeedback.dataset.tone = "error";
    elSourcesFeedback.textContent = app.sourcesError;
  } else {
    elSourcesFeedback.hidden = true;
    elSourcesFeedback.textContent = "";
    delete elSourcesFeedback.dataset.tone;
  }
}

function renderDestinationsBar(): void {
  const required = requiredDestinationsForTags(app.draftTags);
  if (!required.length) {
    elDestinationsBar.hidden = true;
    return;
  }
  elDestinationsBar.hidden = false;
  const parsed = parseDraftMarkup(app.draftBody);
  const present = new Set(parsed.destinations);

  const label = document.createElement("span");
  label.className = "studio-micro-label";
  label.textContent = "Required destinations:";

  const buttons = required.map(dest => {
    const hasDest = present.has(dest);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "studio-dest-btn";
    if (hasDest) btn.classList.add("is-present");
    btn.textContent = hasDest ? `✓ {#${dest}}` : `+ Wrap {#${dest}}`;
    btn.title = hasDest
      ? `Destination #${dest} is present — click to wrap selected text again`
      : `Wrap selected text (or insert snippet) as [text]{#${dest}}`;
    btn.addEventListener("click", () => wrapDestinationInTextarea(dest));
    return btn;
  });

  elDestinationsBar.replaceChildren(label, ...buttons);
}

function wrapDestinationInTextarea(dest: string): void {
  const start = elDraftBody.selectionStart ?? elDraftBody.value.length;
  const end = elDraftBody.selectionEnd ?? elDraftBody.value.length;
  const value = elDraftBody.value;
  const selected = value.slice(start, end);
  const inner = selected || `${dest} description`;
  const wrapped = `[${inner}]{#${dest}}`;
  const next = value.slice(0, start) + wrapped + value.slice(end);
  elDraftBody.value = next;
  app.draftBody = next;
  elDraftBody.focus();
  // Highlight the inner text if we inserted a placeholder so the author can type immediately.
  if (!selected) {
    elDraftBody.setSelectionRange(start + 1, start + 1 + inner.length);
  } else {
    elDraftBody.setSelectionRange(start + wrapped.length, start + wrapped.length);
  }
  renderDestinationsBar();
  renderDraftMetrics();
  scheduleLiveEvaluation();
}

function renderDraftMetrics(): void {
  const parsed = parseDraftMarkup(app.draftBody);
  const chars = parsed.plain.length;
  const words = parsed.plain ? parsed.plain.split(/\s+/).length : 0;
  const hasLineBreaks = /[\r\n]/.test(app.draftBody.trim());
  const breakHint = hasLineBreaks ? " · line breaks will join on save" : "";
  elDraftMetrics.textContent = `${chars} chars · ${words} words${breakHint}`;
  elDraftMetrics.style.color = "";

  const titleLen = app.draftTitle.trim().length;
  elDraftTitleMetrics.textContent = titleLen ? `${titleLen} chars` : "Required for paired slots";
}

function renderWorkbenchChrome(): void {
  elDraftModeLabel.textContent = app.editingSourceId ? `EDITING ${app.editingSourceId}.MD` : "NEW SOURCE DRAFT";
  const activePool = poolByTag.get(app.draftTags[0] ?? app.selectedTag);
  const poolTitle = activePool ? poolDisplayTitle(activePool, regionByName) : "Drafting Workbench";
  elWorkbenchTitle.textContent = poolTitle;
  elDraftBodyLabel.textContent = activePool?.flexibleWidth ? "Title Copy (Flexible Width)" : "Copy";

  const titleReq = activeTagsRequireTitle(app.draftTags);
  const showTitleField = titleReq !== "none" || app.draftTitle.trim().length > 0;
  elDraftTitleGroup.hidden = !showTitleField;
  if (showTitleField) {
    elDraftTitleLabel.innerHTML = titleReq === "all"
      ? `Heading Title <span class="studio-field__hint">(paired with body in same file)</span>`
      : `Heading Title <span class="studio-field__hint">(required for far-left / far-right columns; optional for unpaired top wings)</span>`;
  }

  elSaveBtn.textContent = app.saving ? "Saving…" : "Save to content/sources/";
  elSaveBtn.disabled = app.saving;

  if (app.formError) {
    elFormFeedback.hidden = false;
    elFormFeedback.textContent = app.formError;
  } else {
    elFormFeedback.hidden = true;
  }
  elSaveStatus.textContent = app.saveNotice ?? "";

  renderDestinationsBar();
  renderDraftMetrics();
}

function renderWorkbenchLive(): void {
  renderWorkbenchChrome();

  const ev = app.draftEvaluation;
  // Coaching Banner
  if (!app.audit) {
    elCoachingBanner.dataset.tone = "neutral";
    elCoachingBanner.innerHTML = `
      <div class="studio-coaching__headline">Waiting for live layout scan…</div>
      <div class="studio-coaching__detail">Measuring every viewport with real Oswald + Pretext.</div>
    `;
  } else if (!ev || ev.chars === 0) {
    elCoachingBanner.dataset.tone = "neutral";
    elCoachingBanner.innerHTML = `
      <div class="studio-coaching__headline">Start typing or click “Draft for this target”</div>
      <div class="studio-coaching__detail">Live Pretext measurement evaluates all ${matchingSnapshotsForDraft().length} matching viewport slots as you type.</div>
    `;
  } else {
    let tone = "neutral";
    if (ev.fillsGapCount > 0) tone = "fills-gap";
    else if (ev.fitsCount > 0) tone = "fits";
    else if (ev.tooLongCount > 0 || ev.spacingIssueCount > 0) tone = "too-long";
    else if (ev.underfilledCount > 0) tone = "underfilled";

    const counts: string[] = [];
    if (ev.fillsGapCount > 0) counts.push(`${ev.fillsGapCount} fills gap`);
    if (ev.fitsCount > 0) counts.push(`${ev.fitsCount} fits`);
    if (ev.needsTitleCount > 0) counts.push(`${ev.needsTitleCount} needs title`);
    if (ev.underfilledCount > 0) counts.push(`${ev.underfilledCount} underfilled`);
    if (ev.tooLongCount > 0) counts.push(`${ev.tooLongCount} too long`);
    if (ev.spacingIssueCount > 0) counts.push(`${ev.spacingIssueCount} spacing`);

    elCoachingBanner.dataset.tone = tone;
    elCoachingBanner.innerHTML = `
      <div class="studio-coaching__headline">${escapeHtml(ev.guidance)}</div>
      <div class="studio-coaching__detail">${escapeHtml(counts.join(" · "))}</div>
    `;
  }

  // Paired heading live width meter against narrowest column
  const headingSnaps = pairedHeadingSnapshotsForTags(app.draftTags);
  const trimmedDraftTitle = app.draftTitle.trim();
  if (headingSnaps.length > 0 && trimmedDraftTitle) {
    const narrowest = [...headingSnaps].sort((a, b) => a.inline - b.inline)[0]!;
    const w = measurer.unwrappedWidth({
      text: trimmedDraftTitle,
      style: narrowest.style,
      size: narrowest.size,
      tracking: narrowest.baseTracking,
      width: narrowest.inline,
      language: narrowest.language,
    });
    const ratio = narrowest.inline > 0 ? w / narrowest.inline : 0;
    const meterTone = ratio > 1 ? "err" : ratio > 0.9 ? "warn" : "ok";
    elDraftTitleMeter.hidden = false;
    elDraftTitleMeter.innerHTML = `
      <div class="pv-meter__track">
        <div class="pv-meter__fill" data-tone="${meterTone}" style="width:${Math.min(100, ratio * 100).toFixed(1)}%"></div>
      </div>
      <div class="pv-meter__label">
        <span>Narrowest column (${Math.round(narrowest.inline)}px @ ${narrowest.viewport[0]}px)</span>
        <span>${Math.round(ratio * 100)}% width${ratio > 1 ? " — OVERFLOW" : ""}</span>
      </div>
    `;
  } else {
    elDraftTitleMeter.hidden = true;
    elDraftTitleMeter.innerHTML = "";
  }

  // Slot Switcher Dropdown + Live Visual Preview
  const matchingSnaps = matchingSnapshotsForDraft();
  const evalByKey = new Map<string, DraftSlotEvaluation>(
    (ev?.slots ?? []).map(s => [slotKey(s.recipe, s.viewport, s.region), s]),
  );
  const auditByKey = new Map(
    (app.audit?.slots ?? []).map(s => [slotKey(s.snapshot.recipe, s.snapshot.viewport, s.snapshot.region), s]),
  );

  // Order slots so uncovered/fills-gap slots appear first for quick inspection.
  const orderedSnaps = [...matchingSnaps].sort((a, b) => {
    const aKey = slotKey(a.recipe, a.viewport, a.region);
    const bKey = slotKey(b.recipe, b.viewport, b.region);
    const aGap = auditByKey.get(aKey)?.status !== "covered" ? 0 : 1;
    const bGap = auditByKey.get(bKey)?.status !== "covered" ? 0 : 1;
    if (aGap !== bGap) return aGap - bGap;
    return a.viewport[0] - b.viewport[0] || a.viewport[1] - b.viewport[1] || a.region.localeCompare(b.region);
  });

  elPreviewSlotSelect.replaceChildren(...orderedSnaps.map(snap => {
    const key = slotKey(snap.recipe, snap.viewport, snap.region);
    const opt = document.createElement("option");
    opt.value = key;
    const auditStatus = auditByKey.get(key)?.status;
    const gapFlag = auditStatus && auditStatus !== "covered" ? " [GAP]" : "";
    const label = regionLabels.get(snap.region) ?? snap.region;
    opt.textContent = `${snap.recipe} ${snap.viewport[0]}×${snap.viewport[1]} — ${label}${gapFlag}`;
    if (key === app.selectedPreviewSlotKey) opt.selected = true;
    return opt;
  }));

  const activeSnap = orderedSnaps.find(s => slotKey(s.recipe, s.viewport, s.region) === app.selectedPreviewSlotKey)
    ?? orderedSnaps[0]
    ?? null;

  if (activeSnap) {
    const key = slotKey(activeSnap.recipe, activeSnap.viewport, activeSnap.region);
    const slotEval = evalByKey.get(key);
    const def = siteSpec.regions[activeSnap.region];
    const orientation: Orientation = activeSnap.orientation ?? "horizontal";
    elPreviewRotateBtn.hidden = orientation === "horizontal" || activeSnap.mode === "ribbon";
    elPreviewRotateBtn.textContent = app.rotateVerticalToHorizontal ? "Show Vertical" : "Flip Horizontal";

    // Run single-slot fitCandidates (< 0.2ms) for exact fitted tracking/leading/inline width in the preview!
    const measureText = app.draftHyphenated || parseDraftMarkup(app.draftBody).plain;
    let fittedTracking = activeSnap.baseTracking;
    let fittedLeading = activeSnap.baseLeading;
    let measuredInline: number | undefined;
    let layout = slotEval?.layout;

    if (measureText.trim()) {
      const exactFit = fitCandidates(
        snapshotToFitInput(activeSnap, [{ id: "__preview__", text: measureText }]),
        measurer,
      );
      if (exactFit) {
        fittedTracking = exactFit.tracking;
        fittedLeading = exactFit.leading;
        measuredInline = exactFit.inline;
        layout = exactFit.layout ?? layout;
      } else if (activeSnap.mode !== "block") {
        measuredInline = measurer.unwrappedWidth({
          text: measureText,
          style: activeSnap.style,
          size: activeSnap.size,
          tracking: activeSnap.baseTracking,
          width: activeSnap.inline,
          language: activeSnap.language,
        });
      }
    }

    const previewSlot: PreviewSlot = {
      region: activeSnap.region,
      regionLabel: regionLabels.get(activeSnap.region) ?? activeSnap.region,
      recipe: activeSnap.recipe,
      viewport: activeSnap.viewport,
      mode: activeSnap.mode,
      orientation,
      flexibleWidth: activeSnap.flexibleWidth,
      trackToFill: activeSnap.trackToFill,
      inline: activeSnap.inline,
      block: activeSnap.block,
      size: activeSnap.size,
      baseTracking: activeSnap.baseTracking,
      baseLeading: activeSnap.baseLeading,
      style: activeSnap.style,
      optimizeBreaks: activeSnap.optimizeBreaks,
      surface: app.snapshotSurfaces.get(key) ?? "paper",
      ...(def?.ribbon ? { ribbon: def.ribbon } : {}),
      ...(activeSnap.ribbon ? { ribbonViewBoxWidth: activeSnap.ribbon.viewBoxWidth, ribbonInset: activeSnap.ribbon.inset } : {}),
    };

    const pairedTitle = buildPairedTitlePreview(activeSnap, app.draftTitle);
    const previewFit: PreviewFitData = {
      rawText: app.draftBody,
      hyphenatedText: measureText,
      status: !measureText.trim() ? "empty" : (slotEval?.status ?? "fits"),
      fill: slotEval?.fill ?? 0,
      lines: slotEval?.lines ?? 0,
      targetLines: slotEval?.targetLines ?? null,
      tracking: fittedTracking,
      leading: fittedLeading,
      measuredInline,
      layout,
      ...(pairedTitle ? { pairedTitle } : {}),
    };

    renderSlotPreview({
      container: elPreviewStage,
      slot: previewSlot,
      fit: previewFit,
      rotateVerticalToHorizontal: app.rotateVerticalToHorizontal,
    });
  } else {
    elPreviewRotateBtn.hidden = true;
    renderSlotPreview({ container: elPreviewStage, slot: null, fit: null });
  }

  // Per-Viewport Fit Matrix Table
  elMatrixSummary.textContent = `${orderedSnaps.length} slot${orderedSnaps.length === 1 ? "" : "s"}`;
  if (!orderedSnaps.length) {
    elMatrixBody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--studio-muted);padding:14px;">No audited slots match current tags.</td></tr>`;
    return;
  }

  const rows = orderedSnaps.map(snap => {
    const key = slotKey(snap.recipe, snap.viewport, snap.region);
    const slotEval = evalByKey.get(key);
    const auditSlot = auditByKey.get(key);
    const tr = document.createElement("tr");
    if (key === app.selectedPreviewSlotKey) tr.classList.add("is-active");

    const label = regionLabels.get(snap.region) ?? snap.region;
    const fillCell = slotEval ? `${Math.round(slotEval.fill * 100)}%` : (auditSlot ? `${Math.round(auditSlot.fill * 100)}%` : "—");
    const linesCell = slotEval
      ? (snap.mode === "block" ? `${slotEval.lines}${slotEval.targetLines ? `/${slotEval.targetLines}` : ""}` : "1")
      : (auditSlot ? (snap.mode === "block" ? `${auditSlot.lines}${auditSlot.targetLines ? `/${auditSlot.targetLines}` : ""}` : "1") : "—");

    let statusBadge: string;
    if (slotEval) {
      statusBadge = `<span class="studio-pill" data-tone="${slotEval.status}" title="${escapeHtml(slotEval.advice)}">${escapeHtml(statusLabel(slotEval.status))}</span>`;
    } else if (auditSlot) {
      const tone = auditSlot.status === "covered" ? "covered" : auditSlot.status === "underfilled" ? "partial" : "missing";
      const text = auditSlot.status === "covered" ? "Covered" : auditSlot.status === "underfilled" ? "Gap (short)" : "Gap (no fit)";
      statusBadge = `<span class="studio-pill" data-tone="${tone}" title="${escapeHtml(auditSlot.reason)}">${text}</span>`;
    } else {
      statusBadge = `<span class="studio-pill">—</span>`;
    }

    tr.innerHTML = `
      <td class="studio-matrix__vp">${snap.viewport[0]}×${snap.viewport[1]}<span class="studio-matrix__recipe">${escapeHtml(snap.recipe)}</span></td>
      <td title="${escapeHtml(snap.region)}">${escapeHtml(label)}</td>
      <td class="num">${fillCell}</td>
      <td class="num">${linesCell}</td>
      <td>${statusBadge}</td>
    `;
    tr.addEventListener("click", () => {
      app.selectedPreviewSlotKey = key;
      renderWorkbenchLive();
    });
    return tr;
  });

  elMatrixBody.replaceChildren(...rows);
}

function renderAll(): void {
  renderGroupsDatalist();
  renderHeaderAndScanBar();
  renderWorkspaceModeChrome();
  renderRecipeBar();
  renderBlueprintPane();
  renderPoolNavigator();
  renderAuditCenterPane();
  renderWorkbenchLive();
  renderSnippetsWorkspace();
}

// --- Snippet-Focused Mode ---------------------------------------------------

const poolTitleMap: Record<string, string> = Object.fromEntries(
  catalog.pools.map(pool => [pool.tag, poolDisplayTitle(pool, regionByName)]),
);

function slugFromSnippetText(text: string, fallbackTag?: string): string {
  const plain = parseDraftMarkup(text).plain.toLowerCase();
  const words = plain
    .replace(/[^a-z0-9\s]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4);
  const base = words.length ? words.join("-").slice(0, 36).replace(/-+$/, "") : (fallbackTag ? `${fallbackTag}-snippet` : "snippet");
  const clean = base.replace(/[^a-z0-9-]+/g, "").replace(/^-+|-+$/g, "") || "snippet";
  const existing = new Set((app.studioState?.sources ?? []).map(s => s.id));
  if (!existing.has(clean)) return clean;
  for (let i = 2; i < 99; i++) {
    const candidate = `${clean}-${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${clean}-${Date.now() % 1000}`;
}

function sourceUsageCountMap(): Map<string, number> {
  const counts = new Map<string, number>();
  if (!app.audit) return counts;
  for (const slot of app.audit.slots) {
    if (slot.status !== "covered") continue;
    const ids = slot.assignedSourceIds ?? (slot.assignedSourceId ? [slot.assignedSourceId] : []);
    for (const id of ids) {
      const key = baseSourceId(id);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

function setWorkspaceMode(mode: "sections" | "snippets"): void {
  app.workspaceMode = mode;
  if (history.replaceState) {
    history.replaceState(null, "", mode === "snippets" ? "#snippets" : "#sections");
  }
  renderWorkspaceModeChrome();
  if (mode === "snippets") {
    void triggerSnippetEvaluation(true);
    renderSnippetsWorkspace();
  }
}

function renderWorkspaceModeChrome(): void {
  const isSnippets = app.workspaceMode === "snippets";
  elModeBtnSections.classList.toggle("is-active", !isSnippets);
  elModeBtnSections.setAttribute("aria-selected", String(!isSnippets));
  elModeBtnSnippets.classList.toggle("is-active", isSnippets);
  elModeBtnSnippets.setAttribute("aria-selected", String(isSnippets));
  elModeSnippetsCount.textContent = String(app.studioState?.sources.length ?? 0);
  elWorkspaceSections.hidden = isSnippets;
  elWorkspaceSnippets.hidden = !isSnippets;
  elRecipeSwitcher.hidden = isSnippets;
}

function syncSnippetInputsFromState(): void {
  elSnippetId.value = app.snippetId;
  elSnippetTitle.value = app.snippetTitle;
  elSnippetGroup.value = app.snippetGroup;
  elSnippetNote.value = app.snippetNote;
  elSnippetBody.value = app.snippetBody;
}

function startNewSnippet(): void {
  app.snippetEditingId = null;
  app.snippetIdAuto = true;
  app.snippetId = "";
  app.snippetTitle = "";
  app.snippetGroup = "";
  app.snippetNote = "";
  app.snippetBody = "";
  app.snippetHyphenated = "";
  app.snippetAllowedTags = [];
  app.snippetEval = null;
  app.snippetPreviewTag = null;
  app.snippetPreviewSlotKey = null;
  app.snippetError = null;
  app.snippetNotice = null;
  app.snippetConfirmDelete = false;
  syncSnippetInputsFromState();
  renderSnippetsWorkspace();
  elSnippetBody.focus();
}

function loadSnippetIntoEditor(source: StudioSourceRecord): void {
  app.snippetEditingId = source.id;
  app.snippetIdAuto = false;
  app.snippetId = source.id;
  app.snippetTitle = source.title ?? "";
  app.snippetGroup = source.group ?? "";
  app.snippetNote = source.note ?? "";
  app.snippetBody = source.body;
  app.snippetAllowedTags = [...source.tags];
  app.snippetPreviewTag = source.tags[0] ?? null;
  app.snippetPreviewSlotKey = null;
  app.snippetError = null;
  app.snippetNotice = null;
  app.snippetConfirmDelete = false;
  syncSnippetInputsFromState();
  void triggerSnippetEvaluation(true);
  renderSnippetsWorkspace();
}

let snippetEvalTimer: number | undefined;
let snippetEvalSeq = 0;

function scheduleSnippetEvaluation(): void {
  if (snippetEvalTimer !== undefined) window.clearTimeout(snippetEvalTimer);
  snippetEvalTimer = window.setTimeout(() => {
    snippetEvalTimer = undefined;
    void triggerSnippetEvaluation(false);
  }, 85);
}

async function triggerSnippetEvaluation(immediate: boolean): Promise<void> {
  if (immediate && snippetEvalTimer !== undefined) {
    window.clearTimeout(snippetEvalTimer);
    snippetEvalTimer = undefined;
  }
  const seq = ++snippetEvalSeq;
  const raw = app.snippetBody;
  const plain = parseDraftMarkup(raw).plain.trim();
  const hyphenated = plain ? await requestHyphenate(plain, false) : "";
  if (seq !== snippetEvalSeq) return;
  app.snippetHyphenated = hyphenated;

  if (app.audit && app.snapshots.length) {
    try {
      app.snippetEval = evaluateSnippetAcrossSite(
        {
          text: raw,
          title: app.snippetTitle,
          group: app.snippetGroup.trim() || undefined,
          hyphenatedText: hyphenated,
          allowedTags: app.snippetAllowedTags,
          id: app.snippetId.trim() || "__snippet__",
          poolLabels: poolTitleMap,
        },
        site,
        app.snapshots,
        app.audit,
        measurer,
      );
      // Pick the best matching section to preview if none is chosen yet.
      const matches = app.snippetEval.matches;
      if (!app.snippetPreviewTag || !matches.some(m => m.tag === app.snippetPreviewTag)) {
        const preferred = matches.find(m => m.status === "fills-gaps")
          ?? matches.find(m => m.allowed)
          ?? matches[0];
        app.snippetPreviewTag = preferred?.tag ?? null;
        app.snippetPreviewSlotKey = null;
      }
    } catch (error) {
      app.snippetEval = null;
      app.snippetError = error instanceof Error ? error.message : String(error);
    }
  } else {
    app.snippetEval = null;
  }

  renderSnippetsMatchesAndPreview();
}

function renderSnippetDestinationsBar(): void {
  const required = requiredDestinationsForTags(app.snippetAllowedTags);
  if (!required.length) {
    elSnippetDestinationsBar.hidden = true;
    elSnippetDestinationsBar.replaceChildren();
    return;
  }
  const found = new Set([...app.snippetBody.matchAll(/\[([^[\]]+)\]\{#([\w-]+)\}/g)].map(m => m[2]));
  const missing = required.filter(d => !found.has(d));
  elSnippetDestinationsBar.hidden = false;
  elSnippetDestinationsBar.innerHTML = `
    <span class="studio-destinations__label">Required section links:</span>
    ${required.map(dest => {
      const ok = found.has(dest);
      return `<button type="button" class="studio-dest-chip ${ok ? "is-ok" : "is-missing"}" data-snippet-dest="${dest}">${ok ? "✓" : "+"} [#${dest}]</button>`;
    }).join("")}
    ${missing.length ? `<span class="studio-mono-badge">Select words in text & click chip to wrap</span>` : `<span class="studio-pill" data-tone="covered">All links present</span>`}
  `;
  for (const btn of elSnippetDestinationsBar.querySelectorAll<HTMLButtonElement>("[data-snippet-dest]")) {
    btn.addEventListener("click", () => {
      const dest = btn.dataset.snippetDest!;
      const start = elSnippetBody.selectionStart ?? elSnippetBody.value.length;
      const end = elSnippetBody.selectionEnd ?? elSnippetBody.value.length;
      const selected = elSnippetBody.value.slice(start, end);
      const replacement = `[${selected || dest}]{#${dest}}`;
      app.snippetBody = `${elSnippetBody.value.slice(0, start)}${replacement}${elSnippetBody.value.slice(end)}`;
      elSnippetBody.value = app.snippetBody;
      elSnippetBody.focus();
      renderSnippetEditorChrome();
      scheduleSnippetEvaluation();
    });
  }
}

function renderSnippetLibrary(): void {
  const sources = app.studioState?.sources ?? [];
  const allFamilies = sourceFamilies();
  const usageMap = sourceUsageCountMap();
  const query = app.snippetSearch.trim().toLowerCase();

  const filtered = sources.filter(source => {
    const usedCount = usageMap.get(source.id) ?? 0;
    const famSize = allFamilies.get(effectiveGroupOf(source))?.length ?? 1;
    if (app.snippetFilter === "unused" && usedCount > 0) return false;
    if (app.snippetFilter === "multi" && source.tags.length < 2) return false;
    if (app.snippetFilter === "versions" && famSize < 2) return false;
    if (!query) return true;
    const tagLabels = source.tags.map(t => `${t} ${poolTitleMap[t] ?? ""}`).join(" ").toLowerCase();
    return source.id.toLowerCase().includes(query)
      || (source.group ?? "").toLowerCase().includes(query)
      || (source.title ?? "").toLowerCase().includes(query)
      || source.body.toLowerCase().includes(query)
      || (source.note ?? "").toLowerCase().includes(query)
      || tagLabels.includes(query);
  });

  // Group filtered snippets by effective version family so multi-version texts stay visually together.
  const groupedMap = new Map<string, StudioSourceRecord[]>();
  for (const source of filtered) {
    const key = effectiveGroupOf(source);
    const list = groupedMap.get(key) ?? [];
    list.push(source);
    groupedMap.set(key, list);
  }
  for (const list of groupedMap.values()) {
    list.sort((a, b) => a.chars - b.chars || a.id.localeCompare(b.id));
  }

  const familyEntries = [...groupedMap.entries()].map(([key, members]) => {
    const minChars = Math.min(...members.map(m => m.chars));
    const maxChars = Math.max(...members.map(m => m.chars));
    const totalUsed = members.reduce((sum, m) => sum + (usageMap.get(m.id) ?? 0), 0);
    return { key, members, minChars, maxChars, totalUsed };
  });

  familyEntries.sort((a, b) => {
    if (app.snippetSort === "length-asc") return a.minChars - b.minChars || a.key.localeCompare(b.key);
    if (app.snippetSort === "length-desc") return b.maxChars - a.maxChars || a.key.localeCompare(b.key);
    if (app.snippetSort === "used-desc") return (b.totalUsed - a.totalUsed) || a.key.localeCompare(b.key);
    return a.key.localeCompare(b.key);
  });

  const multiFamilyCount = [...allFamilies.values()].filter(list => list.length > 1).length;
  elSnippetLibrarySub.textContent = multiFamilyCount > 0
    ? `${filtered.length} of ${sources.length} snippets · ${multiFamilyCount} multi-version ${multiFamilyCount === 1 ? "family" : "families"}`
    : `${filtered.length} of ${sources.length} snippet${sources.length === 1 ? "" : "s"} in content/sources/`;

  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-snippet-filter]")) {
    btn.classList.toggle("is-active", btn.dataset.snippetFilter === app.snippetFilter);
  }

  if (!familyEntries.length) {
    elSnippetList.innerHTML = `<div class="studio-empty">No snippets match this filter.</div>`;
    return;
  }

  const renderItemButton = (source: StudioSourceRecord): HTMLButtonElement => {
    const used = usageMap.get(source.id) ?? 0;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "studio-snippet-item";
    if (app.snippetEditingId === source.id) btn.classList.add("is-selected");

    const usagePill = app.audit
      ? used > 0
        ? `<span class="studio-pill" data-tone="covered">${used} slot${used === 1 ? "" : "s"}</span>`
        : `<span class="studio-pill" data-tone="neutral">Unused</span>`
      : `<span class="studio-mono-badge">${source.chars}c</span>`;

    btn.innerHTML = `
      <div class="studio-snippet-item__head">
        <span class="studio-snippet-item__id">${escapeHtml(source.id)}</span>
        <span class="studio-mono-badge">${source.chars}c</span>
      </div>
      ${source.title ? `<p class="studio-snippet-item__title">${escapeHtml(source.title)}</p>` : ""}
      <p class="studio-snippet-item__excerpt">${escapeHtml(source.body)}</p>
      <div class="studio-snippet-item__tags">
        ${usagePill}
        ${source.tags.map(tag => `<span class="studio-pill" data-tone="cobalt">${escapeHtml(poolTitleMap[tag] ?? tag)}</span>`).join("")}
      </div>
    `;
    btn.addEventListener("click", () => loadSnippetIntoEditor(source));
    return btn;
  };

  const nodes: HTMLElement[] = familyEntries.map(({ key, members, totalUsed }) => {
    const totalInFamily = allFamilies.get(key)?.length ?? members.length;
    if (totalInFamily <= 1) return renderItemButton(members[0]!);

    const card = document.createElement("div");
    card.className = "studio-snippet-family";
    const head = document.createElement("div");
    head.className = "studio-snippet-family__head";
    head.innerHTML = `
      <span class="studio-snippet-family__name" title="Version group: ${escapeHtml(key)} (only 1 version appears at a time)">${escapeHtml(key)}</span>
      <span class="studio-pill" data-tone="cobalt">${totalInFamily} versions${app.audit && totalUsed > 0 ? ` · ${totalUsed} slots` : ""}</span>
    `;
    const listEl = document.createElement("div");
    listEl.className = "studio-snippet-family__list";
    listEl.replaceChildren(...members.map(renderItemButton));
    card.append(head, listEl);
    return card;
  });

  elSnippetList.replaceChildren(...nodes);
}

function renderSnippetVersionsBar(): void {
  const families = sourceFamilies();
  const activeGroup = app.snippetGroup.trim() || app.snippetEditingId || "";
  const family = activeGroup ? (families.get(activeGroup) ?? []) : [];
  const showBar = family.length > 1 || (Boolean(app.snippetGroup.trim()) && family.length >= 1);

  if (!showBar) {
    elSnippetVersionsBar.hidden = true;
    elSnippetVersionsBar.replaceChildren();
    return;
  }

  elSnippetVersionsBar.hidden = false;
  const label = document.createElement("span");
  label.className = "studio-versions-bar__label";
  label.textContent = `Versions of ${activeGroup}:`;

  const pills = family.map(source => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "studio-version-pill";
    if (app.snippetEditingId === source.id) btn.classList.add("is-active");
    btn.textContent = `${source.chars}c`;
    btn.title = `${source.id} (${source.chars} chars) — click to switch`;
    btn.addEventListener("click", () => loadSnippetIntoEditor(source));
    return btn;
  });

  const nodes: HTMLElement[] = [label, ...pills];
  if (!app.snippetEditingId) {
    const draftPill = document.createElement("span");
    draftPill.className = "studio-version-pill is-active";
    const draftChars = parseDraftMarkup(app.snippetBody).plain.replaceAll("\u00AD", "").length;
    draftPill.textContent = `${draftChars}c (new)`;
    nodes.push(draftPill);
  } else {
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "studio-version-pill";
    addBtn.textContent = "+ Add";
    addBtn.title = "Create another length version in this group";
    addBtn.addEventListener("click", () => startNewVersionInSnippets());
    nodes.push(addBtn);
  }

  const hint = document.createElement("span");
  hint.className = "studio-versions-bar__hint";
  hint.textContent = "Only 1 version shows at a time";
  nodes.push(hint);

  elSnippetVersionsBar.replaceChildren(...nodes);
}

function renderSnippetEditorChrome(): void {
  const plain = parseDraftMarkup(app.snippetBody).plain.trim();
  const visible = plain.replaceAll("\u00AD", "");
  const chars = visible.length;
  const words = visible ? visible.split(/\s+/).length : 0;
  const hasLineBreaks = /[\r\n]/.test(app.snippetBody.trim());
  const breakHint = hasLineBreaks ? " · line breaks will join on save" : "";
  elSnippetMetrics.textContent = `${chars} chars · ${words} word${words === 1 ? "" : "s"}${breakHint}`;
  const titleLen = app.snippetTitle.trim().length;
  elSnippetTitleMetrics.textContent = titleLen ? `${titleLen} chars` : "Optional";

  if (app.snippetEditingId) {
    elSnippetModeLabel.textContent = `Editing content/sources/${app.snippetEditingId}.md`;
    elSnippetEditorTitle.textContent = app.snippetEditingId;
    elSnippetNewVersionBtn.hidden = false;
    elSnippetDeleteBtn.hidden = false;
    elSnippetDeleteBtn.textContent = app.snippetConfirmDelete ? "Confirm Delete" : "Delete";
  } else {
    elSnippetModeLabel.textContent = app.snippetGroup.trim()
      ? `New Version of "${app.snippetGroup.trim()}"`
      : "New Snippet";
    elSnippetEditorTitle.textContent = chars ? `${chars}-char Snippet` : "Paste or Write Any Text";
    elSnippetNewVersionBtn.hidden = true;
    elSnippetDeleteBtn.hidden = true;
  }

  renderSnippetVersionsBar();
  renderSnippetDestinationsBar();

  // Allowed tags summary bar
  if (app.snippetAllowedTags.length) {
    elSnippetSelectedTags.innerHTML = `<span class="studio-selected-tags__label">Allowed in:</span>`
      + app.snippetAllowedTags.map(tag =>
        `<span class="studio-pill" data-tone="cobalt">${escapeHtml(poolTitleMap[tag] ?? tag)} <code style="opacity:.7">#${escapeHtml(tag)}</code></span>`,
      ).join("");
  } else {
    elSnippetSelectedTags.innerHTML = `<span class="studio-selected-tags__label">Allowed in:</span> <span class="studio-muted">None selected — check one or more sections on the right</span>`;
  }

  // Feedback & save status
  if (app.snippetError) {
    elSnippetFeedback.hidden = false;
    elSnippetFeedback.dataset.tone = "error";
    elSnippetFeedback.textContent = app.snippetError;
  } else {
    elSnippetFeedback.hidden = true;
    elSnippetFeedback.textContent = "";
    delete elSnippetFeedback.dataset.tone;
  }

  elSnippetSaveBtn.disabled = app.snippetSaving;
  elSnippetSaveBtn.textContent = app.snippetSaving ? "Saving…" : "Save Snippet to content/sources/";
  elSnippetSaveStatus.textContent = app.snippetNotice ?? "";
}

function snippetMatchBadge(match: SnippetSectionMatch): { label: string; tone: string } {
  if (match.status === "fills-gaps") {
    return { label: `Closes ${match.fillsGapCount} gap${match.fillsGapCount === 1 ? "" : "s"}`, tone: "fills-gap" };
  }
  if (match.status === "fits") {
    return { label: `Fits ${match.fitsCount} slot${match.fitsCount === 1 ? "" : "s"}`, tone: "cobalt" };
  }
  if (match.status === "needs-title") {
    return { label: "Needs title", tone: "underfilled" };
  }
  if (match.status === "needs-links") {
    return { label: "Needs links", tone: "underfilled" };
  }
  if (match.status === "close") {
    return { label: "Close", tone: "underfilled" };
  }
  return { label: "No fit", tone: "neutral" };
}

const mostCompleteRecipeName: string = [...site.recipes]
  .sort((a, b) => {
    const countDiff = visibleRegions(site, b.name).size - visibleRegions(site, a.name).size;
    if (countDiff !== 0) return countDiff;
    const wDiff = b.minWidth - a.minWidth;
    if (wDiff !== 0) return wDiff;
    return (b.minHeight ?? 0) - (a.minHeight ?? 0);
  })[0]?.name ?? site.recipes[0]!.name;

function computeSnippetBlueprintTones(): Map<string, CoverageTone> {
  const ev = app.snippetEval;
  if (!ev || ev.chars === 0) return computeRegionTones();

  const matchByTag = new Map(ev.matches.map(m => [m.tag, m] as const));
  const tones = new Map<string, CoverageTone>();
  for (const [regionName, def] of Object.entries(siteSpec.regions)) {
    const targetDef = def.titleOf ? siteSpec.regions[def.titleOf] : def;
    const tag = targetDef?.tags[0];
    if (!tag) continue;
    const match = matchByTag.get(tag);
    if (!match) {
      tones.set(regionName, "neutral");
    } else if (match.status === "fills-gaps" || match.status === "fits") {
      tones.set(regionName, "covered");
    } else if (match.status === "close" || match.status === "needs-title" || match.status === "needs-links") {
      tones.set(regionName, "partial");
    } else {
      tones.set(regionName, "neutral");
    }
  }
  for (const [flowName, flowDef] of Object.entries(siteSpec.flows ?? {})) {
    const tag = flowDef.tags[0];
    if (!tag) continue;
    const match = matchByTag.get(tag);
    if (!match) {
      tones.set(flowName, "neutral");
    } else if (match.status === "fills-gaps" || match.status === "fits") {
      tones.set(flowName, "covered");
    } else if (match.status === "close" || match.status === "needs-title" || match.status === "needs-links") {
      tones.set(flowName, "partial");
    } else {
      tones.set(flowName, "neutral");
    }
  }
  return tones;
}

function renderSnippetBlueprint(): void {
  const tones = computeSnippetBlueprintTones();
  const selectedTags = new Set<string>(app.snippetAllowedTags);
  const previewPool = app.snippetPreviewTag ? poolByTag.get(app.snippetPreviewTag) : null;
  const previewRegion = previewPool?.regions[0] ?? null;

  renderBlueprint({
    container: elSnippetBlueprintHost,
    spec: site,
    recipeName: mostCompleteRecipeName,
    regionLabels,
    regionTones: tones,
    selectedRegion: previewRegion,
    selectedTags,
    onSelectRegion: (regionName) => {
      const flowDef = siteSpec.flows?.[regionName];
      const def = siteSpec.regions[regionName];
      const partner = def?.titleOf ? siteSpec.regions[def.titleOf] : def;
      const tag = flowDef?.tags[0] ?? partner?.tags[0];
      if (!tag) return;
      app.snippetPreviewTag = tag;
      app.snippetPreviewSlotKey = null;
      renderSnippetsMatchesAndPreview();
      const matchCard = elSnippetMatchesList.querySelector<HTMLElement>(`[data-match-tag="${CSS.escape(tag)}"]`);
      matchCard?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    },
  });

  if (app.snippetPreviewTag) {
    const label = poolTitleMap[app.snippetPreviewTag] ?? app.snippetPreviewTag;
    elSnippetBlueprintSubtitle.textContent = `Previewing: ${label} (#${app.snippetPreviewTag}) · click any box to inspect`;
  } else {
    elSnippetBlueprintSubtitle.textContent = "All sections on the page · click any box to inspect";
  }
}

function renderSnippetsMatchesAndPreview(): void {
  renderSnippetEditorChrome();
  renderSnippetBlueprint();

  const ev = app.snippetEval;
  elSnippetAllowedCount.textContent = `${app.snippetAllowedTags.length} allowed`;

  // Top impact banner
  if (!app.audit) {
    elSnippetImpactBanner.dataset.tone = "neutral";
    elSnippetImpactBanner.innerHTML = `
      <div class="studio-coaching__headline">Waiting for live layout scan…</div>
      <div class="studio-coaching__meta">Once the 30 viewports finish scanning, compatibility across every section appears on the right.</div>
    `;
  } else if (!ev || ev.chars === 0) {
    elSnippetImpactBanner.dataset.tone = "neutral";
    elSnippetImpactBanner.innerHTML = `
      <div class="studio-coaching__headline">Write or paste a snippet to see every section it fits</div>
      <div class="studio-coaching__meta">Check any matching sections on the right to allow this snippet to occupy them.</div>
    `;
  } else {
    const gapClosingSections = ev.matches.filter(m => m.status === "fills-gaps").length;
    const fittingSections = ev.matches.filter(m => m.status === "fills-gaps" || m.status === "fits").length;
    if (app.snippetAllowedTags.length > 0) {
      const tone = ev.allowedFillsGapCount > 0 ? "good" : ev.allowedFitsCount > 0 ? "neutral" : "warn";
      elSnippetImpactBanner.dataset.tone = tone;
      elSnippetImpactBanner.innerHTML = `
        <div class="studio-coaching__headline">${
          ev.allowedFillsGapCount > 0
            ? `Closes ${ev.allowedFillsGapCount} outstanding gap${ev.allowedFillsGapCount === 1 ? "" : "s"} across ${app.snippetAllowedTags.length} selected section${app.snippetAllowedTags.length === 1 ? "" : "s"}!`
            : ev.allowedFitsCount > 0
              ? `Fits ${ev.allowedFitsCount} already-covered slot${ev.allowedFitsCount === 1 ? "" : "s"} across selected sections.`
              : `Doesn't fit any slot in the currently selected section${app.snippetAllowedTags.length === 1 ? "" : "s"} yet.`
        }</div>
        <div class="studio-coaching__meta">Site-wide: closes gaps in ${gapClosingSections} section${gapClosingSections === 1 ? "" : "s"} · fits ${fittingSections} section${fittingSections === 1 ? "" : "s"} total (${ev.totalPotentialGapCount} potential gap slots).</div>
      `;
    } else {
      const tone = gapClosingSections > 0 ? "good" : fittingSections > 0 ? "neutral" : "warn";
      elSnippetImpactBanner.dataset.tone = tone;
      elSnippetImpactBanner.innerHTML = `
        <div class="studio-coaching__headline">${
          gapClosingSections > 0
            ? `Matches ${gapClosingSections} section${gapClosingSections === 1 ? "" : "s"} with outstanding gaps (${ev.totalPotentialGapCount} slots)!`
            : fittingSections > 0
              ? `Fits ${fittingSections} section${fittingSections === 1 ? "" : "s"} (all currently covered).`
              : `No exact section fit yet — inspect "Close" sections on the right for trim/expand tips.`
        }</div>
        <div class="studio-coaching__meta">Check sections on the right (or click "Select Gap-Closing Sections") to choose where this snippet may appear.</div>
      `;
    }
  }

  // Right pane: cross-site matches list
  elSnippetSelectGapsBtn.disabled = !ev || ev.recommendedTags.length === 0;
  elSnippetClearTagsBtn.disabled = app.snippetAllowedTags.length === 0;

  if (!ev) {
    elSnippetMatchesList.innerHTML = `<div class="studio-empty">Scanning layout viewports…</div>`;
    renderSlotPreview({ container: elSnippetPreviewStage, slot: null, fit: null });
    return;
  }

  elSnippetMatchesSub.textContent = `${ev.matches.length} content sections · check boxes to allow · click a card to preview`;

  const cards = ev.matches.map(match => {
    const card = document.createElement("div");
    card.className = "studio-match-card";
    card.dataset.status = match.status;
    card.dataset.matchTag = match.tag;
    if (match.allowed) card.classList.add("is-allowed");
    if (app.snippetPreviewTag === match.tag) card.classList.add("is-previewing");

    const badge = snippetMatchBadge(match);
    const metaBits = [
      `#${match.tag}`,
      match.mode === "ribbon" ? "curved ribbon" : match.mode === "line" ? "single line" : "multi-line",
      ...(match.requiresTitle === "all" ? ["title + body"] : match.requiresTitle === "some" ? ["title for wings & outer stacks"] : []),
      ...(match.flexibleWidth ? ["flexible width"] : []),
      `${match.totalSlots} slots`,
    ];

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "studio-match-card__check";
    checkbox.checked = match.allowed;
    checkbox.setAttribute("aria-label", `Allow snippet in ${match.label}`);
    checkbox.addEventListener("click", (event) => {
      event.stopPropagation();
    });
    checkbox.addEventListener("change", () => {
      const next = new Set(app.snippetAllowedTags);
      if (checkbox.checked) next.add(match.tag);
      else next.delete(match.tag);
      app.snippetAllowedTags = [...next];
      app.snippetError = null;
      app.snippetNotice = null;
      if (checkbox.checked) {
        app.snippetPreviewTag = match.tag;
        app.snippetPreviewSlotKey = null;
      }
      if (app.snippetIdAuto && !app.snippetEditingId && app.snippetBody.trim()) {
        app.snippetId = slugFromSnippetText(app.snippetBody, app.snippetAllowedTags[0]);
        elSnippetId.value = app.snippetId;
      }
      void triggerSnippetEvaluation(true);
    });

    const body = document.createElement("div");
    body.className = "studio-match-card__body";
    body.innerHTML = `
      <div class="studio-match-card__top">
        <span class="studio-match-card__name">${escapeHtml(match.label)}</span>
        <span class="studio-pill" data-tone="${badge.tone}">${escapeHtml(badge.label)}</span>
      </div>
      <div class="studio-match-card__meta">${escapeHtml(metaBits.join(" · "))}</div>
      <p class="studio-match-card__guidance">${escapeHtml(match.guidance)}</p>
    `;

    card.append(checkbox, body);
    card.addEventListener("click", () => {
      app.snippetPreviewTag = match.tag;
      app.snippetPreviewSlotKey = null;
      renderSnippetsMatchesAndPreview();
    });
    return card;
  });
  elSnippetMatchesList.replaceChildren(...cards);

  // Center pane: Live Oswald Preview for the currently selected section
  const activeMatch = ev.matches.find(m => m.tag === app.snippetPreviewTag) ?? ev.matches[0] ?? null;
  const tagSnaps = activeMatch
    ? app.snapshots.filter(s => s.tags.includes(activeMatch.tag))
    : [];

  if (!activeMatch || !tagSnaps.length) {
    elSnippetPreviewSlotSelect.replaceChildren();
    elSnippetPreviewRotateBtn.hidden = true;
    renderSlotPreview({ container: elSnippetPreviewStage, slot: null, fit: null });
    return;
  }

  const evalByKey = new Map<string, DraftSlotEvaluation>();
  for (const s of activeMatch.evaluation.slots) {
    evalByKey.set(slotKey(s.recipe, s.viewport, s.region), s);
  }
  const auditByKey = new Map<string, { status: string }>();
  if (app.audit) {
    for (const s of app.audit.slots) {
      auditByKey.set(slotKey(s.snapshot.recipe, s.snapshot.viewport, s.snapshot.region), s);
    }
  }

  const sortedSnaps = [...tagSnaps].sort((a, b) => {
    const rank = (snap: RegionGeometrySnapshot): number => {
      const k = slotKey(snap.recipe, snap.viewport, snap.region);
      const st = evalByKey.get(k)?.status;
      if (st === "fills-gap") return 0;
      if (st === "fits") return 1;
      if (st === "underfilled") return 2;
      if (st === "too-long") return 3;
      return 4;
    };
    return rank(a) - rank(b) || a.viewport[0] - b.viewport[0];
  });

  if (!app.snippetPreviewSlotKey || !sortedSnaps.some(s => slotKey(s.recipe, s.viewport, s.region) === app.snippetPreviewSlotKey)) {
    const first = sortedSnaps[0]!;
    app.snippetPreviewSlotKey = slotKey(first.recipe, first.viewport, first.region);
  }

  elSnippetPreviewSlotSelect.replaceChildren(
    ...sortedSnaps.map(snap => {
      const key = slotKey(snap.recipe, snap.viewport, snap.region);
      const opt = document.createElement("option");
      opt.value = key;
      const evSlot = evalByKey.get(key);
      const tagNote = evSlot ? ` [${statusLabel(evSlot.status)}]` : (auditByKey.get(key)?.status !== "covered" ? " [GAP]" : "");
      opt.textContent = `${activeMatch.label} — ${snap.recipe} ${snap.viewport[0]}×${snap.viewport[1]}${tagNote}`;
      if (key === app.snippetPreviewSlotKey) opt.selected = true;
      return opt;
    }),
  );

  const activeSnap = sortedSnaps.find(s => slotKey(s.recipe, s.viewport, s.region) === app.snippetPreviewSlotKey) ?? sortedSnaps[0]!;
  const activeKey = slotKey(activeSnap.recipe, activeSnap.viewport, activeSnap.region);
  const slotEval = evalByKey.get(activeKey);
  const def = siteSpec.regions[activeSnap.region];
  const orientation: Orientation = activeSnap.orientation ?? "horizontal";
  const isVertical = orientation === "vertical-up" || orientation === "vertical-down";
  elSnippetPreviewRotateBtn.hidden = !isVertical;
  elSnippetPreviewRotateBtn.textContent = app.snippetRotateVertical ? "Show Vertical" : "Flip Horizontal";

  const plainText = parseDraftMarkup(app.snippetBody).plain.trim();
  const measureText = activeSnap.mode === "block" ? (app.snippetHyphenated || plainText) : plainText;

  let fittedTracking = activeSnap.baseTracking;
  let fittedLeading = activeSnap.baseLeading;
  let measuredInline = 0;
  let layout = slotEval?.layout;

  if (measureText.trim()) {
    const fitInput = snapshotToFitInput(activeSnap, [{ id: "__snippet_preview__", text: measureText }]);
    const fitted = fitCandidates(fitInput, measurer);
    if (fitted) {
      fittedTracking = fitted.tracking;
      fittedLeading = fitted.leading;
      measuredInline = fitted.inline;
      layout = fitted.layout ?? layout;
    } else {
      measuredInline = measurer.unwrappedWidth({
        text: measureText,
        style: activeSnap.style,
        size: activeSnap.size,
        tracking: activeSnap.baseTracking,
        width: activeSnap.inline,
        language: activeSnap.language,
      });
    }
  }

  renderSlotPreview({
    container: elSnippetPreviewStage,
    slot: {
      region: activeSnap.region,
      regionLabel: regionLabels.get(activeSnap.region) ?? activeSnap.region,
      recipe: activeSnap.recipe,
      viewport: activeSnap.viewport,
      mode: activeSnap.mode,
      orientation,
      flexibleWidth: activeSnap.flexibleWidth,
      trackToFill: activeSnap.trackToFill,
      inline: activeSnap.inline,
      block: activeSnap.block,
      size: activeSnap.size,
      baseTracking: activeSnap.baseTracking,
      baseLeading: activeSnap.baseLeading,
      style: activeSnap.style,
      optimizeBreaks: activeSnap.optimizeBreaks,
      surface: app.snapshotSurfaces.get(activeKey) ?? "paper",
      ...(def?.ribbon ? { ribbon: def.ribbon } : {}),
      ...(activeSnap.ribbon ? { ribbonViewBoxWidth: activeSnap.ribbon.viewBoxWidth, ribbonInset: activeSnap.ribbon.inset } : {}),
    },
    fit: {
      rawText: app.snippetBody,
      hyphenatedText: measureText,
      status: !measureText.trim() ? "empty" : (slotEval?.status ?? "fits"),
      fill: slotEval?.fill ?? 0,
      lines: slotEval?.lines ?? 0,
      targetLines: slotEval?.targetLines ?? null,
      tracking: fittedTracking,
      leading: fittedLeading,
      measuredInline,
      layout,
      ...(buildPairedTitlePreview(activeSnap, app.snippetTitle) ? { pairedTitle: buildPairedTitlePreview(activeSnap, app.snippetTitle) } : {}),
    },
    rotateVerticalToHorizontal: app.snippetRotateVertical,
  });
}

function renderSnippetsWorkspace(): void {
  renderWorkspaceModeChrome();
  if (app.workspaceMode !== "snippets") return;
  renderSnippetLibrary();
  renderSnippetsMatchesAndPreview();
}

async function handleSnippetSave(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  app.snippetError = null;
  app.snippetNotice = null;

  const body = flattenParagraph(app.snippetBody);
  if (!body) {
    app.snippetError = "Enter snippet text before saving.";
    renderSnippetEditorChrome();
    elSnippetBody.focus();
    return;
  }

  const tags = app.snippetAllowedTags;
  if (!tags.length) {
    app.snippetError = "Check at least one allowed section on the right before saving.";
    renderSnippetEditorChrome();
    return;
  }

  let id = app.snippetId.trim();
  if (!id) {
    id = slugFromSnippetText(body, tags[0]);
    app.snippetId = id;
    elSnippetId.value = id;
  }
  if (!SLUG_PATTERN.test(id)) {
    app.snippetError = "Slug must be lowercase letters, digits, and hyphens only (e.g. my-snippet).";
    renderSnippetEditorChrome();
    elSnippetId.focus();
    return;
  }

  const group = app.snippetGroup.trim();
  if (group && !SLUG_PATTERN.test(group)) {
    app.snippetError = "Version group must be lowercase letters, digits, and hyphens only (e.g. honey-soy-chicken).";
    renderSnippetEditorChrome();
    elSnippetGroup.focus();
    return;
  }

  app.snippetSaving = true;
  renderSnippetEditorChrome();
  try {
    const res = await saveSourceApi({
      id,
      tags,
      ...(app.snippetTitle.trim() ? { title: app.snippetTitle.trim() } : {}),
      ...(group && group !== id ? { group } : {}),
      ...(app.snippetNote.trim() ? { note: app.snippetNote.trim() } : {}),
      body,
    });
    app.studioState = res.state;
    app.snippetBody = body;
    elSnippetBody.value = body;
    app.snippetEditingId = id;
    app.snippetIdAuto = false;
    app.snippetSaving = false;
    app.snippetConfirmDelete = false;
    app.snippetNotice = `Saved ${res.file} (${tags.length} section${tags.length === 1 ? "" : "s"})`;
    recomputeAuditInMemory();
    await Promise.all([triggerLiveEvaluation(true), triggerSnippetEvaluation(true)]);
    renderAll();
  } catch (error) {
    app.snippetSaving = false;
    app.snippetError = error instanceof Error ? error.message : String(error);
    renderSnippetEditorChrome();
  }
}

async function handleSnippetDelete(): Promise<void> {
  const id = app.snippetEditingId;
  if (!id) return;
  if (!app.snippetConfirmDelete) {
    app.snippetConfirmDelete = true;
    renderSnippetEditorChrome();
    return;
  }
  app.snippetError = null;
  app.snippetNotice = null;
  try {
    const res = await deleteSourceApi(id);
    app.studioState = res.state;
    startNewSnippet();
    app.snippetNotice = `Deleted content/sources/${id}.md`;
    recomputeAuditInMemory();
    await Promise.all([triggerLiveEvaluation(true), triggerSnippetEvaluation(true)]);
    renderAll();
  } catch (error) {
    app.snippetConfirmDelete = false;
    app.snippetError = error instanceof Error ? error.message : String(error);
    renderSnippetEditorChrome();
  }
}

// --- Save & Delete Handlers -------------------------------------------------

async function handleFormSubmit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  app.formError = null;
  app.saveNotice = null;

  const id = app.draftId.trim();
  const tags = app.draftTags;
  const body = flattenParagraph(app.draftBody);

  if (!SLUG_PATTERN.test(id)) {
    app.formError = "Slug must be lowercase letters, digits, and hyphens only (e.g. my-ribbon-text).";
    renderWorkbenchChrome();
    elDraftId.focus();
    return;
  }
  if (!tags.length) {
    app.formError = "Enter at least one valid tag from content/manifest.json.";
    renderWorkbenchChrome();
    elDraftTags.focus();
    return;
  }
  if (!body) {
    app.formError = "Write some copy before saving.";
    renderWorkbenchChrome();
    elDraftBody.focus();
    return;
  }

  const group = app.draftGroup.trim();
  if (group && !SLUG_PATTERN.test(group)) {
    app.formError = "Version group must be lowercase letters, digits, and hyphens only.";
    renderWorkbenchChrome();
    elDraftGroup.focus();
    return;
  }

  app.saving = true;
  renderWorkbenchChrome();

  try {
    const primaryRes = await saveSourceApi({
      id,
      tags,
      ...(app.draftTitle.trim() ? { title: app.draftTitle.trim() } : {}),
      ...(group && group !== id ? { group } : {}),
      ...(app.draftNote.trim() ? { note: app.draftNote.trim() } : {}),
      body,
    });

    app.studioState = primaryRes.state;
    app.draftBody = body;
    elDraftBody.value = body;
    app.editingSourceId = id;
    app.saving = false;
    app.sourcesError = null;
    app.saveNotice = `Saved ${primaryRes.file}`;
    // Re-run audit instantly (< 20ms) against cached viewport snapshots!
    recomputeAuditInMemory();
    await triggerLiveEvaluation(true);
    if (app.workspaceMode === "snippets") {
      await triggerSnippetEvaluation(true);
    }
    renderAll();
  } catch (error) {
    app.saving = false;
    app.formError = error instanceof Error ? error.message : String(error);
    renderWorkbenchChrome();
  }
}

async function handleDeleteSource(id: string): Promise<void> {
  app.formError = null;
  app.sourcesError = null;
  app.saveNotice = null;
  try {
    const res = await deleteSourceApi(id);
    app.studioState = res.state;
    app.confirmDeleteId = null;
    if (app.editingSourceId === id) {
      app.editingSourceId = null;
      app.draftId = suggestSlugForTag(app.selectedTag, "draft");
      app.draftTitle = "";
      app.draftGroup = "";
      app.draftBody = "";
      app.draftNote = "";
      syncFormInputsFromState();
    }
    app.saveNotice = `Deleted content/sources/${id}.md`;
    recomputeAuditInMemory();
    await triggerLiveEvaluation(true);
    if (app.workspaceMode === "snippets") {
      await triggerSnippetEvaluation(true);
    }
    renderAll();
  } catch (error) {
    app.confirmDeleteId = null;
    const message = error instanceof Error ? error.message : String(error);
    app.sourcesError = message;
    app.formError = message;
    renderAll();
  }
}

// --- Event Wiring & Bootstrap -----------------------------------------------

function wireEvents(): void {
  elRescanBtn.addEventListener("click", () => {
    void scanLiveLayout(true);
  });

  document.querySelectorAll<HTMLButtonElement>("[data-pool-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      app.poolFilter = btn.dataset.poolFilter === "outstanding" ? "outstanding" : "all";
      document.querySelectorAll<HTMLButtonElement>("[data-pool-filter]").forEach(other => {
        other.classList.toggle("is-active", other === btn);
      });
      renderPoolNavigator();
    });
  });

  elNewDraftBtn.addEventListener("click", () => {
    if (app.selectedTag) startNewDraftForPool(app.selectedTag);
  });

  elResetDraftBtn.addEventListener("click", () => {
    app.editingSourceId = null;
    app.draftId = app.selectedTag ? suggestSlugForTag(app.selectedTag, "draft") : "";
    app.draftIdAuto = true;
    app.draftTags = app.selectedTag ? [app.selectedTag] : [];
    app.draftTitle = "";
    app.draftGroup = "";
    app.draftNote = "";
    app.draftBody = "";
    app.draftHyphenated = "";
    app.formError = null;
    app.saveNotice = null;
    syncFormInputsFromState();
    renderAll();
    void triggerLiveEvaluation(true);
  });

  elPreviewSlotSelect.addEventListener("change", () => {
    app.selectedPreviewSlotKey = elPreviewSlotSelect.value || null;
    renderWorkbenchLive();
  });

  elPreviewRotateBtn.addEventListener("click", () => {
    app.rotateVerticalToHorizontal = !app.rotateVerticalToHorizontal;
    renderWorkbenchLive();
  });

  elDraftId.addEventListener("input", () => {
    app.draftId = elDraftId.value;
    app.draftIdAuto = false;
    app.formError = null;
  });

  elDraftTags.addEventListener("input", () => {
    app.draftTags = parseTagList(elDraftTags.value);
    app.formError = null;
    ensureValidPreviewSlot();
    renderDestinationsBar();
    scheduleLiveEvaluation();
  });

  elDraftGroup.addEventListener("input", () => {
    app.draftGroup = elDraftGroup.value;
    app.formError = null;
    scheduleLiveEvaluation();
  });

  elDraftNote.addEventListener("input", () => {
    app.draftNote = elDraftNote.value;
    app.draftNoteAuto = false;
  });

  elDraftTitle.addEventListener("input", () => {
    app.draftTitle = elDraftTitle.value;
    app.formError = null;
    app.saveNotice = null;
    renderDraftMetrics();
    scheduleLiveEvaluation();
  });

  elDraftBody.addEventListener("input", () => {
    app.draftBody = elDraftBody.value;
    app.formError = null;
    app.saveNotice = null;
    renderDestinationsBar();
    renderDraftMetrics();
    scheduleLiveEvaluation();
  });

  elDraftForm.addEventListener("submit", (event) => {
    void handleFormSubmit(event);
  });

  // Mode switcher (By Section | Snippets)
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-studio-mode]")) {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.studioMode === "snippets" ? "snippets" : "sections";
      setWorkspaceMode(mode);
    });
  }

  // Snippets Mode events
  elSnippetNewBtn.addEventListener("click", () => startNewSnippet());
  elSnippetNewVersionBtn.addEventListener("click", () => startNewVersionInSnippets());
  elSnippetClearBtn.addEventListener("click", () => startNewSnippet());
  elSnippetDeleteBtn.addEventListener("click", () => { void handleSnippetDelete(); });

  elSnippetSearch.addEventListener("input", () => {
    app.snippetSearch = elSnippetSearch.value;
    renderSnippetLibrary();
  });

  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-snippet-filter]")) {
    btn.addEventListener("click", () => {
      const filter = btn.dataset.snippetFilter;
      app.snippetFilter = filter === "unused" || filter === "multi" || filter === "versions" ? filter : "all";
      renderSnippetLibrary();
    });
  }

  elSnippetSort.addEventListener("change", () => {
    const val = elSnippetSort.value;
    app.snippetSort = val === "length-desc" || val === "used-desc" || val === "alpha" ? val : "length-asc";
    renderSnippetLibrary();
  });

  elSnippetTitle.addEventListener("input", () => {
    app.snippetTitle = elSnippetTitle.value;
    app.snippetError = null;
    app.snippetNotice = null;
    app.snippetConfirmDelete = false;
    renderSnippetEditorChrome();
    scheduleSnippetEvaluation();
  });

  elSnippetBody.addEventListener("input", () => {
    app.snippetBody = elSnippetBody.value;
    app.snippetError = null;
    app.snippetNotice = null;
    app.snippetConfirmDelete = false;
    if (app.snippetIdAuto && !app.snippetEditingId) {
      app.snippetId = app.snippetBody.trim() ? slugFromSnippetText(app.snippetBody, app.snippetAllowedTags[0]) : "";
      elSnippetId.value = app.snippetId;
    }
    renderSnippetEditorChrome();
    scheduleSnippetEvaluation();
  });

  elSnippetId.addEventListener("input", () => {
    app.snippetId = elSnippetId.value;
    app.snippetIdAuto = false;
    app.snippetError = null;
  });

  elSnippetGroup.addEventListener("input", () => {
    app.snippetGroup = elSnippetGroup.value;
    app.snippetError = null;
    renderSnippetEditorChrome();
    scheduleSnippetEvaluation();
  });

  elSnippetNote.addEventListener("input", () => {
    app.snippetNote = elSnippetNote.value;
  });

  elSnippetSelectGapsBtn.addEventListener("click", () => {
    if (!app.snippetEval) return;
    const next = new Set(app.snippetAllowedTags);
    for (const tag of app.snippetEval.recommendedTags) next.add(tag);
    app.snippetAllowedTags = [...next];
    app.snippetError = null;
    if (app.snippetIdAuto && !app.snippetEditingId && app.snippetBody.trim()) {
      app.snippetId = slugFromSnippetText(app.snippetBody, app.snippetAllowedTags[0]);
      elSnippetId.value = app.snippetId;
    }
    void triggerSnippetEvaluation(true);
  });

  elSnippetClearTagsBtn.addEventListener("click", () => {
    app.snippetAllowedTags = [];
    app.snippetError = null;
    void triggerSnippetEvaluation(true);
  });

  elSnippetPreviewSlotSelect.addEventListener("change", () => {
    app.snippetPreviewSlotKey = elSnippetPreviewSlotSelect.value || null;
    renderSnippetsMatchesAndPreview();
  });

  elSnippetPreviewRotateBtn.addEventListener("click", () => {
    app.snippetRotateVertical = !app.snippetRotateVertical;
    renderSnippetsMatchesAndPreview();
  });

  elSnippetForm.addEventListener("submit", (event) => {
    void handleSnippetSave(event);
  });
}

async function boot(): Promise<void> {
  wireEvents();
  await document.fonts.ready;

  try {
    app.studioState = await fetchStudioState();
    if (!app.draftId && app.selectedTag) {
      app.draftId = suggestSlugForTag(app.selectedTag, "draft");
    }
    syncFormInputsFromState();
    renderAll();
    await scanLiveLayout(false);
    if (app.workspaceMode === "snippets") {
      await triggerSnippetEvaluation(true);
    }
  } catch (error) {
    app.formError = error instanceof Error ? error.message : String(error);
    renderAll();
  }
}

void boot();
