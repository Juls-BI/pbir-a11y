// Modular accessibility rules engine.
// Input: ParsedReport from pbixParser. Output: AnalysisResult.

import type { ParsedReport, ParsedVisual, ParsedPage, ParsedBookmark } from "./pbixParser";
import { evaluateContrast } from "./contrastUtils";
import { findCollisions } from "./colourblindUtils";
import { evaluateFontSize, minFontPt } from "./fontScaling";
import { clutterIndex } from "./clutterIndex";

export type Severity = "fail" | "warn" | "pass" | "info";
export type Category =
  | "contrast"
  | "colourblind"
  | "altText"
  | "clutter"
  | "pageTitles"
  | "visualTitles"
  | "axisTitles"
  | "fontScaling"
  | "tabOrder"
  | "targetSize"
  | "other";

// Which checks the user wants to run. All true = run everything.
// `colourblind` is now a UI toggle (not an automated audit rule): when on,
// the Results page surfaces an embedded Colour-Blindness Simulator so users
// can verify a screenshot of the report alongside the audit findings.
export interface CheckSelection {
  contrast: boolean;
  colourblind: boolean;
  altText: boolean;
  clutter: boolean;
  pageTitles: boolean;
  visualTitles: boolean;
  axisTitles: boolean;
  fontScaling: boolean;
  tabOrder: boolean;
  targetSize: boolean;
  customVisuals: boolean;
}

export const ALL_CHECKS: CheckSelection = {
  contrast: true,
  // Colour-blindness is NOT an automated audit rule (PBIX colour storage
  // is too varied for a reliable static parse). When on, this surfaces the
  // embedded Colour-Blindness Simulator on the Results page.
  colourblind: true,
  altText: true,
  clutter: true,
  pageTitles: true,
  visualTitles: true,
  axisTitles: true,
  fontScaling: true,
  tabOrder: true,
  targetSize: true,
  customVisuals: true,
};

export interface Issue {
  id: string;
  category: Category;
  severity: Severity;
  title: string;
  detail: string;
  why: string;
  fix: string;
  pageId?: string;
  visualId?: string;
}

export interface VisualReport {
  visual: ParsedVisual;
  issues: Issue[];
  contrastChecks: { what: string; fg: string; bg: string; ratio: number; level: string; passAA: boolean }[];
}

export interface PageReport {
  page: ParsedPage;
  issues: Issue[];
  visuals: VisualReport[];
  clutter: ReturnType<typeof clutterIndex>;
  /** Bookmark whose view gave the clutter result, or null for the page as it opens. */
  clutterView?: string | null;
}

export interface AnalysisResult {
  fileName: string;
  fileSize: number;
  canvasWidth: number;
  canvasHeight: number;
  requiredMinPt: number;
  /** When true, the Results page surfaces an embedded Colour-Blindness Simulator alongside the audit. */
  runCvdSimulator?: boolean;
  /** When true, the Results page surfaces the advisory Custom Visuals Warning card. */
  runCustomVisualsCheck?: boolean;
  pages: PageReport[];
  /** Bookmarks read from the report, passed through for the non-scored bookmark notes. */
  bookmarks?: ParsedBookmark[];
  summary: {
    pageCount: number;
    visualCount: number;
    issueCount: number;
    byCategory: Record<Category, { fail: number; warn: number; pass: number }>;
    overallScore: number; // 0-100
  };
}

const PLACEHOLDER_ALT = [
  "alt text",
  "enter alt text",
  "type alt text",
  "image",
  "visual",
  "chart",
  "untitled",
];

// Map Power BI internal visual type ids to human-friendly chart names.
const FRIENDLY_TYPES: Record<string, string> = {
  barChart: "Bar chart",
  clusteredBarChart: "Clustered bar chart",
  stackedBarChart: "Stacked bar chart",
  hundredPercentStackedBarChart: "100% stacked bar chart",
  columnChart: "Column chart",
  clusteredColumnChart: "Clustered column chart",
  stackedColumnChart: "Stacked column chart",
  hundredPercentStackedColumnChart: "100% stacked column chart",
  lineChart: "Line chart",
  areaChart: "Area chart",
  stackedAreaChart: "Stacked area chart",
  lineStackedColumnComboChart: "Line + stacked column",
  lineClusteredColumnComboChart: "Line + clustered column",
  pieChart: "Pie chart",
  donutChart: "Donut chart",
  funnel: "Funnel chart",
  scatterChart: "Scatter chart",
  treemap: "Treemap",
  map: "Map",
  filledMap: "Filled map",
  shapeMap: "Shape map",
  azureMap: "Azure map",
  card: "Card",
  cardVisual: "Card",
  multiRowCard: "Multi-row card",
  cardStrip: "KPI card strip",
  kpi: "KPI",
  gauge: "Gauge",
  tableEx: "Table",
  pivotTable: "Matrix",
  matrix: "Matrix",
  slicer: "Slicer",
  advancedSlicerVisual: "Slicer",
  listSlicer: "List slicer",
  textbox: "Text box",
  text: "Text box",
  image: "Image",
  shape: "Shape",
  basicShape: "Shape",
  actionButton: "Button",
  pageNavigator: "Page navigator",
  bookmarkNavigator: "Bookmark navigator",
  decompositionTreeVisual: "Decomposition tree",
  ribbonChart: "Ribbon chart",
  waterfallChart: "Waterfall chart",
  qnaVisual: "Q&A",
  visualGroup: "Visual group",
};

export function friendlyType(t: string): string {
  return FRIENDLY_TYPES[t] ?? t.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()).trim();
}

// Human-readable label for a visual. Always include the visual type, plus
// either the visible title or  -  when there is no title  -  the bound fields,
// so authors can tell apart multiple visuals of the same type. Examples:
//   `Bar chart "Sales by region"`
//   `Slicer · fields: Date[Year], Product[Category]`
//   `Card (no title, no fields)`
// Power BI's internal `name` (a GUID-like id) is intentionally NOT used  - 
// it isn't visible to authors in Power BI Desktop and adds noise.
export function describeVisual(v: ParsedVisual): string {
  const type = friendlyType(v.type);
  if (isVisualGroup(v)) {
    const groupName = v.groupDisplayName?.trim();
    return groupName ? `Visual group "${groupName}"` : "Visual group (unnamed)";
  }
  const title = v.titleText?.trim();
  if (title && title.length > 0) return `${type} "${title}"`;
  const fields = (v.fields ?? []).slice(0, 3);
  if (fields.length > 0) {
    const more = (v.fields?.length ?? 0) > fields.length ? ` +${(v.fields!.length - fields.length)} more` : "";
    return `${type} · fields: ${fields.join(", ")}${more}`;
  }
  return `${type} (no title, no fields)`;
}

/** True when the visual is a group container (Power BI Selection pane group) rather than a real visual. */
export function isVisualGroup(v: ParsedVisual): boolean {
  return (v.type ?? "").toLowerCase().trim() === "visualgroup";
}

/** Default group names Power BI assigns automatically, which carry no meaning for screen reader users. */
const DEFAULT_GROUP_NAME = /^group\s*\d*$/i;

// Type-pattern helpers used by the rules below.
function typeIs(v: ParsedVisual, ...patterns: string[]): boolean {
  const t = (v.type ?? "").toLowerCase().trim();
  return patterns.some((p) => t.includes(p));
}

// "Pure decoration" = a shape/textbox/image visual with no text inside it.
// These are visual scaffolding (dividers, background panels, decorative
// images) and don't need alt text. As soon as a shape carries text, screen
// reader users need an alt-text equivalent.
function isPureDecoration(v: ParsedVisual): boolean {
  const t = (v.type ?? "").toLowerCase().trim();
  if (!t) return true;
  if (new Set(["text", "label", "header", "background"]).has(t)) return !v.hasText;
  const decorative = ["shape", "textbox", "image"].some((p) => t.includes(p));
  return decorative && !v.hasText;
}

// Visuals that don't take a chart-style title (shapes, buttons, nav, slicers,
// text boxes, images). Title-rule scope is narrower than alt-text scope.
// Visuals that don't take a chart-style title (pure shapes, text boxes,
// images, buttons, page/bookmark navigators). Slicers and all data charts
// DO need a visible title so users  -  and screen-reader users  -  know what
// the control filters or the chart shows.
function skipTitleCheck(v: ParsedVisual): boolean {
  return typeIs(v, "shape", "textbox", "image", "button", "navigator")
    || ["text", "label", "header", "background"].includes((v.type ?? "").toLowerCase().trim());
}

