// PBIX parser  -  runs in the browser via JSZip.
// A .pbix is a ZIP containing "Report/Layout" (UTF-16LE JSON) plus other parts.
// Power BI nests stringified JSON inside JSON ("config", "filters", "query"
// fields are strings of JSON). We walk the tree and parse opportunistically.

import JSZip from "jszip";

export interface ParsedVisual {
  visualId: string;
  id: string;
  name: string;
  displayName: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  w: number;
  h: number;
  z: number;
  altText: string | null;
  titleVisible: boolean;
  titleText: string | null;
  titleFontPt: number | null;
  titleColor: string | null;
  // Extracted style hints
  labelFontPt: number | null;
  labelColor: string | null;
  categoryColor: string | null;
  axisColor: string | null;
  background: string | null;
  // Axis titles  -  null means the visual has no axes (e.g. card, slicer)
  hasAxes: boolean;
  xAxisTitleVisible: boolean | null;
  yAxisTitleVisible: boolean | null;
  fontSizes: number[]; // every pt found
  textColors: string[];
  fillColors: string[]; // series / data colours
  // True when a shape/textbox/image visual carries human-readable text (e.g.
  // a label inside a rectangle). Used to decide whether to require alt text.
  hasText: boolean;
  // Fields bound to this visual, e.g. ["Sales[Amount]", "Date[Year]"]. Extracted
  // from singleVisual.projections / prototypeQuery so we can identify visuals
  // that share a type or have no title.
  fields: string[];
  /**
   * Tab order index for keyboard navigation.
   *  - integer >= 0 → element receives focus at that position
   *  - -1            → explicitly hidden from tab order (decorative)
   *  - null          → not authored (Power BI will assign automatic order)
   */
  tabOrder: number | null;
  /** Normalised authored tab position. Hidden visuals are represented by
   *  isHiddenFromTabOrder=true and tabOrderIndex=null, not as an authored index. */
  tabOrderIndex: number | null;
  /** True only when Power BI explicitly marks the visual as excluded from the
   *  Selection pane tab sequence. This is distinct from an unset tab order. */
  isHiddenFromTabOrder: boolean;
  /** True when the visual has no semantic content (empty shape/image) and
   *  should not normally receive focus. */
  isDecorative: boolean;
  /** Selection pane name of a group container. Null for anything that is not a group. */
  groupDisplayName: string | null;
  /** Id of the enclosing group container, or null when the visual is not inside a group. Supports nested groups. */
  parentGroupId: string | null;
  /** Page position on the canvas: own x plus the x of every parent group up the chain. Equals x when the visual is not inside a group. */
  absoluteX: number;
  /** Page position on the canvas: own y plus the y of every parent group up the chain. Equals y when the visual is not inside a group. */
  absoluteY: number;
  /** Tab order rank at each nesting level, outermost first. Null when the visual has no authored tab order or is hidden from it. */
  tabOrderPath: number[] | null;
  /** Human-readable form of tabOrderPath, for example "1.2". Null when there is no authored tab order. */
  tabOrderLabel: string | null;
  /** True when the visual is hidden on the page until something shows it, usually a bookmark (Selection pane eye icon closed). PBIR `isHidden`, or `display.mode` "hidden" in a .pbix layout. */
  isHiddenByDefault?: boolean;
  rawObjects?: any;
}

export interface ParsedPage {
  id: string;
  name: string;
  displayName: string;
  width: number;
  height: number;
  hidden: boolean;
  pageTitleVisible: boolean;
  visuals: ParsedVisual[];
}

/** One bookmark, flattened out of any bookmark folder. Visual and group keys are the internal names Power BI uses in the layout (PBIR folder ids). */
export interface ParsedBookmark {
  id: string;
  name: string;
  /** Bookmark folder name in the Bookmarks pane, or null when the bookmark is not in a folder. */
  folderName: string | null;
  /** Internal name of the page the bookmark opens, or null when it does not store one. */
  pageId: string | null;
  /** Visuals the bookmark hides. */
  hiddenVisuals: string[];
  /** Visuals the bookmark stores as visible. */
  shownVisuals: string[];
  /** Groups the bookmark hides. */
  hiddenGroups: string[];
  /** Groups the bookmark stores as visible. */
  shownGroups: string[];
  /** When not empty, the bookmark was saved for "Selected visuals" only and applies to these visuals alone. */
  targetVisuals: string[];
}

export interface ParsedReport {
  fileName: string;
  fileSize: number;
  canvasWidth: number;
  canvasHeight: number;
  themeColors: string[];
  pages: ParsedPage[];
  /** Bookmarks saved in the report. Optional so reports built before bookmark support still type check. */
  bookmarks?: ParsedBookmark[];
}

