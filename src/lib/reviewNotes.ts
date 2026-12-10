// Review notes: advisory, non-scored information shown next to the findings. They match the advisory panels on the PBIX A11y website (tab order notes, groups, default group names) plus bookmark notes. Nothing here changes the score or the finding count.

import { describeVisual, getBookmarkNotes, getNeverShownVisuals, getTabOrderNotesForPage, isVisualGroup, type AnalysisResult, type BookmarkNote, type PageReport, type TabOrderNote } from "./rulesEngine";
import { findDefaultGroupNames, type DefaultGroupName } from "./group-names";

export interface ReviewNotes {
  /** Tab order notes per page: authored order vs layout, overlapping visuals, visuals with no tab order. */
  tabOrder: TabOrderNote[];
  /** Number of groups in the report. When above zero, decorative elements inside groups need a manual check in the Tab order pane. */
  groupCount: number;
  /** Groups still using a default Power BI name such as "Group 1". */
  defaultGroupNames: DefaultGroupName[];
  /** One note per bookmark: its page, what it shows and hides, and any overlapping visuals. */
  bookmarks: BookmarkNote[];
  /** Per page, visuals hidden when the page opens that no bookmark ever shows. Names are collapsed with a count, for example "Shape (no title, no fields) (2)". */
  neverShown: { pageName: string; visuals: string[] }[];
}

export const NEVER_SHOWN_TEXT = "These visuals are hidden when the page opens and no bookmark shows them, so report users never see them. They are not counted in page density. If they are leftovers, you can delete them.";

function countNames(names: string[]): string[] {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].map(([n, c]) => (c > 1 ? `${n} (${c})` : n));
}

export const GROUPS_ADVISORY_TEXT = "This report contains groups. Purely decorative elements inside a group, such as background shapes or divider lines, should be hidden in the Tab order pane so keyboard and screen reader users skip them. This cannot be checked automatically.";

export const DEFAULT_GROUP_NAME_TEXT = "still has its default Power BI name. This name is only visible to you in the Selection pane and is never read out by a screen reader, so it does not affect accessibility. Renaming it can make your own report easier to navigate while you build it.";

/** Builds the review notes for the pages being reported. Tab order notes follow the same check selection as the website: they only appear when the tab order check runs. */
export function buildReviewNotes(result: AnalysisResult, pages: PageReport[], opts: { tabOrder?: boolean } = {}): ReviewNotes {
  const scoped: AnalysisResult = { ...result, pages };
  const pageIds = new Set(pages.map((p) => p.page.id));
  const allBookmarks = getBookmarkNotes({
    fileName: result.fileName,
    fileSize: result.fileSize,
    canvasWidth: result.canvasWidth,
    canvasHeight: result.canvasHeight,
    pages: result.pages.map((p) => p.page),
    bookmarks: result.bookmarks ?? [],
  } as Parameters<typeof getBookmarkNotes>[0]);
  // When the output is limited to one page, keep only that page's bookmarks. Bookmarks for missing pages are kept in a full run so the author can tidy them up.
  const filtered = pages.length === result.pages.length ? allBookmarks : allBookmarks.filter((b) => b.pageId != null && pageIds.has(b.pageId));
  return {
    tabOrder: opts.tabOrder === false ? [] : pages.flatMap((p) => getTabOrderNotesForPage(p.page)),
    groupCount: pages.reduce((total, p) => total + p.visuals.filter((v) => isVisualGroup(v.visual)).length, 0),
    defaultGroupNames: findDefaultGroupNames(scoped),
    bookmarks: filtered,
    neverShown: pages
      .map((p) => ({ pageName: p.page.displayName, visuals: countNames(getNeverShownVisuals(p.page, result.bookmarks ?? []).map((v) => describeVisual(v))) }))
      .filter((n) => n.visuals.length > 0),
  };
}

export function hasReviewNotes(notes: ReviewNotes): boolean {
  return notes.tabOrder.length > 0 || notes.groupCount > 0 || notes.defaultGroupNames.length > 0 || notes.bookmarks.length > 0 || notes.neverShown.length > 0;
}

/** Plain-text lines for one bookmark note, used by the terminal output. */
export function bookmarkNoteLines(b: BookmarkNote): string[] {
  const where = b.folderName ? `${b.folderName} / ${b.bookmarkName}` : b.bookmarkName;
  const page = b.pageName ?? "page not in this audit";
  const lines = [`Bookmark "${where}" (${page})`, `  ${b.message}`];
  if (b.shows.length) lines.push(`  Shows: ${b.shows.join(", ")}`);
  if (b.hides.length) lines.push(`  Hides: ${b.hides.join(", ")}`);
  for (const o of b.overlaps) lines.push(`  Overlap: ${o}`);
  return lines;
}