// ---- Per-visual rules ----

function altTextRule(v: ParsedVisual, groupNameById?: Map<string, string | null>): Issue | null {
  // Only skip pure decoration (empty shapes, textboxes, images). Buttons,
  // navigators, slicers and shapes-containing-text DO need alt text so screen
  // reader users get an equivalent of what sighted users see.
  // A group container is never treated as pure decoration: keyboard focus lands on the group before its contents, so it needs its own alt text.
  const isGroup = isVisualGroup(v);
  if (!isGroup && isPureDecoration(v)) return null;

  // Elements inside a group are still checked individually. The group name is added to the detail text only, so issue ids never change.
  let insideGroup = "";
  if (v.parentGroupId) {
    const parentName = groupNameById?.get(v.parentGroupId)?.trim();
    insideGroup = parentName ? ` (inside group "${parentName}")` : " (inside a group)";
  }

  if (!v.altText) {
    return {
      id: `${v.id}-alt-missing`,
      category: "altText",
      severity: "fail",
      title: isGroup ? "Missing group alt text" : "Missing alt text",
      detail: `${describeVisual(v)} has no alt text.${insideGroup}`,
      why: isGroup
        ? "Keyboard and screen reader users reach the group before the visuals inside it, so the group needs alt text that says what the group is."
        : "Screen reader users rely on alt text to understand non-text visuals.",
      fix: isGroup
        ? "In Power BI, select the group in the Selection pane → Format pane → Properties → Alt text. Describe what the group contains, keeping it general because group alt text cannot use conditional formatting."
        : "In Power BI, select the visual → Format pane → General → Alt text. Describe what the visual shows and the key insight.",
      visualId: v.id,
    };
  }
  const t = v.altText.trim().toLowerCase();
  if (t.length < 4) {
    return {
      id: `${v.id}-alt-empty`,
      category: "altText",
      severity: "fail",
      title: isGroup ? "Empty group alt text" : "Empty alt text",
      detail: `${describeVisual(v)} has alt text that is too short (${v.altText.length} chars).${insideGroup}`,
      why: "Screen readers will announce nothing useful for very short alt text.",
      fix: isGroup
        ? "Write a short phrase naming what the group contains, for example \"Revenue summary: donut chart and total card\"."
        : "Write a descriptive sentence covering both the chart type and the insight it conveys.",
      visualId: v.id,
    };
  }
  const isPlaceholder =
    PLACEHOLDER_ALT.some((p) => t === p || t.startsWith(p)) ||
    (isGroup && DEFAULT_GROUP_NAME.test(t));
  if (isPlaceholder) {
    return {
      id: `${v.id}-alt-placeholder`,
      category: "altText",
      severity: "fail",
      title: isGroup ? "Placeholder group alt text" : "Placeholder alt text",
      detail: `${describeVisual(v)} uses placeholder alt text: "${v.altText}"${insideGroup}`,
      why: "Placeholder text gives users nothing meaningful and signals the field was skipped.",
      fix: isGroup
        ? "Replace it with a short phrase naming what the group contains, so users know what they are about to move through."
        : "Replace with a concrete description of the data and trend shown.",
      visualId: v.id,
    };
  }
  return null;
}

// Visual types that do NOT get an auto-generated title from Power BI when
// the user leaves the title field blank  -  slicers and cards display nothing
// in their title bar unless the author types something. For data charts
// (bar/column/line/etc.) Power BI fills the title from the bound field, so
// an absent titleText is acceptable there.
function requiresExplicitTitleText(v: ParsedVisual): boolean {
  const t = (v.type ?? "").toLowerCase().trim();
  return [
    "slicer", "advancedslicervisual", "listslicer",
    "card", "cardvisual", "multirowcard", "kpi", "gauge",
  ].some((p) => t.includes(p));
}

function visualTitleRule(v: ParsedVisual): Issue | null {
  // Shapes, text boxes, images, buttons and navigators don't take a chart-
  // style title. Slicers and all data charts DO.
  if (skipTitleCheck(v)) return null;
  if (!v.titleVisible) {
    return {
      id: `${v.id}-title-off`,
      category: "visualTitles",
      severity: "warn",
      title: "Visual title turned off",
      detail: `${describeVisual(v)} has its title disabled.`,
      why: "Visible titles help all users  -  and especially low-vision users  -  orient themselves on a page.",
      fix: "Format pane → Title → toggle On, and provide a short, specific title.",
      visualId: v.id,
    };
  }
  // Empty authored title string  -  flag everywhere.
  if (v.titleText != null && v.titleText.trim().length === 0) {
    return {
      id: `${v.id}-title-empty`,
      category: "visualTitles",
      severity: "warn",
      title: "Empty visual title",
      detail: `${describeVisual(v)} has its title turned on but no text.`,
      why: "An empty title bar gives sighted users nothing to read and screen readers nothing to announce.",
      fix: "Format pane → Title → type a short, specific title (for slicers, name the field being filtered).",
      visualId: v.id,
    };
  }
  // Slicers, cards, KPIs and gauges don't auto-generate a title from the
  // bound field. If no titleText was authored, there's literally no title
  // displayed  -  flag it.
  if (!v.titleText && requiresExplicitTitleText(v)) {
    return {
      id: `${v.id}-title-missing`,
      category: "visualTitles",
      severity: "warn",
      title: "Missing visual title",
      detail: `${describeVisual(v)} has no title text. Slicers and cards don't auto-generate one, so nothing is shown.`,
      why: "Without a written title, sighted users have no label and screen readers announce nothing for the visual.",
      fix: "Format pane → Title → toggle On and type a short, specific title (for slicers, name the field being filtered).",
      visualId: v.id,
    };
  }
  return null;
}

function axisTitleRule(v: ParsedVisual): Issue[] {
  if (!v.hasAxes) return [];
  const out: Issue[] = [];
  if (v.xAxisTitleVisible === false) {
    out.push({
      id: `${v.id}-x-axis-title-off`,
      category: "axisTitles",
      severity: "warn",
      title: "X-axis title turned off",
      detail: `${describeVisual(v)} has no visible X-axis title.`,
      why: "Axis titles tell readers  -  and screen-reader users  -  what the axis represents and the unit of measure.",
      fix: "Format pane → X-axis → Title → toggle On, and write a short label including the unit.",
      visualId: v.id,
    });
  }
  if (v.yAxisTitleVisible === false) {
    out.push({
      id: `${v.id}-y-axis-title-off`,
      category: "axisTitles",
      severity: "warn",
      title: "Y-axis title turned off",
      detail: `${describeVisual(v)} has no visible Y-axis title.`,
      why: "Axis titles tell readers  -  and screen-reader users  -  what the axis represents and the unit of measure.",
      fix: "Format pane → Y-axis → Title → toggle On, and write a short label including the unit.",
      visualId: v.id,
    });
  }
  return out;
}

function fontSizeRule(v: ParsedVisual, canvasW: number, canvasH: number): Issue | null {
  const required = minFontPt(canvasW, canvasH);
  const tooSmall = v.fontSizes.filter((p) => p > 0 && p < required);
  if (tooSmall.length === 0) return null;
  const min = Math.min(...tooSmall);
  return {
    id: `${v.id}-font-small`,
    category: "fontScaling",
    severity: "warn",
    title: `Font below minimum (${min}pt)`,
    detail: `${describeVisual(v)} has text at ${min}pt; minimum for this canvas is ${required}pt.`,
    why: "Below-minimum text becomes unreadable when the report is projected or viewed on larger displays.",
    fix: `Open the Format pane and bump every font size to at least ${required}pt (titles, labels, axes).`,
    visualId: v.id,
  };
}

function contrastChecksFor(v: ParsedVisual): { what: string; fg: string; bg: string; ratio: number; level: string; passAA: boolean }[] {
  const bg = v.background ?? "#FFFFFF";
  const checks: { what: string; fg: string; bg: string; ratio: number; level: string; passAA: boolean }[] = [];
  const pairs: [string, string | null, number | null][] = [
    ["Title", v.titleColor, v.titleFontPt],
    ["Data labels", v.labelColor, v.labelFontPt],
    ["Category labels", v.categoryColor, null],
    ["Axis labels", v.axisColor, null],
  ];
  for (const [label, fg, pt] of pairs) {
    if (!fg) continue;
    const isLarge = pt != null && pt >= 18;
    const r = evaluateContrast(fg, bg, isLarge);
    if (!r) continue;
    checks.push({ what: label, fg, bg, ratio: r.ratio, level: r.level, passAA: r.passAA });
  }
  return checks;
}