/** Reads the bookmark list from a report config (.pbix Layout config, or the one PBIR synthesises). Folders are flattened and keep their name on each bookmark. */
export function extractBookmarks(cfg: any): ParsedBookmark[] {
  const out: ParsedBookmark[] = [];
  const walk = (items: any[], folderName: string | null) => {
    for (const raw of items ?? []) {
      const b = expand(raw) ?? {};
      if (Array.isArray(b.children)) {
        walk(b.children, String(b.displayName ?? b.name ?? "Folder"));
        continue;
      }
      const state = expand(b.explorationState) ?? {};
      const pageId = state.activeSection != null ? String(state.activeSection) : null;
      const section = pageId ? (expand(state.sections)?.[pageId] ?? {}) : {};
      const hiddenVisuals: string[] = [];
      const shownVisuals: string[] = [];
      for (const [name, vcRaw] of Object.entries<any>(expand(section.visualContainers) ?? {})) {
        const vc = expand(vcRaw) ?? {};
        const mode = vc.singleVisual?.display?.mode ?? vc.singleVisualGroup?.display?.mode ?? vc.display?.mode;
        (String(mode).toLowerCase() === "hidden" ? hiddenVisuals : shownVisuals).push(name);
      }
      const hiddenGroups: string[] = [];
      const shownGroups: string[] = [];
      for (const [name, gRaw] of Object.entries<any>(expand(section.visualContainerGroups) ?? {})) {
        const g = expand(gRaw) ?? {};
        (g.isHidden === true ? hiddenGroups : shownGroups).push(name);
      }
      const options = expand(b.options) ?? {};
      out.push({
        id: String(b.name ?? `bookmark-${out.length + 1}`),
        name: String(b.displayName ?? b.name ?? "Bookmark"),
        folderName,
        pageId,
        hiddenVisuals,
        shownVisuals,
        hiddenGroups,
        shownGroups,
        targetVisuals: Array.isArray(options.targetVisualNames) ? options.targetVisualNames.map(String) : [],
      });
    }
  };
  walk(Array.isArray(cfg?.bookmarks) ? cfg.bookmarks : [], null);
  return out;
}

export class PBIXParseError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "PBIXParseError";
  }
}

// ---- Helpers ----

function utf16LeDecode(buf: Uint8Array): string {
  // Strip BOM if present
  let start = 0;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) start = 2;
  // Use TextDecoder when possible
  try {
    return new TextDecoder("utf-16le").decode(buf.subarray(start));
  } catch {
    let out = "";
    for (let i = start; i + 1 < buf.length; i += 2) {
      out += String.fromCharCode(buf[i] | (buf[i + 1] << 8));
    }
    return out;
  }
}

function tryParseJSON<T = any>(s: string | undefined | null): T | null {
  if (!s || typeof s !== "string") return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// Recursively expand any string fields that look like JSON.
function expand(node: any, depth = 0): any {
  if (depth > 8 || node == null) return node;
  if (typeof node === "string") {
    const trimmed = node.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      const parsed = tryParseJSON(trimmed);
      if (parsed != null) return expand(parsed, depth + 1);
    }
    return node;
  }
  if (Array.isArray(node)) return node.map((n) => expand(n, depth + 1));
  if (typeof node === "object") {
    const out: any = {};
    for (const k of Object.keys(node)) out[k] = expand(node[k], depth + 1);
    return out;
  }
  return node;
}

// Walk an object and collect all values matching a predicate.
function collect(node: any, predicate: (key: string, value: any, path: string[]) => boolean, path: string[] = [], acc: any[] = []): any[] {
  if (node == null) return acc;
  if (Array.isArray(node)) {
    node.forEach((v, i) => collect(v, predicate, [...path, String(i)], acc));
    return acc;
  }
  if (typeof node === "object") {
    for (const k of Object.keys(node)) {
      if (predicate(k, node[k], path)) acc.push(node[k]);
      collect(node[k], predicate, [...path, k], acc);
    }
  }
  return acc;
}