function contrastIssues(v: ParsedVisual, checks: ReturnType<typeof contrastChecksFor>): Issue[] {
  return checks
    .filter((c) => !c.passAA)
    .map<Issue>((c) => ({
      id: `${v.id}-contrast-${c.what}`,
      category: "contrast",
      severity: "fail",
      title: `Low contrast: ${c.what} (${c.ratio}:1)`,
      detail: `${c.what} colour ${c.fg} on background ${c.bg} fails WCAG AA (need ≥ 4.5:1, or 3:1 for large text).`,
      why: "Insufficient contrast makes text hard to read for users with low vision or in bright environments.",
      fix: "Pick a darker text colour (or lighter background) until contrast reaches at least 4.5:1. Try the WebAIM contrast checker.",
      visualId: v.id,
    }));
}

// Non-text contrast (WCAG 1.4.11, AA, 3:1)  -  applies to graphical objects
// needed to understand the content: data series fills/marks, and axis lines.
// We check each unique series fill colour against the visual background.
function nonTextContrastIssues(v: ParsedVisual): Issue[] {
  const bg = v.background ?? "#FFFFFF";
  const fills = Array.from(new Set(v.fillColors)).filter(Boolean);
  if (fills.length === 0) return [];
  const failing: { fg: string; ratio: number }[] = [];
  for (const fg of fills) {
    // Skip if the "fill" we picked up is actually the background itself.
    if (fg.toLowerCase() === bg.toLowerCase()) continue;
    const r = evaluateContrast(fg, bg, false);
    if (!r) continue;
    if (r.ratio < 3) failing.push({ fg, ratio: r.ratio });
  }
  if (failing.length === 0) return [];
  return failing.map<Issue>((f) => ({
    id: `${v.id}-noncontrast-${f.fg}`,
    category: "contrast",
    severity: "fail",
    title: `Low non-text contrast: ${f.fg} (${f.ratio}:1)`,
    detail: `Data colour ${f.fg} on background ${bg} fails WCAG 1.4.11 non-text contrast (need ≥ 3:1).`,
    why: "Bars, lines, points and other graphical objects must contrast at least 3:1 with their background so users with low vision can perceive them.",
    fix: "Darken the series colour (or lighten the background) until the ratio reaches 3:1. Avoid pale tints on white backgrounds.",
    visualId: v.id,
  }));
}

function colourblindIssues(v: ParsedVisual): Issue[] {
  const palette = Array.from(new Set(v.fillColors)).slice(0, 12);
  const issues: Issue[] = [];

  if (palette.length < 2) return issues;

  // Per-CVD-type pairwise collisions among the series colours. We do NOT
  // attempt a heuristic "red / amber / green" detection from the layout JSON:
  // PBIX colour storage is far too varied (theme tokens, conditional
  // formatting rules, dataPoint overrides, on-object themes) for a static
  // parse to reliably extract the *rendered* palette. Instead we surface a
  // recommendation in the UI to run the visual through the Colour Blindness
  // Simulator on a screenshot  -  the only way to verify the rendered output.
  const collisions = findCollisions(palette);
  if (collisions.length > 0) {
    const byType: Record<string, typeof collisions> = {};
    for (const c of collisions) (byType[c.type] ||= []).push(c);
    for (const [type, list] of Object.entries(byType)) {
      issues.push({
        id: `${v.id}-cvd-${type}`,
        category: "colourblind",
        severity: "warn",
        title: `Series indistinguishable for ${type}`,
        detail: `${list.length} colour pair${list.length > 1 ? "s" : ""} in ${describeVisual(v)} collide under ${type} simulation.`,
        why: "Roughly 8% of men and 0.5% of women have some form of colour blindness.",
        fix: "Use a colourblind-safe palette (Okabe-Ito, viridis), add patterns/markers, or label series directly so meaning isn't carried by hue alone.",
        visualId: v.id,
      });
    }
  }
  return issues;
}

// ---- Page rule ----

function pageTitleRule(p: ParsedPage): Issue | null {
  if (p.pageTitleVisible) return null;
  return {
    id: `${p.id}-page-title-missing`,
    category: "pageTitles",
    severity: "warn",
    title: "No visible page title",
    detail: `Page "${p.displayName}" has no text/card visual near the top acting as a page title.`,
    why: "A clear page title anchors the reader and is announced first by screen readers.",
    fix: "Add a Text box at the top of the page with the page name as a heading.",
    pageId: p.id,
  };
}

// ---- Tab order rule (WCAG 2.4.3 Focus Order) ----
// Hybrid strictness:
//  - Duplicate or non-numeric tabOrder values → Fail.
//  - Decorative shapes/images with tabOrder >= 0 (i.e. focusable) → Warn,
//    plus a "suggested decorative" hint to set them to -1.
//  - Hidden visuals are excluded from tab-order validation.
//  - Visuals with no tabOrder authored are not treated as failures; Power BI
//    can append them using its default order.
/**
 * Canonical filter for tab-order checks on a page.
 * Centralised so per-visual checks and the page-level summary always
 * operate on the same set of visuals.
 *
 * - `visible`     : visuals NOT explicitly hidden from tab order
 *                   (Selection pane → "-", i.e. `isHiddenFromTabOrder === true`).
 * - `authored`    : visible visuals that have an explicit `tabOrderIndex`.
 *                   These are the ones the author included in the Selection
 *                   pane's tab order. Visuals with `tabOrderIndex == null`
 *                   are excluded  -  Power BI will append them in default order,
 *                   but they are not part of the authored sequence and must
 *                   not influence reading-order comparisons.
 * - `unauthored`  : visible visuals with no explicit tab order.
 * - `hidden`      : visuals explicitly excluded from tab order.
 */
export interface TabOrderEligibility {
  visible: ParsedVisual[];
  authored: { v: ParsedVisual; t: number }[];
  unauthored: ParsedVisual[];
  hidden: ParsedVisual[];
}

export interface TabOrderDebugVisual {
  id: string;
  label: string;
  tabOrderIndex: number;
  x: number;
  y: number;
  height: number;
  rowIndex: number;
}

export interface TabOrderDebugRow {
  rowIndex: number;
  yStart: number;
  yEnd: number;
  visualIds: string[];
}

export interface TabOrderFlaggedPair {
  before: TabOrderDebugVisual;
  after: TabOrderDebugVisual;
}

export interface TabOrderReadingOrderDebug {
  rowTol: number;
  medianHeight: number;
  heights: number[];
  rows: TabOrderDebugRow[];
  authored: TabOrderDebugVisual[];
  expectedSeq: TabOrderDebugVisual[];
  actualSeq: TabOrderDebugVisual[];
  flaggedPairs: TabOrderFlaggedPair[];
}

export function getTabOrderEligibleVisuals(p: ParsedPage): TabOrderEligibility {
  const hidden = p.visuals.filter((v) => v.isHiddenFromTabOrder);
  const visible = p.visuals.filter((v) => !v.isHiddenFromTabOrder);
  const authored = visible
    .filter((v) => v.tabOrderIndex != null)
    .map((v) => ({ v, t: v.tabOrderIndex as number }));
  const unauthored = visible.filter((v) => v.tabOrderIndex == null);
  return { visible, authored, unauthored, hidden };
}

function visualHeight(v: ParsedVisual): number {
  const height = Number(v.height);
  if (Number.isFinite(height) && height > 0) return height;
  const legacyHeight = Number(v.h);
  return Number.isFinite(legacyHeight) && legacyHeight > 0 ? legacyHeight : 0;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const mid = Math.floor(values.length / 2);
  if (values.length % 2 === 1) return values[mid];
  return (values[mid - 1] + values[mid]) / 2;
}

function summariseTabOrderVisual(
  entry: { v: ParsedVisual; t: number },
  rowOf: Map<string, number>,
): TabOrderDebugVisual {
  return {
    id: entry.v.id,
    label: describeVisual(entry.v),
    tabOrderIndex: entry.t,
    x: entry.v.x,
    y: entry.v.y,
    height: visualHeight(entry.v),
    rowIndex: rowOf.get(entry.v.id) ?? 0,
  };
}

function clusterTabOrderRows(
  authored: { v: ParsedVisual; t: number }[],
  rowTol: number,
): { rows: TabOrderDebugRow[]; rowOf: Map<string, number> } {
  const yValues = [...new Set(authored.map((entry) => entry.v.y).filter((value) => Number.isFinite(value)))]
    .sort((a, b) => a - b);
  const bands: Array<{ yStart: number; yEnd: number; total: number; count: number }> = [];

  for (const y of yValues) {
    const last = bands[bands.length - 1];
    if (!last) {
      bands.push({ yStart: y, yEnd: y, total: y, count: 1 });
      continue;
    }
    const centre = last.total / last.count;
    if (Math.abs(y - centre) <= rowTol) {
      last.yStart = Math.min(last.yStart, y);
      last.yEnd = Math.max(last.yEnd, y);
      last.total += y;
      last.count += 1;
    } else {
      bands.push({ yStart: y, yEnd: y, total: y, count: 1 });
    }
  }

  const rows = bands.map<TabOrderDebugRow>((band, index) => ({
    rowIndex: index + 1,
    yStart: band.yStart,
    yEnd: band.yEnd,
    visualIds: [],
  }));
  const rowOf = new Map<string, number>();

  for (const entry of authored) {
    let nearestRow = rows[0]?.rowIndex ?? 1;
    let nearestDistance = Number.POSITIVE_INFINITY;
    rows.forEach((row) => {
      const centre = (row.yStart + row.yEnd) / 2;
      const distance = Math.abs(entry.v.y - centre);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestRow = row.rowIndex;
      }
    });
    rowOf.set(entry.v.id, nearestRow);
    rows[nearestRow - 1]?.visualIds.push(entry.v.id);
  }

  for (const row of rows) {
    row.visualIds.sort((a, b) => {
      const visualA = authored.find((entry) => entry.v.id === a)?.v;
      const visualB = authored.find((entry) => entry.v.id === b)?.v;
      return (visualA?.x ?? 0) - (visualB?.x ?? 0);
    });
  }

  return { rows, rowOf };
}

export function getTabOrderReadingOrderDebug(p: ParsedPage): TabOrderReadingOrderDebug {
  const { authored } = getTabOrderEligibleVisuals(p);
  const heights = authored
    .map((entry) => visualHeight(entry.v))
    .filter((height) => height > 0)
    .sort((a, b) => a - b);
  const medianHeight = median(heights) ?? 60;
  const pageCap = p.height > 0 ? Math.max(64, p.height * 0.12) : Number.POSITIVE_INFINITY;
  const rowTol = Math.max(64, Math.min(medianHeight * 0.75, pageCap));
  const { rows, rowOf } = clusterTabOrderRows(authored, rowTol);
  const expectedEntries = [...authored].sort((a, b) => {
    const rowA = rowOf.get(a.v.id) ?? 0;
    const rowB = rowOf.get(b.v.id) ?? 0;
    if (rowA !== rowB) return rowA - rowB;
    return a.v.x - b.v.x;
  });
  const actualEntries = [...authored].sort((a, b) => a.t - b.t || a.v.x - b.v.x);
  const expectedIndexById = new Map(expectedEntries.map((entry, index) => [entry.v.id, index]));
  const flaggedPairs: TabOrderFlaggedPair[] = [];

  for (let i = 0; i < actualEntries.length; i += 1) {
    for (let j = i + 1; j < actualEntries.length; j += 1) {
      const before = actualEntries[i];
      const after = actualEntries[j];
      const beforeRow = rowOf.get(before.v.id) ?? 0;
      const afterRow = rowOf.get(after.v.id) ?? 0;
      const beforeExpectedIndex = expectedIndexById.get(before.v.id) ?? 0;
      const afterExpectedIndex = expectedIndexById.get(after.v.id) ?? 0;
      if (beforeRow > afterRow && beforeExpectedIndex > afterExpectedIndex) {
        flaggedPairs.push({
          before: summariseTabOrderVisual(before, rowOf),
          after: summariseTabOrderVisual(after, rowOf),
        });
      }
    }
  }

  return {
    rowTol,
    medianHeight,
    heights,
    rows,
    authored: authored.map((entry) => summariseTabOrderVisual(entry, rowOf)),
    expectedSeq: expectedEntries.map((entry) => summariseTabOrderVisual(entry, rowOf)),
    actualSeq: actualEntries.map((entry) => summariseTabOrderVisual(entry, rowOf)),
    flaggedPairs,
  };
}

/** One sibling level of the nested tab order: the top-level visuals, or the children of one group. */
export interface TabOrderLevel {
  /** Group container id, or null for the page's top level. */
  parentId: string | null;
  /** Selection pane name of the group, or null for the page's top level. */
  parentName: string | null;
  visible: ParsedVisual[];
  authored: { v: ParsedVisual; t: number }[];
  unauthored: ParsedVisual[];
  hidden: ParsedVisual[];
}

/** Absolute page position, falling back to the raw offset for analyses saved before absolute positions were stored. */
function absX(v: ParsedVisual): number {
  const value = Number(v.absoluteX);
  return Number.isFinite(value) ? value : Number(v.x) || 0;
}

function absY(v: ParsedVisual): number {
  const value = Number(v.absoluteY);
  return Number.isFinite(value) ? value : Number(v.y) || 0;
}

/** Splits a page into sibling levels. Top-level visuals come first, then each group's children in document order. */
export function getTabOrderSiblingLevels(p: ParsedPage): TabOrderLevel[] {
  const groupNameById = new Map<string, string | null>();
  for (const v of p.visuals) {
    if (isVisualGroup(v)) groupNameById.set(v.id, v.groupDisplayName);
  }
  const order: (string | null)[] = [null];
  const buckets = new Map<string | null, ParsedVisual[]>([[null, []]]);
  for (const v of p.visuals) {
    const key = v.parentGroupId && groupNameById.has(v.parentGroupId) ? v.parentGroupId : null;
    if (!buckets.has(key)) {
      buckets.set(key, []);
      order.push(key);
    }
    buckets.get(key)!.push(v);
  }
  return order.map((key) => {
    const siblings = buckets.get(key) ?? [];
    const hidden = siblings.filter((v) => v.isHiddenFromTabOrder);
    const visible = siblings.filter((v) => !v.isHiddenFromTabOrder);
    return {
      parentId: key,
      parentName: key ? (groupNameById.get(key) ?? null) : null,
      visible,
      authored: visible.filter((v) => v.tabOrderIndex != null).map((v) => ({ v, t: v.tabOrderIndex as number })),
      unauthored: visible.filter((v) => v.tabOrderIndex == null),
      hidden,
    };
  });
}

/** Phrase naming the enclosing group, used in finding and note text. Empty string at the page's top level. */
function insideLevel(level: TabOrderLevel): string {
  if (!level.parentId) return "";
  const name = level.parentName?.trim();
  return name ? ` (inside group "${name}")` : " (inside a group)";
}

// Power BI's "Have tab order match visual order" button is documented as sorting ascending by Y and then X. That is a hypothesis, so it is isolated here and can be changed in one place.
export function predictButtonOrder(visuals: ParsedVisual[]): ParsedVisual[] {
  return [...visuals].sort((a, b) => absY(a) - absY(b) || absX(a) - absX(b));
}


/** Share of the smaller box that must be covered before two elements count as substantially overlapping. */
const OVERLAP_SHARE = 0.5;

function overlapShare(a: ParsedVisual, b: ParsedVisual): number {
  const width = Math.min(absX(a) + a.w, absX(b) + b.w) - Math.max(absX(a), absX(b));
  const height = Math.min(absY(a) + a.h, absY(b) + b.h) - Math.max(absY(a), absY(b));
  if (width <= 0 || height <= 0) return 0;
  const smaller = Math.min(a.w * a.h, b.w * b.h);
  if (smaller <= 0) return 0;
  return (width * height) / smaller;
}

export type TabOrderNoteKind = "visual-order" | "overlap" | "no-tab-order";

/** Non-scored review note about tab order. These never become findings and never affect the score. */
export interface TabOrderNote {
  kind: TabOrderNoteKind;
  pageId: string;
  pageName: string;
  heading: string;
  items: string[];
  message: string;
  /** Page name, or the group name when the note is about one group's own sequence. */
  levelName?: string;
  /** 1-based position where the authored order first differs from the expected order. */
  firstDifference?: number;
  /** Short plain-language caveats shown under the expected order list. */
  caveats?: string[];
}