function normalizeColorLiteral(raw: string, allowBare = false): string[] {
  const token = raw.replace(/^['"]+|['"]+$/g, "").trim();
  if (!token) return [];

  if (/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(token)) {
    return [token.toUpperCase()];
  }

  if (/^0x[0-9a-fA-F]{6}$/i.test(token)) {
    return [`#${token.slice(2).toUpperCase()}`];
  }

  if (/^0x[0-9a-fA-F]{8}$/i.test(token)) {
    const hex = token.slice(2);
    return [`#${hex.slice(2).toUpperCase()}`];
  }

  if (allowBare && /^[0-9a-fA-F]{6}$/.test(token)) {
    return [`#${token.toUpperCase()}`];
  }

  if (allowBare && /^[0-9a-fA-F]{8}$/.test(token)) {
    return [`#${token.slice(2).toUpperCase()}`];
  }

  return [];
}

function extractColorLiterals(value: string, allowBare = false): string[] {
  const matches = new Set<string>();
  const patterns = [
    /#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?\b/g,
    /\b0x[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?\b/gi,
  ];

  for (const pattern of patterns) {
    for (const match of value.match(pattern) ?? []) {
      for (const color of normalizeColorLiteral(match, allowBare)) matches.add(color);
    }
  }

  return Array.from(matches);
}

// Try to find a colour string inside a property-value tree.
function findColor(node: any): string | null {
  if (node == null) return null;
  if (typeof node === "string") {
    const exact = normalizeColorLiteral(node, true);
    if (exact[0]) return exact[0];
    const [match] = extractColorLiterals(node, false);
    if (match) return match;
    return null;
  }
  if (Array.isArray(node)) {
    for (const v of node) {
      const r = findColor(v);
      if (r) return r;
    }
    return null;
  }
  if (typeof node === "object") {
    if (node.solid && node.solid.color) {
      const c = findColor(node.solid.color);
      if (c) return c;
    }
    if (node.expr && node.expr.Literal && typeof node.expr.Literal.Value === "string") {
      const exact = normalizeColorLiteral(node.expr.Literal.Value, true);
      if (exact[0]) return exact[0];
      const [match] = extractColorLiterals(node.expr.Literal.Value, false);
      if (match) return match;
    }
    for (const k of Object.keys(node)) {
      const r = findColor(node[k]);
      if (r) return r;
    }
  }
  return null;
}

function findColors(node: any, acc = new Set<string>()): string[] {
  if (node == null) return Array.from(acc);
  if (typeof node === "string") {
    for (const match of normalizeColorLiteral(node, true)) acc.add(match);
    for (const match of extractColorLiterals(node, false)) acc.add(match);
    return Array.from(acc);
  }
  if (Array.isArray(node)) {
    for (const value of node) findColors(value, acc);
    return Array.from(acc);
  }
  if (typeof node === "object") {
    if (node.solid?.color) findColors(node.solid.color, acc);
    if (typeof node.expr?.Literal?.Value === "string") {
      for (const match of normalizeColorLiteral(node.expr.Literal.Value, true)) acc.add(match);
      for (const match of extractColorLiterals(node.expr.Literal.Value, false)) acc.add(match);
    }
    for (const key of Object.keys(node)) findColors(node[key], acc);
  }
  return Array.from(acc);
}

function findNumber(node: any): number | null {
  if (node == null) return null;
  if (typeof node === "number") return node;
  if (typeof node === "string") {
    const n = parseFloat(node);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof node === "object") {
    if (node.expr?.Literal?.Value != null) {
      const v = String(node.expr.Literal.Value).replace(/[^\d.\-]/g, "");
      const n = parseFloat(v);
      return Number.isFinite(n) ? n : null;
    }
    for (const k of Object.keys(node)) {
      const r = findNumber(node[k]);
      if (r != null) return r;
    }
  }
  return null;
}

function findBool(node: any): boolean | null {
  if (node == null) return null;
  if (typeof node === "boolean") return node;
  if (typeof node === "string") {
    const v = node.trim().toLowerCase();
    if (v === "true") return true;
    if (v === "false") return false;
    return null;
  }
  if (Array.isArray(node)) {
    for (const v of node) {
      const r = findBool(v);
      if (r != null) return r;
    }
    return null;
  }
  if (typeof node === "object") {
    if (node.expr?.Literal?.Value != null) {
      const v = String(node.expr.Literal.Value).toLowerCase();
      if (v === "true") return true;
      if (v === "false") return false;
    }
    for (const k of Object.keys(node)) {
      const r = findBool(node[k]);
      if (r != null) return r;
    }
  }
  return null;
}

function findText(node: any): string | null {
  if (node == null) return null;
  if (typeof node === "string") {
    // Power BI literal strings are wrapped in quotes (e.g. "'Hello'") sometimes.
    const t = node.replace(/^'+|'+$/g, "").trim();
    return t || null;
  }
  if (typeof node === "object") {
    if (node.expr?.Literal?.Value != null) {
      const v = String(node.expr.Literal.Value).replace(/^'+|'+$/g, "").trim();
      return v || null;
    }
    for (const k of Object.keys(node)) {
      const r = findText(node[k]);
      if (r) return r;
    }
  }
  return null;
}

function extractTabOrderState(...sources: any[]): { tabOrderIndex: number | null; isHiddenFromTabOrder: boolean } {
  for (const source of sources) {
    if (source == null) continue;
    if (typeof source === "number") {
      if (source < 0) return { tabOrderIndex: null, isHiddenFromTabOrder: true };
      return { tabOrderIndex: Math.round(source), isHiddenFromTabOrder: false };
    }
    if (typeof source === "string") {
      const value = source.trim().toLowerCase().replace(/^['"]+|['"]+$/g, "");
      if (["-", "hidden", "hide", "excluded", "exclude", "none"].includes(value)) {
        return { tabOrderIndex: null, isHiddenFromTabOrder: true };
      }
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        if (parsed < 0) return { tabOrderIndex: null, isHiddenFromTabOrder: true };
        return { tabOrderIndex: Math.round(parsed), isHiddenFromTabOrder: false };
      }
      const cleaned = Number(value.replace(/[^\d.\-]/g, ""));
      if (Number.isFinite(cleaned)) {
        if (cleaned < 0) return { tabOrderIndex: null, isHiddenFromTabOrder: true };
        return { tabOrderIndex: Math.round(cleaned), isHiddenFromTabOrder: false };
      }
    }
    if (typeof source === "object") {
      const literal = source.expr?.Literal?.Value ?? source.expr?.literal?.value ?? source.value ?? source.Value;
      const fromLiteral = extractTabOrderState(literal);
      if (fromLiteral.tabOrderIndex != null || fromLiteral.isHiddenFromTabOrder) return fromLiteral;
    }
  }
  for (const source of sources) {
    if (source == null || typeof source !== "object") continue;
    const nestedTabOrderValues = collect(source, (key) => key.toLowerCase() === "taborder" || key.toLowerCase() === "taborderindex");
    for (const value of nestedTabOrderValues) {
      const state = extractTabOrderState(value);
      if (state.tabOrderIndex != null || state.isHiddenFromTabOrder) return state;
    }
    const hiddenFlags = collect(source, (key, value) => {
      const normalisedKey = key.toLowerCase();
      return (normalisedKey.includes("taborder") || normalisedKey.includes("tab")) &&
        (normalisedKey.includes("hidden") || normalisedKey.includes("hide") || normalisedKey.includes("exclude")) &&
        (typeof value === "boolean" || typeof value === "string");
    });
    for (const flag of hiddenFlags) {
      const isHidden = findBool(flag);
      if (isHidden === true) return { tabOrderIndex: null, isHiddenFromTabOrder: true };
    }
  }
  return { tabOrderIndex: null, isHiddenFromTabOrder: false };
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value != null && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

function layoutPositionTabOrderSources(visualContainer: unknown, cfg: unknown): unknown[] {
  const out: unknown[] = [];
  const visualContainerRecord = asRecord(visualContainer);
  const visualContainerConfig = asRecord(visualContainerRecord?.config);
  const cfgRecord = asRecord(cfg);
  const layoutLists = [cfgRecord?.layouts, visualContainerRecord?.layouts, visualContainerConfig?.layouts];
  for (const layouts of layoutLists) {
    if (!Array.isArray(layouts)) continue;
    for (const layout of layouts) {
      const position = asRecord(asRecord(layout)?.position);
      if (position?.tabOrder != null) out.push(position.tabOrder);
    }
  }
  return out;
}

function normalisePowerBiLayoutTabOrder(visuals: ParsedVisual[]): ParsedVisual[] {
  const authored = visuals.filter((v) => !v.isHiddenFromTabOrder && v.tabOrderIndex != null);
  const values = authored.map((v) => v.tabOrderIndex as number);
  const uniqueValues = new Set(values);

  if (
    authored.length < 2 ||
    uniqueValues.size !== authored.length ||
    !values.every((value) => Number.isInteger(value) && value >= 0 && value % 1000 === 0) ||
    Math.max(...values) < 1000
  ) {
    return visuals;
  }

  const rankByRawValue = new Map<number, number>();
  [...uniqueValues]
    .sort((a, b) => b - a)
    .forEach((value, index) => rankByRawValue.set(value, index + 1));

  return visuals.map((visual) => {
    if (visual.isHiddenFromTabOrder || visual.tabOrderIndex == null) return visual;
    const normalisedIndex = rankByRawValue.get(visual.tabOrderIndex);
    if (normalisedIndex == null) return visual;
    return { ...visual, tabOrder: normalisedIndex, tabOrderIndex: normalisedIndex };
  });
}

/** Key identifying a sibling level: the enclosing group id, or the page root. */
function siblingLevelKey(v: ParsedVisual): string {
  return v.parentGroupId ?? "__root__";
}

// Power BI tab order is nested, so the legacy layout values are normalised per sibling level (visuals that share a parent group, with top-level visuals as one level) rather than page-wide.
function normaliseTabOrderPerSiblingLevel(visuals: ParsedVisual[]): ParsedVisual[] {
  const levels = new Map<string, ParsedVisual[]>();
  for (const v of visuals) {
    const key = siblingLevelKey(v);
    if (!levels.has(key)) levels.set(key, []);
    levels.get(key)!.push(v);
  }
  const replacements = new Map<string, ParsedVisual>();
  for (const siblings of levels.values()) {
    const normalised = normalisePowerBiLayoutTabOrder(siblings);
    normalised.forEach((v, index) => {
      if (v !== siblings[index]) replacements.set(v.id, v);
    });
  }
  if (replacements.size === 0) return visuals;
  return visuals.map((v) => replacements.get(v.id) ?? v);
}

// Children of a group are positioned relative to the group, so the page position is the child's own offset plus the offset of every parent group up the chain.
function assignAbsolutePositions(visuals: ParsedVisual[]): void {
  const byId = new Map(visuals.map((v) => [v.id, v]));
  const resolved = new Map<string, { x: number; y: number }>();
  const resolve = (v: ParsedVisual, seen: Set<string>): { x: number; y: number } => {
    const cached = resolved.get(v.id);
    if (cached) return cached;
    let out = { x: Number(v.x) || 0, y: Number(v.y) || 0 };
    const parent = v.parentGroupId ? byId.get(v.parentGroupId) : undefined;
    if (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      const parentPos = resolve(parent, seen);
      out = { x: out.x + parentPos.x, y: out.y + parentPos.y };
    }
    resolved.set(v.id, out);
    return out;
  };
  for (const v of visuals) {
    const pos = resolve(v, new Set([v.id]));
    v.absoluteX = pos.x;
    v.absoluteY = pos.y;
  }
}

// Rank authored, visible visuals inside each sibling level from 1, then build the nested label ("1", "1.2") by walking up the group chain.
function assignTabOrderPaths(visuals: ParsedVisual[]): void {
  const byId = new Map(visuals.map((v) => [v.id, v]));
  const levels = new Map<string, ParsedVisual[]>();
  for (const v of visuals) {
    const key = siblingLevelKey(v);
    if (!levels.has(key)) levels.set(key, []);
    levels.get(key)!.push(v);
  }
  const rankById = new Map<string, number>();
  for (const siblings of levels.values()) {
    siblings
      .filter((v) => !v.isHiddenFromTabOrder && v.tabOrderIndex != null)
      .sort((a, b) => (a.tabOrderIndex as number) - (b.tabOrderIndex as number) || a.z - b.z)
      .forEach((v, index) => rankById.set(v.id, index + 1));
  }
  const pathOf = (v: ParsedVisual, seen: Set<string>): number[] | null => {
    const rank = rankById.get(v.id);
    if (rank == null) return null;
    const parent = v.parentGroupId ? byId.get(v.parentGroupId) : undefined;
    if (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      const parentPath = pathOf(parent, seen);
      if (parentPath) return [...parentPath, rank];
    }
    return [rank];
  };
  for (const v of visuals) {
    const path = pathOf(v, new Set([v.id]));
    v.tabOrderPath = path;
    v.tabOrderLabel = path ? path.join(".") : null;
  }
}



/** Page-level passes run after every visual is extracted: tab order normalised per sibling level, then page positions and nested tab order labels. Exported so tests can build pages the same way. */
export function finalisePageVisuals(rawVisuals: ParsedVisual[]): ParsedVisual[] {
  const visuals = normaliseTabOrderPerSiblingLevel(rawVisuals);
  assignAbsolutePositions(visuals);
  assignTabOrderPaths(visuals);
  return visuals;
}

// ---- Visual extraction ----

function extractVisual(visualContainer: any, idx: number): ParsedVisual {
  const cfg = expand(visualContainer.config);
  // A group container stores its metadata under singleVisualGroup (legacy Report/Layout) or visualGroup (PBIR visual.json) instead of singleVisual.
  const groupCfg = cfg?.singleVisualGroup ?? cfg?.visualGroup ?? null;
  const single = cfg?.singleVisual ?? groupCfg ?? {};
  const objects = single.objects ?? {};
  const vcObjects = single.vcObjects ?? {};

  const fontSizes: number[] = [];
  const textColors = new Set<string>();
  const fillColors = new Set<string>();

  const collectColors = (source: any, keys: string[], target: Set<string>) => {
    for (const key of keys) {
      collect(source, (k) => k === key).forEach((value) => {
        findColors(value).forEach((color) => target.add(color));
      });
    }
  };

  // Sweep all objects for fontSize / colour / fill
  collect(objects, (k) => k === "fontSize").forEach((v) => {
    const n = findNumber(v);
    if (n != null) fontSizes.push(n);
  });
  collectColors(objects, ["color", "fontColor", "labelColor"], textColors);
  collectColors(vcObjects, ["color", "fontColor", "labelColor"], textColors);
  collectColors(objects, ["fill", "dataPoint", "fillColor", "foreground", "markerColor"], fillColors);
  collectColors(vcObjects, ["fill", "dataPoint", "fillColor", "foreground", "markerColor"], fillColors);

  // Title. Power BI stores the visual title in two places depending on the
  // visual generation:
  //   - Legacy visuals: objects.title[0]
  //   - New on-object format (2023+ Card, etc.): vcObjects.title[0]
  // We read both and prefer whichever has explicit text/show.
  // Defaults: if no title entry exists at all → assume ON (Power BI default
  // for chart visuals). For visuals that don't auto-title (cards, slicers)
  // the visualTitle rule already requires explicit text.
  const legacyTitleEntry = objects.title?.[0] ?? null;
  const vcTitleEntry = vcObjects.title?.[0] ?? null;
  const legacyTitleObj = legacyTitleEntry?.properties ?? null;
  const vcTitleObj = vcTitleEntry?.properties ?? null;

  const legacyText = legacyTitleObj ? findText(legacyTitleObj.text) : null;
  const vcText = vcTitleObj ? findText(vcTitleObj.text) : null;
  const titleText = vcText ?? legacyText;

  const legacyShow = findBool(legacyTitleObj?.show ?? legacyTitleEntry?.show ?? null);
  const vcShow = findBool(vcTitleObj?.show ?? vcTitleEntry?.show ?? null);
  // Visible if either source explicitly says ON, or has text; OFF only if all
  // present sources say false.
  let titleVisible: boolean;
  if (vcShow != null || legacyShow != null) {
    titleVisible = (vcShow === true) || (legacyShow === true) ||
      (vcShow !== false && legacyShow !== false && !!titleText);
  } else {
    titleVisible = true;
  }
  if (titleText) titleVisible = titleVisible || true;

  const titleFontPt =
    (vcTitleObj ? findNumber(vcTitleObj.fontSize) : null) ??
    (legacyTitleObj ? findNumber(legacyTitleObj.fontSize) : null);
  const titleColor =
    (vcTitleObj ? findColor(vcTitleObj.fontColor ?? vcTitleObj.color) : null) ??
    (legacyTitleObj ? findColor(legacyTitleObj.fontColor ?? legacyTitleObj.color) : null);
  if (titleFontPt != null) fontSizes.push(titleFontPt);
  if (titleColor) textColors.add(titleColor);

  // Labels / categories / axes
  const labelObj = objects.labels?.[0]?.properties ?? null;
  const labelFontPt = labelObj ? findNumber(labelObj.fontSize) : null;
  const labelColor = labelObj ? findColor(labelObj.color) : null;
  if (labelFontPt != null) fontSizes.push(labelFontPt);
  if (labelColor) textColors.add(labelColor);

  const catObj = objects.categoryAxis?.[0]?.properties ?? objects.categoryLabels?.[0]?.properties ?? null;
  const categoryColor = catObj ? findColor(catObj.color ?? catObj.labelColor) : null;
  const catFontPt = catObj ? findNumber(catObj.fontSize) : null;
  if (catFontPt != null) fontSizes.push(catFontPt);
  if (categoryColor) textColors.add(categoryColor);

  const axisObj = objects.valueAxis?.[0]?.properties ?? null;
  const axisColor = axisObj ? findColor(axisObj.color ?? axisObj.labelColor) : null;
  const axisFontPt = axisObj ? findNumber(axisObj.fontSize) : null;
  if (axisFontPt != null) fontSizes.push(axisFontPt);
  if (axisColor) textColors.add(axisColor);

  // Axis titles. Power BI stores per-axis "showAxisTitle" inside categoryAxis
  // (X, for column charts) and valueAxis (Y). Visuals without axes (cards,
  // slicers, pies, treemaps, KPIs, gauges, tables/matrices, maps) shouldn't
  // be flagged.
  const AXIS_VISUALS = [
    "barChart","clusteredBarChart","stackedBarChart","hundredPercentStackedBarChart",
    "columnChart","clusteredColumnChart","stackedColumnChart","hundredPercentStackedColumnChart",
    "lineChart","areaChart","stackedAreaChart","scatterChart","ribbonChart","waterfallChart",
    "lineStackedColumnComboChart","lineClusteredColumnComboChart","funnel",
  ];
  const hasAxes = AXIS_VISUALS.includes(String(single.visualType ?? ""));
  const readAxisTitleShow = (obj: any): boolean | null => {
    if (!obj) return null;
    const t = obj.showAxisTitle ?? obj.axisTitle ?? null;
    if (t == null) return null;
    const b = findBool(t);
    if (b != null) return b;
    // Some files nest title visibility one level deeper.
    return findBool(t?.show) ?? null;
  };
  const xAxisTitleVisible = hasAxes ? readAxisTitleShow(catObj) : null;
  const yAxisTitleVisible = hasAxes ? readAxisTitleShow(axisObj) : null;

  // Background
  const bgObj = vcObjects.background?.[0]?.properties ?? objects.background?.[0]?.properties ?? null;
  const background = bgObj ? findColor(bgObj.color) : null;

  // Alt text  -  Power BI stores it under vcObjects.general[0].properties.altText
  const altSources = [
    vcObjects.general?.[0]?.properties?.altText,
    objects.general?.[0]?.properties?.altText,
    single.altText,
    visualContainer.altText,
  ];
  let altText: string | null = null;
  for (const a of altSources) {
    const t = findText(a);
    if (t) {
      altText = t;
      break;
    }
  }
  // Group alt text is always static (a group cannot use conditional formatting), but its storage path varies, so sweep the group config as a fallback.
  if (!altText && groupCfg) {
    for (const candidate of collect(groupCfg, (k) => k === "altText")) {
      const t = findText(candidate);
      if (t) {
        altText = t;
        break;
      }
    }
  }

  const visualType = groupCfg ? "visualGroup" : (single.visualType ?? single.type ?? "unknown");
  const groupDisplayName = groupCfg ? (findText(groupCfg.displayName) ?? null) : null;
  // Raw parentGroupName reference. extractPage resolves it to the enclosing group's visual id.
  const rawParentGroupName =
    findText(cfg?.parentGroupName) ??
    findText(single.parentGroupName) ??
    findText(visualContainer.parentGroupName) ??
    null;

  // Detect human-readable text inside shapes/textboxes/images. Power BI
  // stores rich-text content as runs of `textRuns[].value` inside
  // `paragraphs[]`, which can live under several object keys depending on
  // visual type (textbox uses `general.paragraphs`, shapes use
  // `shape.text`/`text.paragraphs`, etc.). We sweep recursively for any
  // non-empty `textRuns[*].value` or `paragraphs[*].textRuns[*].value`.
  const collectedTextRuns = collect(objects, (k) => k === "textRuns")
    .flat()
    .map((r: any) => (r && typeof r.value === "string" ? r.value : ""))
    .filter((s: string) => s.trim().length > 0);
  const hasText = collectedTextRuns.length > 0;

  // Field bindings. Power BI stores per-role projections under
  // `singleVisual.projections` as `{ Role: [{ queryRef: "Table.Col" }, ...] }`,
  // and the canonical field list under `prototypeQuery.Select[*].Name`.
  const fieldSet = new Set<string>();
  const cleanRef = (s: any): string | null => {
    if (typeof s !== "string") return null;
    let v = s.trim();
    if (!v) return null;
    // queryRefs look like "Sales.Amount" or "Sales[Amount]"  -  normalise to
    // "Sales[Amount]" for readability.
    const dot = v.match(/^([^.\[]+)\.(.+)$/);
    if (dot) v = `${dot[1]}[${dot[2]}]`;
    return v;
  };
  // (a) projections: `{ Role: [{ queryRef: "Sales.Amount" }, ...] }`.
  const projections = single.projections;
  if (projections && typeof projections === "object") {
    for (const role of Object.keys(projections)) {
      const arr = projections[role];
      if (Array.isArray(arr)) {
        for (const p of arr) {
          const ref = cleanRef(p?.queryRef ?? p?.Name ?? p?.name);
          if (ref) fieldSet.add(ref);
        }
      }
    }
  }
  // (b) prototypeQuery.Select entries  -  try Column/Measure.Property first
  //     (most reliable), falling back to the friendly .Name alias.
  const proto = single.prototypeQuery;
  const fromExpr = (node: any): string | null => {
    if (!node || typeof node !== "object") return null;
    const col = node.Column ?? node.Measure ?? null;
    if (col?.Property) {
      const src = col.Expression?.SourceRef?.Source ?? col.Expression?.SourceRef?.Entity ?? null;
      const entity = src && Array.isArray(proto?.From)
        ? (proto.From.find((f: any) => f.Name === src)?.Entity ?? src)
        : src;
      return entity ? `${entity}[${col.Property}]` : `[${col.Property}]`;
    }
    if (node.Aggregation?.Expression) return fromExpr(node.Aggregation.Expression);
    return null;
  };
  if (proto?.Select && Array.isArray(proto.Select)) {
    for (const s of proto.Select) {
      const fromCol = fromExpr(s);
      if (fromCol) { fieldSet.add(fromCol); continue; }
      const ref = cleanRef(s?.Name);
      if (ref) fieldSet.add(ref);
    }
  }
  // (c) Last-resort sweep: any nested object with a `queryRef` string.
  if (fieldSet.size === 0) {
    collect(single, (k, val) => k === "queryRef" && typeof val === "string").forEach((v: any) => {
      const ref = cleanRef(v);
      if (ref) fieldSet.add(ref);
    });
  }
  const fields = Array.from(fieldSet);

  const x = Number(visualContainer.x ?? 0);
  const y = Number(visualContainer.y ?? 0);
  const w = Number(visualContainer.width ?? 0);
  const h = Number(visualContainer.height ?? 0);
  const z = Number(visualContainer.z ?? idx);

  // Tab order extraction. Power BI stores it under
  //   singleVisual.objects.general[0].properties.tabOrder
  // as a numeric Literal. -1 means "hidden from tab order" (decorative).
  // Also fall back to vcObjects.general or a top-level container field.
  const tabOrderState = extractTabOrderState(
    ...layoutPositionTabOrderSources(visualContainer, cfg),
    objects.general?.[0]?.properties?.tabOrder,
    vcObjects.general?.[0]?.properties?.tabOrder,
    visualContainer.tabOrder,
    single.tabOrder,
    visualContainer.config?.tabOrder,
    visualContainer,
    single,
  );

  // Decorative = pure shape/image with no text, no alt text, no fields, no title text.
  const typeLc = String(visualType).toLowerCase();
  const isShapeOrImage = ["shape", "image"].some((p) => typeLc.includes(p)) ||
    ["text", "label", "header", "background"].includes(typeLc);
  const isDecorative = isShapeOrImage && !hasText && !altText && fieldSet.size === 0 && !titleText;

  // Group containers keep their identifier on the config itself, and child visuals reference it through parentGroupName.
  const internalName = single.name ?? cfg?.name ?? visualContainer.name ?? `Visual ${idx + 1}`;
  const visualId = String(visualContainer.id ?? single.name ?? cfg?.name ?? visualContainer.name ?? `v${idx}`);
  // PBIR stores "hidden until shown" as isHidden on visual.json; a .pbix layout stores it as display.mode "hidden" on the visual config.
  const rawVisual = visualContainer.rawVisual ?? cfg?.rawVisual ?? null;
  const displayMode = String(single?.display?.mode ?? cfg?.singleVisual?.display?.mode ?? "").toLowerCase();
  const isHiddenByDefault = rawVisual?.isHidden === true || displayMode === "hidden";
  const displayName = titleText ?? groupDisplayName ?? String(internalName);

  return {
    visualId,
    id: visualId,
    name: String(internalName),
    displayName,
    type: String(visualType),
    x, y, width: w, height: h, w, h, z,
    altText,
    titleVisible,
    titleText,
    titleFontPt,
    titleColor,
    labelFontPt,
    labelColor,
    categoryColor,
    axisColor,
    background,
    hasAxes,
    xAxisTitleVisible,
    yAxisTitleVisible,
    fontSizes,
    textColors: Array.from(textColors),
    fillColors: Array.from(fillColors),
    hasText,
    fields,
    tabOrder: tabOrderState.isHiddenFromTabOrder ? -1 : tabOrderState.tabOrderIndex,
    tabOrderIndex: tabOrderState.tabOrderIndex,
    isHiddenFromTabOrder: tabOrderState.isHiddenFromTabOrder,
    isDecorative,
    groupDisplayName,
    parentGroupId: rawParentGroupName,
    absoluteX: x,
    absoluteY: y,
    tabOrderPath: null,
    tabOrderLabel: null,
    isHiddenByDefault,
    rawObjects: { objects, vcObjects, config: cfg, visualContainer },
  };
}

export function extractPage(section: any, canvasW: number, canvasH: number): ParsedPage {
  const cfg = expand(section.config) ?? {};
  const visualContainers = (section.visualContainers ?? []).map((vc: any) => ({
    ...vc,
    config: expand(vc.config),
    filters: expand(vc.filters),
    query: expand(vc.query),
  }));

  const pageW = Number(section.width ?? canvasW);
  const pageH = Number(section.height ?? canvasH);

  // "Page title"  -  Power BI doesn't have a native page title, so we treat
  // a top-of-canvas text/card visual whose y is in the top 10% as a page title.
  let pageTitleVisible = false;
  for (const vc of visualContainers) {
    const single = vc.config?.singleVisual;
    if (!single) continue;
    const isText = ["textbox", "card", "multiRowCard"].includes(single.visualType);
    if (isText && Number(vc.y) < pageH * 0.1) {
      pageTitleVisible = true;
      break;
    }
  }

  const rawVisuals: ParsedVisual[] = visualContainers.map((vc: any, i: number) => extractVisual(vc, i));

  // Resolve each child's raw parentGroupName reference to the enclosing group container's visual id. Nested groups resolve the same way because a group can itself carry a parentGroupName.
  const groupIdByName = new Map<string, string>();
  for (const v of rawVisuals) {
    if (v.type === "visualGroup") groupIdByName.set(v.name, v.id);
  }
  for (const v of rawVisuals) {
    if (!v.parentGroupId) continue;
    v.parentGroupId = groupIdByName.get(v.parentGroupId) ?? null;
  }

  // Tab order is normalised per sibling level, then absolute positions and nested tab order labels are derived.
  const visuals = finalisePageVisuals(rawVisuals);

  return {
    id: String(section.name ?? section.id ?? "page"),
    name: String(section.name ?? "page"),
    displayName: String(section.displayName ?? section.name ?? "Page"),
    width: pageW,
    height: pageH,
    hidden: Boolean(cfg?.visibility === 1 || section.visibility === 1),
    pageTitleVisible,
    visuals,
  };
}

export async function parsePbix(file: File): Promise<ParsedReport> {
  if (!file) throw new PBIXParseError("No file provided");
  if (!file.name.toLowerCase().endsWith(".pbix")) {
    throw new PBIXParseError("File must be a .pbix file");
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch (e) {
    throw new PBIXParseError("Could not open .pbix  -  file may be corrupted or password-protected.");
  }

  // Find the layout entry. Newer PBIX use "Report/Layout"; some variants nest it.
  const layoutEntry =
    zip.file("Report/Layout") ||
    zip.file(/Report\/Layout$/i)[0] ||
    zip.file(/Layout$/i).find((f) => f.name.toLowerCase().includes("report"));

  if (!layoutEntry) {
    throw new PBIXParseError("No Report/Layout found. This PBIX format isn't supported (it may be a template or encrypted).");
  }

  const buf = await layoutEntry.async("uint8array");
  const text = utf16LeDecode(buf);
  const layout = tryParseJSON<any>(text) ?? tryParseJSON<any>(text.replace(/^\uFEFF/, ""));
  if (!layout) throw new PBIXParseError("Layout JSON could not be parsed.");

  // Same build step as PBIR, so both formats produce identical results.
  return buildReportFromLayout(layout, file.name, file.size);
}

/** Build a ParsedReport from an already-parsed Power BI layout object.
 *  Shared by the PBIX parser (Report/Layout) and the PBIR parser (legacy
 *  Layout file or synthesised from split-file PBIR projects). */
export function buildReportFromLayout(
  layout: any,
  fileName: string,
  fileSize: number,
  opts?: { includeHidden?: boolean },
): ParsedReport {
  const canvasW =
    Number(layout?.config ? expand(layout.config)?.settings?.canvasSize?.width : 0) ||
    Number(layout?.layoutOptimization === 0 ? 1280 : 0) ||
    1280;
  const canvasH =
    Number(layout?.config ? expand(layout.config)?.settings?.canvasSize?.height : 0) || 720;

  const cfg = expand(layout.config) ?? {};
  const theme = cfg?.themeCollection?.baseTheme ?? cfg?.theme ?? {};
  const themeColors: string[] = [];
  collect(theme, (k) => k === "dataColors" || k === "background" || k === "foreground" || k === "tableAccent").forEach((v) => {
    if (Array.isArray(v)) v.forEach((c) => typeof c === "string" && themeColors.push(c));
    else if (typeof v === "string") themeColors.push(v);
  });

  const sections = layout.sections ?? [];
  const pages = sections
    .map((s: any) => extractPage(s, canvasW, canvasH))
    .filter((p: ParsedPage) => opts?.includeHidden || !p.hidden);

  return {
    fileName,
    fileSize,
    canvasWidth: canvasW,
    canvasHeight: canvasH,
    themeColors: Array.from(new Set(themeColors)).slice(0, 32),
    pages,
    bookmarks: extractBookmarks(cfg),
  };
}