/** Share of `inner`'s own area that lies inside `outer`. */
function containedShare(inner: ParsedVisual, outer: ParsedVisual): number {
  const width = Math.min(absX(inner) + inner.w, absX(outer) + outer.w) - Math.max(absX(inner), absX(outer));
  const height = Math.min(absY(inner) + inner.h, absY(outer) + outer.h) - Math.max(absY(inner), absY(outer));
  if (width <= 0 || height <= 0) return 0;
  const innerArea = inner.w * inner.h;
  if (innerArea <= 0) return 0;
  return (width * height) / innerArea;
}

/** Share of its own area a visual must have inside another before it counts as stacked on it. */
const OVERLAY_CONTAINMENT = 0.9;

/** Share of the shorter height two visuals must share vertically to sit on the same row. */
const ROW_VERTICAL_SHARE = 0.5;

/** Shapes, images and text boxes are scaffolding, so they never own a stacked visual. */
function canBeOverlayBase(v: ParsedVisual): boolean {
  if (isVisualGroup(v)) return false;
  return !typeIs(v, "shape", "image", "textbox");
}

export interface ExpectedTabOrderRow {
  rowIndex: number;
  top: number;
  ids: string[];
}

export interface ExpectedTabOrderOverlay {
  overlay: ParsedVisual;
  base: ParsedVisual;
}

export interface ExpectedTabOrder {
  expected: ParsedVisual[];
  rows: ExpectedTabOrderRow[];
  overlays: ExpectedTabOrderOverlay[];
}

/**
 * Expected reading order for one sibling level, worked out from absolute page
 * positions only. A visual stacked on another follows its base; everything else
 * is read row by row, left to right. Advisory: never a finding, never scored.
 */
export function computeExpectedTabOrder(visuals: ParsedVisual[]): ExpectedTabOrder {
  const candidates = visuals.filter((v) => !v.isHiddenFromTabOrder);

  const baseOf = new Map<string, ParsedVisual>();
  for (const v of candidates) {
    let best: ParsedVisual | null = null;
    for (const other of candidates) {
      if (other.id === v.id || !canBeOverlayBase(other)) continue;
      // Any base with an area counts, not only a larger one: a chart and a table stacked at almost the same size still belong together.
      if (other.w * other.h <= 0) continue;
      if (containedShare(v, other) < OVERLAY_CONTAINMENT) continue;
      if (!best || other.w * other.h < best.w * best.h) best = other;
    }
    if (best) baseOf.set(v.id, best);
  }

  // Two visuals stacked at about the same size each cover the other, so each picks the other as its base and neither is read at all. Break every such loop by making its top-left visual a base, until every chain of bases ends at a visual that sits on nothing.
  const inLoop = (start: ParsedVisual): boolean => {
    const visited = new Set<string>();
    let current: ParsedVisual | undefined = start;
    while (current && baseOf.has(current.id)) {
      if (visited.has(current.id)) return true;
      visited.add(current.id);
      current = baseOf.get(current.id);
    }
    return false;
  };
  for (;;) {
    const looped = candidates.filter(inLoop).sort((a, b) => absY(a) - absY(b) || absX(a) - absX(b));
    if (looped.length === 0) break;
    baseOf.delete(looped[0].id);
  }

  const overlays: ExpectedTabOrderOverlay[] = candidates
    .filter((v) => baseOf.has(v.id))
    .map((v) => ({ overlay: v, base: baseOf.get(v.id) as ParsedVisual }));
  const overlayIds = new Set(overlays.map((o) => o.overlay.id));

  // Rows: each row is anchored by the topmost unassigned visual; membership is
  // judged against the anchor only, so rows never chain down the page.
  const byTop = [...candidates.filter((v) => !overlayIds.has(v.id))]
    .sort((a, b) => absY(a) - absY(b) || absX(a) - absX(b));
  const assigned = new Set<string>();
  const rows: ExpectedTabOrderRow[] = [];
  for (const anchor of byTop) {
    if (assigned.has(anchor.id)) continue;
    assigned.add(anchor.id);
    const members = [anchor];
    for (const other of byTop) {
      if (assigned.has(other.id)) continue;
      const shared =
        Math.min(absY(anchor) + anchor.h, absY(other) + other.h) - Math.max(absY(anchor), absY(other));
      const shorter = Math.min(anchor.h, other.h);
      if (shorter <= 0 || shared / shorter < ROW_VERTICAL_SHARE) continue;
      assigned.add(other.id);
      members.push(other);
    }
    members.sort((a, b) => absX(a) - absX(b) || absY(a) - absY(b));
    rows.push({ rowIndex: rows.length + 1, top: absY(anchor), ids: members.map((m) => m.id) });
  }

  const overlaysByBase = new Map<string, ParsedVisual[]>();
  for (const { overlay, base } of overlays) {
    if (!overlaysByBase.has(base.id)) overlaysByBase.set(base.id, []);
    (overlaysByBase.get(base.id) as ParsedVisual[]).push(overlay);
  }
  for (const list of overlaysByBase.values()) {
    list.sort((a, b) => absY(a) - absY(b) || absX(a) - absX(b));
  }

  const byId = new Map(candidates.map((v) => [v.id, v]));
  const expected: ParsedVisual[] = [];
  const seen = new Set<string>();
  const push = (v: ParsedVisual): void => {
    if (seen.has(v.id)) return;
    seen.add(v.id);
    expected.push(v);
    for (const child of overlaysByBase.get(v.id) ?? []) push(child);
  };
  for (const row of rows) {
    for (const id of row.ids) {
      const v = byId.get(id);
      if (v) push(v);
    }
  }

  return { expected, rows, overlays };
}

const EXPECTED_ORDER_CAVEATS = [
  "This is based on position only. Some authors place a button first or last on purpose, which is fine.",
  "Power BI's Have tab order match visual order button sorts by top edge then left edge. It can put a visual that is a few pixels higher ahead of one on the same row, and it does not know that a visual stacked on another belongs to it. Pressing it may not give this order.",
];

/** Non-scored note about one bookmark. Bookmark notes never become findings and never affect the score. */
export interface BookmarkNote {
  kind: "bookmark";
  bookmarkId: string;
  bookmarkName: string;
  /** Bookmark folder name, or null when the bookmark is not in a folder. */
  folderName: string | null;
  pageId: string | null;
  /** Page display name, or null when the page is hidden, removed, or not stored in the bookmark. */
  pageName: string | null;
  /** True when the bookmark was saved for selected visuals only. */
  selectedVisualsOnly: boolean;
  /** Visuals this bookmark shows that are hidden by default or hidden by another bookmark on the same page. */
  shows: string[];
  /** Visuals this bookmark hides. */
  hides: string[];
  /** Plain-language lines about overlapping visuals while this bookmark is applied. */
  overlaps: string[];
  message: string;
}

/** Smaller box as a share of the larger one before two overlapping visuals count as sharing one position. */
const SAME_POSITION_AREA_SHARE = 0.5;

/** Collapses repeated names into one line with a count, for example "Shape (no title, no fields) (5)". Keeps first-seen order. */
function countedNames(names: string[]): string[] {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].map(([n, c]) => (c > 1 ? `${n} (${c})` : n));
}

/** True when the bookmark key names this visual. PBIR uses the visual folder id; a .pbix layout uses the visual's internal name. */
function bookmarkKeyMatches(key: string, v: ParsedVisual): boolean {
  return key === v.name || key === v.id;
}

/** Visibility helpers for one page, either as it opens (bookmark null) or with one bookmark applied. A visual the bookmark does not mention keeps its default visibility, and a visual inside a hidden group is hidden too. */
function bookmarkVisibility(page: ParsedPage, b: ParsedBookmark | null) {
  // A bookmark changes the visuals it stores. One saved for selected visuals only stores just those visuals (targetVisualNames does not list them all, so it is not used as the filter), and every visual it does not store keeps its current visibility.
  const applies = (_v: ParsedVisual) => !!b;
  const listedHidden = (v: ParsedVisual) =>
    !!b && (isVisualGroup(v) ? b.hiddenGroups : b.hiddenVisuals).some((k) => bookmarkKeyMatches(k, v));
  const listedShown = (v: ParsedVisual) =>
    !!b && (isVisualGroup(v) ? b.shownGroups : b.shownVisuals).some((k) => bookmarkKeyMatches(k, v));
  const ownHidden = (v: ParsedVisual): boolean => {
    if (!applies(v)) return Boolean(v.isHiddenByDefault);
    if (listedHidden(v)) return true;
    if (listedShown(v)) return false;
    return Boolean(v.isHiddenByDefault);
  };
  const byId = new Map(page.visuals.map((v) => [v.id, v] as const));
  const hiddenHere = (v: ParsedVisual): boolean => {
    const seen = new Set<string>();
    let current: ParsedVisual | undefined = v;
    while (current && !seen.has(current.id)) {
      if (ownHidden(current)) return true;
      seen.add(current.id);
      current = current.parentGroupId ? byId.get(current.parentGroupId) : undefined;
    }
    return false;
  };
  return { applies, listedHidden, listedShown, hiddenHere };
}

/** One way a page can look: as it opens, or with one of its bookmarks applied. */
export interface PageView {
  /** Bookmark name, or null for the page as it opens. */
  bookmarkName: string | null;
  /** Visuals visible in this view. */
  visible: ParsedVisual[];
}

/** The page as it opens, plus one view for each bookmark that opens this page. Used so density and overlaps only count visuals that are on screen at the same time. */
export function getPageViews(page: ParsedPage, bookmarks: ParsedBookmark[] = []): PageView[] {
  const asOpened = bookmarkVisibility(page, null);
  const views: PageView[] = [{ bookmarkName: null, visible: page.visuals.filter((v) => !asOpened.hiddenHere(v)) }];
  for (const b of bookmarks) {
    if (b.pageId !== page.id && b.pageId !== page.name) continue;
    const { hiddenHere } = bookmarkVisibility(page, b);
    views.push({ bookmarkName: b.name, visible: page.visuals.filter((v) => !hiddenHere(v)) });
  }
  return views;
}

/** Visuals hidden when the page opens that no bookmark on the page ever shows. They may be leftovers. */
export function getNeverShownVisuals(page: ParsedPage, bookmarks: ParsedBookmark[] = []): ParsedVisual[] {
  const shownSomewhere = new Set(getPageViews(page, bookmarks).flatMap((view) => view.visible.map((v) => v.id)));
  return page.visuals.filter((v) => !isVisualGroup(v) && !shownSomewhere.has(v.id));
}

/** Lists each bookmark with its page, the visuals it shows and hides, and any visuals that overlap while it is applied. Advisory: never a finding, never scored. */
export function getBookmarkNotes(report: ParsedReport): BookmarkNote[] {
  const bookmarks: ParsedBookmark[] = report.bookmarks ?? [];
  const notes: BookmarkNote[] = [];

  for (const b of bookmarks) {
    const page = b.pageId ? report.pages.find((p) => p.id === b.pageId || p.name === b.pageId) ?? null : null;
    const base = {
      kind: "bookmark" as const,
      bookmarkId: b.id,
      bookmarkName: b.name,
      folderName: b.folderName,
      pageId: b.pageId,
      pageName: page ? page.displayName : null,
      selectedVisualsOnly: b.targetVisuals.length > 0,
    };

    if (!page) {
      notes.push({
        ...base,
        shows: [],
        hides: [],
        overlaps: [],
        message: b.pageId
          ? "This bookmark opens a page that is hidden or no longer in the report, so its visuals were not checked."
          : "This bookmark does not store a page, so its visuals were not checked.",
      });
      continue;
    }

    const { applies, listedHidden, hiddenHere } = bookmarkVisibility(page, b);
    // A visual "switches" when it is hidden by default or hidden by another bookmark on the same page.
    const otherBookmarksHide = (v: ParsedVisual) =>
      bookmarks.some(
        (o) =>
          o.id !== b.id &&
          o.pageId === b.pageId &&
          (isVisualGroup(v) ? o.hiddenGroups : o.hiddenVisuals).some((k) => bookmarkKeyMatches(k, v)),
      );

    // Only the visuals the bookmark itself sets are listed, not every visual inside a group it hides.
    const hidden = page.visuals.filter((v) => applies(v) && listedHidden(v));
    const shown = page.visuals.filter(
      (v) => applies(v) && !hiddenHere(v) && (v.isHiddenByDefault || otherBookmarksHide(v)),
    );

    // Overlaps that involve a visual this bookmark shows or hides. Groups are left out because a group's box always contains its own visuals.
    const changed = new Set([...hidden, ...shown].map((v) => v.id));
    const overlaps: string[] = [];
    const real = page.visuals.filter((v) => !isVisualGroup(v) && !v.isDecorative);
    for (let i = 0; i < real.length; i += 1) {
      for (let j = i + 1; j < real.length; j += 1) {
        const a = real[i];
        const c = real[j];
        if (!changed.has(a.id) && !changed.has(c.id)) continue;
        if (overlapShare(a, c) < OVERLAP_SHARE) continue;
        const aHidden = hiddenHere(a);
        const cHidden = hiddenHere(c);
        if (aHidden && cHidden) continue;
        if (aHidden !== cHidden) {
          // A swap is only worth naming when both visuals switch between bookmarks, like a chart and a table that take turns in one position.
          if (!changed.has(a.id) || !changed.has(c.id)) continue;
          // "One position" means boxes of a similar size; a small button over a large chart is a different case and is not on screen at the same time anyway.
          const areaA = a.w * a.h;
          const areaC = c.w * c.h;
          if (Math.min(areaA, areaC) < SAME_POSITION_AREA_SHARE * Math.max(areaA, areaC)) continue;
          const visible = aHidden ? c : a;
          const swapped = aHidden ? a : c;
          overlaps.push(`${describeVisual(visible)} and ${describeVisual(swapped)} share one position: this bookmark shows ${describeVisual(visible)} and hides ${describeVisual(swapped)}.`);
        } else {
          overlaps.push(`${describeVisual(a)} and ${describeVisual(c)} overlap while this bookmark is applied.`);
        }
      }
    }

    let message: string;
    if (hidden.length === 0 && shown.length === 0) {
      message = `On page "${page.displayName}", this bookmark does not show or hide any visuals. It may store filters, slicer selections or the page only.`;
    } else {
      message = `On page "${page.displayName}", this bookmark changes which visuals are shown.`;
    }
    if (base.selectedVisualsOnly) message += " It was saved for selected visuals only, so it leaves every other visual as it is.";

    notes.push({
      ...base,
      shows: countedNames(shown.map((v) => describeVisual(v))),
      hides: countedNames(hidden.map((v) => describeVisual(v))),
      overlaps: [...new Set(overlaps)],
      message,
    });
  }

  return notes;
}

export function getTabOrderNotesForPage(p: ParsedPage): TabOrderNote[] {
  const levels = getTabOrderSiblingLevels(p);
  const notes: TabOrderNote[] = [];

  // a) Authored sequence differs from the order the layout suggests, per sibling level.
  for (const level of levels) {
    if (level.authored.length < 2) continue;
    const authoredSeq = [...level.authored].sort((a, b) => a.t - b.t).map((e) => e.v);
    const { expected } = computeExpectedTabOrder(authoredSeq);
    let firstDifference = 0;
    for (let i = 0; i < expected.length; i += 1) {
      if (authoredSeq[i]?.id !== expected[i].id) {
        firstDifference = i + 1;
        break;
      }
    }
    if (firstDifference === 0) continue;
    const levelName = level.parentId
      ? (level.parentName?.trim() || "an unnamed group")
      : p.displayName;
    notes.push({
      kind: "visual-order",
      pageId: p.id,
      pageName: p.displayName,
      heading: level.parentId
        ? `Tab order in group "${levelName}"`
        : `Tab order on page "${levelName}"`,
      levelName,
      firstDifference,
      items: expected.map((v) => describeVisual(v)),
      message:
        "The tab order does not follow the layout. Reading the layout row by row, left to right, the expected order is:",
      caveats: EXPECTED_ORDER_CAVEATS,
    });
  }


  // b) Substantially overlapping siblings, where position cannot settle the reading order.
  const overlapItems: string[] = [];
  for (const level of levels) {
    const candidates = level.visible.filter((v) => !v.isDecorative && !isVisualGroup(v));
    for (let i = 0; i < candidates.length; i += 1) {
      for (let j = i + 1; j < candidates.length; j += 1) {
        if (overlapShare(candidates[i], candidates[j]) < OVERLAP_SHARE) continue;
        overlapItems.push(
          `${describeVisual(candidates[i])} and ${describeVisual(candidates[j])}${insideLevel(level)}.`,
        );
      }
    }
  }
  if (overlapItems.length > 0) {
    notes.push({
      kind: "overlap",
      pageId: p.id,
      pageName: p.displayName,
      heading: "Overlapping elements",
      items: overlapItems.slice(0, 6),
      message: "These elements overlap, so their reading order cannot be worked out from position. Check their order in the Tab order tab.",
    });
  }

  // c) Visible elements with no authored tab order at all.
  const unauthoredItems: string[] = [];
  for (const level of levels) {
    for (const v of level.unauthored) {
      unauthoredItems.push(`${describeVisual(v)}${insideLevel(level)}.`);
    }
  }
  if (unauthoredItems.length > 0) {
    notes.push({
      kind: "no-tab-order",
      pageId: p.id,
      pageName: p.displayName,
      heading: "No tab order set",
      items: unauthoredItems.slice(0, 8),
      message: "Power BI then uses its default order, which follows the order visuals were added and often does not match the reading order. Use 'Have tab order match visual order' in the Tab order tab, then review the result.",
    });
  }

  return notes;
}

function tabOrderRulesForPage(p: ParsedPage): Issue[] {
  const issues: Issue[] = [];
  const levels = getTabOrderSiblingLevels(p);
  // Group containers are themselves tab stops among their siblings, so they take part in the duplicate check. Decorative elements inside groups are included too.
  const decorative = p.visuals.filter((v) => v.isDecorative && !isVisualGroup(v));

  // 1. Decorative-but-focusable suggestions. Skip when author already hid the element from the tab order.
  for (const v of decorative) {
    if (!v.isHiddenFromTabOrder && v.tabOrderIndex != null) {
      issues.push({
        id: `${v.id}-tab-decorative-focusable`,
        category: "tabOrder",
        severity: "warn",
        title: "Decorative element receives keyboard focus",
        detail: `${describeVisual(v)} appears decorative but has tab order ${v.tabOrderIndex}. Keyboard users will land on it with nothing to read.`,
        why: "WCAG 2.4.3  -  focus order must be meaningful. Decorative shapes shouldn't receive focus.",
        fix: "Open the Selection pane, choose the Tab order tab, and select the eye icon next to this element to hide it from the tab order.",
        pageId: p.id,
        visualId: v.id,
      });
    }
  }

  // 2. Duplicate tab order values, evaluated only among siblings because each group has its own sequence.
  for (const level of levels) {
    const byVal = new Map<number, { v: ParsedVisual; t: number }[]>();
    for (const e of level.authored) {
      if (!byVal.has(e.t)) byVal.set(e.t, []);
      byVal.get(e.t)!.push(e);
    }
    for (const [t, sharing] of byVal) {
      if (sharing.length < 2) continue;
      issues.push({
        id: level.parentId ? `${p.id}-tab-duplicate-${level.parentId}-${t}` : `${p.id}-tab-duplicate-${t}`,
        category: "tabOrder",
        severity: "fail",
        title: `Duplicate tab order value (${t})`,
        detail: `${sharing.length} elements share tab order ${t}${insideLevel(level)}: ${sharing.map((g) => describeVisual(g.v)).join("; ")}.`,
        why: "Duplicate focus indices make keyboard navigation unpredictable  -  screen-reader users may skip or revisit the same content.",
        fix: "View → Selection Pane → Tab Order. Give each focusable element a unique position in the sequence.",
        pageId: p.id,
      });
    }
  }

  return issues;
}

// ---- Target size rule (WCAG 2.5.8, interpreted via UI measurement) ----
// Evaluates interactive elements (buttons, slicers, page/bookmark navigators,
// icon-only shapes acting as controls) against:
//   - WCAG 2.5.8 minimum (24×24 CSS px)
//   - PBIX A11y recommended usability standard (40×40 px)
// Power BI canvases are authored at 1280×720 by default; when the canvas
// differs we apply proportional scaling (canvasHeight / 720) so thresholds
// match the rendered size at the authored canvas  -  mirroring the standalone
// UI Layout Calculator.
const BASE_CANVAS_HEIGHT = 720;
const WCAG_MIN_PX = 24;
const UX_REC_PX = 40;
const ICON_REC_PX = 60;

function isInteractiveVisual(v: ParsedVisual): boolean {
  const t = (v.type ?? "").toLowerCase().trim();
  if (!t) return false;
  if (typeIs(v, "button", "navigator", "slicer")) return true;
  // Shape/image visuals that are NOT decorative and have no text label are
  // treated as icon-only controls (a common Power BI pattern).
  if (typeIs(v, "shape", "image") && !v.isDecorative && !v.hasText) return true;
  return false;
}

function targetSizeRule(v: ParsedVisual, canvasH: number): Issue | null {
  if (!isInteractiveVisual(v)) return null;
  const w = Number(v.w) || 0;
  const h = Number(v.h) || 0;
  if (w <= 0 || h <= 0) return null;

  const t = (v.type ?? "").toLowerCase().trim();
  const isIconOnly = (t.includes("shape") || t.includes("image")) && !v.hasText;
  const isSlicer = t.includes("slicer");

  const scale = canvasH > 0 ? canvasH / BASE_CANVAS_HEIGHT : 1;
  const minThreshold = WCAG_MIN_PX * scale;
  // Icons get a larger recommended target (60×60 base); buttons/slicers/navigators keep 40×40.
  const recBase = isIconOnly ? ICON_REC_PX : UX_REC_PX;
  const uxThreshold = recBase * scale;
  const minDim = Math.min(w, h);
  if (minDim >= uxThreshold) return null;

  const failsWcag = minDim < minThreshold;
  const severity: Severity = failsWcag ? "fail" : "warn";
  const recLabel = `${recBase}×${recBase} px`;
  const wcagNote = failsWcag
    ? `Below WCAG 2.5.8 minimum (24×24 px, interpreted via UI measurement) and below the recommended ${recLabel}.`
    : `Meets WCAG 2.5.8 minimum (24×24 px, interpreted via UI measurement) but below the recommended ${recLabel}.`;
  const slicerNote = isSlicer
    ? " For slicers we measure the container; individual selectable items may be smaller and should also be checked."
    : "";
  const iconNote = isIconOnly
    ? " Icon-only controls without a visible label carry a higher misclick risk, so the PBIX A11y standard recommends 60×60 px."
    : "";

  const wDisp = Math.round(w);
  const hDisp = Math.round(h);
  const minRound = Math.round(minThreshold);
  const uxRound = Math.round(uxThreshold);

  return {
    id: `${v.id}-target-size`,
    category: "targetSize",
    severity,
    title: failsWcag
      ? `Interactive target below 24×24 px (${wDisp}×${hDisp})`
      : `Interactive target below recommended ${recLabel} (${wDisp}×${hDisp})`,
    detail: `${describeVisual(v)} measures ${wDisp}×${hDisp} px on a ${Math.round(canvasH)}px-tall canvas (scaled thresholds: ${minRound}px minimum, ${uxRound}px recommended).${slicerNote}${iconNote}`,
    why: `${wcagNote} Larger targets reduce misclicks for pointer, touch and assistive input users.`,
    fix: `Resize the element so both width and height are at least ${uxRound}px (${recLabel} at base 1280×720). In Power BI: select the visual → Format pane → General → Size, or drag the corner handles.`,
    visualId: v.id,
  };
}


// ---- Top-level analyze ----

export function analyze(report: ParsedReport, selection: CheckSelection = ALL_CHECKS): AnalysisResult {
  const requiredMinPt = minFontPt(report.canvasWidth, report.canvasHeight);
  const pages: PageReport[] = report.pages.map((p) => {
    // Selection pane names of the group containers on this page, used to name the enclosing group in child alt text details.
    const groupNameById = new Map<string, string | null>();
    for (const v of p.visuals) {
      if (isVisualGroup(v)) groupNameById.set(v.id, v.groupDisplayName);
    }

    const visualReports: VisualReport[] = p.visuals.map((v) => {
      const issues: Issue[] = [];
      // Group containers are evaluated for alt text only. Titles, axis titles, font scaling,
      // contrast and target size ignore group boxes, because those properties belong to
      // individual visuals. Clutter ignores the group box itself but counts every visual inside
      // it, using absolute page positions, so nothing is counted twice and no false overlap is
      // created. Tab order does NOT ignore groups: a group is a tab stop among its neighbours.
      const isGroup = isVisualGroup(v);
      if (selection.altText) {
        const alt = altTextRule(v, groupNameById);
        if (alt) issues.push(alt);
      }
      if (isGroup) return { visual: v, issues, contrastChecks: [] };
      if (selection.visualTitles) {
        const title = visualTitleRule(v);
        if (title) issues.push(title);
      }
      if (selection.axisTitles) {
        issues.push(...axisTitleRule(v));
      }
      // Use the page's own canvas size when available  -  Power BI canvas
      // dimensions are per-page and drive the scaled thresholds (matches the
      // UI Layout Calculator behaviour).
      const effectiveW = Number(p.width) > 0 ? Number(p.width) : report.canvasWidth;
      const effectiveH = Number(p.height) > 0 ? Number(p.height) : report.canvasHeight;
      if (selection.fontScaling) {
        const font = fontSizeRule(v, effectiveW, effectiveH);
        if (font) issues.push(font);
      }
      const checks = selection.contrast ? contrastChecksFor(v) : [];
      if (selection.contrast) {
        issues.push(...contrastIssues(v, checks));
        issues.push(...nonTextContrastIssues(v));
      }
      if (selection.targetSize) {
        const ts = targetSizeRule(v, effectiveH);
        if (ts) issues.push(ts);
      }
      // Colour-blindness check is disabled  -  see Simulator note in UI.
      // if (selection.colourblind) issues.push(...colourblindIssues(v));
      return { visual: v, issues, contrastChecks: checks };
    });

    const pageIssues: Issue[] = [];
    if (selection.pageTitles) {
      const pt = pageTitleRule(p);
      if (pt) pageIssues.push(pt);
    }
    if (selection.tabOrder) {
      pageIssues.push(...tabOrderRulesForPage(p));
    }

    // Clutter should reflect *data visualisations* only  -  exclude shapes,
    // text/page-title boxes, images, navigation buttons and slicers, which
    // contribute decoration or controls rather than information density.
    // We match by substring on the lowercased type so we also catch variants
    // like "advancedSlicerVisual", "imageVisual", "basicShape", custom
    // visuals whose id contains "slicer", etc.
    const NON_DATA_PATTERNS = ["shape", "textbox", "image", "button", "navigator", "slicer"];
    // "visualgroup" is excluded because a group's bounding box overlaps its own children, which would inflate overlap and density.
    const NON_DATA_EXACT = new Set(["text", "label", "header", "background", "visualgroup"]);
    const isDataVisual = (v: ParsedVisual) => {
      const t = (v.type ?? "").toLowerCase().trim();
      if (!t || t === "unknown") return false;
      if (NON_DATA_EXACT.has(t)) return false;
      return !NON_DATA_PATTERNS.some((p) => t.includes(p));
    };
    // Density is worked out for each view of the page: as it opens (without visuals hidden by default) and with each of its bookmarks applied. The page gets the busiest view, so visuals that take turns in one position are not counted together.
    const scoreRank = { Low: 0, Medium: 1, High: 2 } as const;
    let clutter: ReturnType<typeof clutterIndex> | null = null;
    let clutterView: string | null = null;
    const views = getPageViews(p, report.bookmarks ?? []);
    for (const view of views) {
      const candidate = clutterIndex(
        p.width,
        p.height,
        // Absolute page positions, so a visual inside a group is counted and placed exactly as if it were not grouped.
        view.visible.filter(isDataVisual).map((v) => ({ id: v.id, type: v.type, x: absX(v), y: absY(v), w: v.w, h: v.h }))
      );
      const busier =
        !clutter ||
        scoreRank[candidate.score] > scoreRank[clutter.score] ||
        (scoreRank[candidate.score] === scoreRank[clutter.score] &&
          (candidate.visualCount > clutter.visualCount ||
            (candidate.visualCount === clutter.visualCount &&
              (candidate.density > clutter.density ||
                (candidate.density === clutter.density && candidate.overlaps.length > clutter.overlaps.length)))));
      if (busier) {
        clutter = candidate;
        clutterView = view.bookmarkName;
      }
    }
    if (!clutter) clutter = clutterIndex(p.width, p.height, []);
    // Only named when the page has bookmarks, so pages without them read exactly as before.
    const viewNote = views.length > 1 ? (clutterView ? ` when bookmark "${clutterView}" is applied` : " when the page opens") : "";
    const groupedNote = clutter.groupedCardCount > 0
      ? ` (grouped ${clutter.groupedCardCount + 1} adjacent card visuals into ${clutter.groupedCardCount > 0 ? "KPI strips" : "a strip"})`
      : "";
    // Clutter is the hardest signal to judge automatically  -  designers often
    // have good reasons for dense layouts. We therefore *never* raise it as a
    // failure: it is always surfaced as a warning (or stays silent on Low) and
    // the density percentage is included so the user can decide.
    const densityPct = Math.round(clutter.density * 100);
    if (selection.clutter && clutter.score === "High") {
      pageIssues.push({
        id: `${p.id}-clutter`,
        category: "clutter",
        severity: "warn",
        title: `Page may be cluttered (density ${densityPct}%)`,
        detail: `${clutter.visualCount} data visuals, density ${densityPct}%, ${clutter.overlaps.length} overlaps${groupedNote}${viewNote}. This is guidance, not an error  -  you may have a deliberate reason for a dense layout.`,
        why: "Dense, overlapping pages can overwhelm working memory and make screen-reader navigation harder, but this is judgement-based.",
        fix: "Consider splitting the page, adding whitespace, or moving secondary visuals to a tooltip / drill-through page.",
        pageId: p.id,
      });
    } else if (selection.clutter && clutter.score === "Medium") {
      pageIssues.push({
        id: `${p.id}-clutter-medium`,
        category: "clutter",
        severity: "warn",
        title: `Moderate page density (${densityPct}%)`,
        detail: `${clutter.visualCount} data visuals, density ${densityPct}%${groupedNote}${viewNote}. Guidance only  -  review whether the layout still feels comfortable.`,
        why: "Approaching the comfortable density limit for a single page.",
        fix: "Consider whether any visuals could move to drill-through or tooltip pages.",
        pageId: p.id,
      });
    }

    return { page: p, issues: pageIssues, visuals: visualReports, clutter, clutterView };
  });

  // Summary
  const byCategory: AnalysisResult["summary"]["byCategory"] = {
    contrast: { fail: 0, warn: 0, pass: 0 },
    colourblind: { fail: 0, warn: 0, pass: 0 },
    altText: { fail: 0, warn: 0, pass: 0 },
    clutter: { fail: 0, warn: 0, pass: 0 },
    pageTitles: { fail: 0, warn: 0, pass: 0 },
    visualTitles: { fail: 0, warn: 0, pass: 0 },
    axisTitles: { fail: 0, warn: 0, pass: 0 },
    fontScaling: { fail: 0, warn: 0, pass: 0 },
    tabOrder: { fail: 0, warn: 0, pass: 0 },
    targetSize: { fail: 0, warn: 0, pass: 0 },
    other: { fail: 0, warn: 0, pass: 0 },
  };

  let totalIssues = 0;
  let totalFails = 0;
  let totalWarns = 0;
  let visualCount = 0;
  for (const p of pages) {
    for (const i of p.issues) {
      if (i.severity === "fail") byCategory[i.category].fail++;
      else if (i.severity === "warn") byCategory[i.category].warn++;
      totalIssues++;
      if (i.severity === "fail") totalFails++;
      if (i.severity === "warn") totalWarns++;
    }
    for (const v of p.visuals) {
      // Group containers count as visuals: keyboard and screen reader users land on a group as its own stop, so it is part of what the report asks them to move through.
      visualCount++;
      for (const i of v.issues) {
        if (i.severity === "fail") byCategory[i.category].fail++;
        else if (i.severity === "warn") byCategory[i.category].warn++;
        totalIssues++;
        if (i.severity === "fail") totalFails++;
        if (i.severity === "warn") totalWarns++;
      }
    }
  }

  // Score: 100 minus weighted issues per visual.
  const denom = Math.max(1, visualCount);
  const penalty = (totalFails * 5 + totalWarns * 2) / denom;
  const overallScore = Math.max(0, Math.min(100, Math.round(100 - penalty * 6)));

  return {
    fileName: report.fileName,
    fileSize: report.fileSize,
    canvasWidth: report.canvasWidth,
    canvasHeight: report.canvasHeight,
    requiredMinPt,
    runCvdSimulator: !!selection.colourblind,
    runCustomVisualsCheck: !!selection.customVisuals,
    pages,
    bookmarks: report.bookmarks ?? [],
    summary: {
      pageCount: pages.length,
      visualCount,
      issueCount: totalIssues,
      byCategory,
      overallScore,
    },
  };
}
