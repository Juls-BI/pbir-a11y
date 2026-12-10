// Tests for the non-scored bookmark notes: reading bookmarks from a PBIR project on disk, and getBookmarkNotes describing each bookmark's page, what it shows and hides, and visuals that share one position.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeVisual, makePage, makeReport } from "./testHelpers";
import { analyze, ALL_CHECKS, getBookmarkNotes } from "../src/lib/rulesEngine";
import type { ParsedBookmark } from "../src/lib/pbixParser";
import { loadPbirFromFolder } from "../src/io/loadFromFolder";
import { buildReviewNotes } from "../src/lib/reviewNotes";

function bookmark(o: Partial<ParsedBookmark> & { id: string; name: string }): ParsedBookmark {
  return {
    folderName: null,
    pageId: "Page",
    hiddenVisuals: [],
    shownVisuals: [],
    hiddenGroups: [],
    shownGroups: [],
    targetVisuals: [],
    ...o,
  };
}

// A chart and a table share one position. The table is hidden by default. "Front" shows the chart, "Flip" shows the table.
function togglePage() {
  const title = makeVisual({ id: "title", type: "textbox", x: 20, y: 10, width: 400, height: 40, titleText: "Page title" });
  const chart = makeVisual({ id: "chart", type: "clusteredColumnChart", x: 20, y: 100, width: 600, height: 400, titleText: "Sales by month" });
  const table = makeVisual({ id: "table", type: "pivotTable", x: 20, y: 100, width: 600, height: 400, titleText: "Sales table" });
  table.isHiddenByDefault = true;
  return makePage("Page", [title, chart, table]);
}

test("a bookmark that swaps two stacked visuals names its page, what it shows and hides, and that they share one position", () => {
  const report = makeReport([togglePage()]);
  report.bookmarks = [
    bookmark({ id: "b1", name: "Front", hiddenVisuals: ["table"], shownVisuals: ["chart", "title"] }),
    bookmark({ id: "b2", name: "Flip", hiddenVisuals: ["chart"], shownVisuals: ["table", "title"] }),
  ];
  const [front, flip] = getBookmarkNotes(report);

  assert.equal(front.pageName, "Page");
  assert.deepEqual(front.shows, ['Clustered column chart "Sales by month"']);
  assert.deepEqual(front.hides, ['Matrix "Sales table"']);
  assert.equal(front.overlaps.length, 1);
  assert.match(front.overlaps[0], /share one position: this bookmark shows Clustered column chart "Sales by month" and hides Matrix "Sales table"/);

  assert.deepEqual(flip.shows, ['Matrix "Sales table"']);
  assert.deepEqual(flip.hides, ['Clustered column chart "Sales by month"']);
  assert.match(flip.overlaps[0], /this bookmark shows Matrix "Sales table" and hides Clustered column chart "Sales by month"/);
});

test("a bookmark that leaves two stacked visuals both visible says they overlap", () => {
  const report = makeReport([togglePage()]);
  report.bookmarks = [bookmark({ id: "b1", name: "Both", shownVisuals: ["chart", "table"] })];
  const [note] = getBookmarkNotes(report);
  assert.deepEqual(note.overlaps, ['Clustered column chart "Sales by month" and Matrix "Sales table" overlap while this bookmark is applied.']);
});

test("a bookmark for a page that is not in the audit says so and lists no visuals", () => {
  const report = makeReport([togglePage()]);
  report.bookmarks = [bookmark({ id: "b1", name: "Old", pageId: "GonePage" })];
  const [note] = getBookmarkNotes(report);
  assert.equal(note.pageName, null);
  assert.deepEqual(note.shows, []);
  assert.deepEqual(note.hides, []);
  assert.match(note.message, /hidden or no longer in the report/);
});

test("a bookmark that changes no visuals says it may store filters or the page only", () => {
  const report = makeReport([togglePage()]);
  report.bookmarks = [bookmark({ id: "b1", name: "Filters" })];
  const [note] = getBookmarkNotes(report);
  assert.match(note.message, /does not show or hide any visuals/);
});

test("a bookmark saved for selected visuals only changes the visuals it stores and leaves the rest as they are", () => {
  // Mirrors the real "Capacity" bookmark: targetVisualNames names only the button, but the bookmark stores and changes the chart and the table too.
  const report = makeReport([togglePage()]);
  report.bookmarks = [bookmark({ id: "b1", name: "Selected", targetVisuals: ["title"], hiddenVisuals: ["chart"], shownVisuals: ["table"] })];
  const [note] = getBookmarkNotes(report);
  assert.equal(note.selectedVisualsOnly, true);
  assert.deepEqual(note.hides, ['Clustered column chart "Sales by month"']);
  assert.deepEqual(note.shows, ['Matrix "Sales table"']);
  assert.match(note.message, /selected visuals only/);
});

test("bookmark notes never change the score or the finding count", () => {
  const without = makeReport([togglePage()]);
  const withBookmarks = makeReport([togglePage()]);
  withBookmarks.bookmarks = [bookmark({ id: "b1", name: "Front", hiddenVisuals: ["table"] })];
  const a = analyze(without, ALL_CHECKS);
  const b = analyze(withBookmarks, ALL_CHECKS);
  assert.equal(a.summary.overallScore, b.summary.overallScore);
  assert.equal(a.summary.issueCount, b.summary.issueCount);
  assert.equal(buildReviewNotes(b, b.pages).bookmarks.length, 1);
});

test("bookmarks are read from a PBIR project on disk, in bookmarks.json order, with folders", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pbir-bm-"));
  const def = path.join(root, "BM.Report", "definition");
  const visualDir = (id: string) => path.join(def, "pages", "p1", "visuals", id);
  const write = (file: string, data: unknown) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  };
  write(path.join(def, "version.json"), { version: "2.0.0" });
  write(path.join(def, "report.json"), {});
  write(path.join(def, "pages", "pages.json"), { pageOrder: ["p1"] });
  write(path.join(def, "pages", "p1", "page.json"), { name: "p1", displayName: "Sales", width: 1280, height: 720 });
  write(path.join(visualDir("chart"), "visual.json"), { name: "chart", position: { x: 20, y: 100, z: 0, width: 600, height: 400 }, visual: { visualType: "clusteredColumnChart" } });
  write(path.join(visualDir("table"), "visual.json"), { name: "table", isHidden: true, position: { x: 20, y: 100, z: 1, width: 600, height: 400 }, visual: { visualType: "pivotTable" } });
  const bm = (name: string, displayName: string, hidden: string) => ({
    name,
    displayName,
    explorationState: { activeSection: "p1", sections: { p1: { visualContainers: { [hidden]: { singleVisual: { display: { mode: "hidden" } } } } } } },
  });
  write(path.join(def, "bookmarks", "bkFront.bookmark.json"), bm("bkFront", "Front", "table"));
  write(path.join(def, "bookmarks", "bkFlip.bookmark.json"), bm("bkFlip", "Flip", "chart"));
  write(path.join(def, "bookmarks", "bookmarks.json"), { items: [{ name: "folder1", displayName: "Toggles", children: ["bkFlip", "bkFront"] }] });

  try {
    const { report } = await loadPbirFromFolder(path.join(root, "BM.Report"));
    assert.deepEqual(report.bookmarks?.map((b) => [b.name, b.folderName, b.pageId]), [
      ["Flip", "Toggles", "p1"],
      ["Front", "Toggles", "p1"],
    ]);
    const table = report.pages[0].visuals.find((v) => v.id === "table");
    assert.equal(table?.isHiddenByDefault, true);
    const notes = getBookmarkNotes(report);
    assert.equal(notes.find((n) => n.bookmarkName === "Front")?.pageName, "Sales");
    assert.equal(notes.find((n) => n.bookmarkName === "Front")?.overlaps.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Six large charts in pairs that take turns in one position: only three are on screen at a time.
function busyTogglePage() {
  const visuals = [];
  for (let i = 0; i < 3; i += 1) {
    const x = 20 + i * 410;
    visuals.push(makeVisual({ id: `chart${i}`, type: "clusteredColumnChart", x, y: 20, width: 400, height: 680, titleText: `Chart ${i}` }));
    const table = makeVisual({ id: `table${i}`, type: "pivotTable", x, y: 20, width: 400, height: 680, titleText: `Table ${i}` });
    table.isHiddenByDefault = true;
    visuals.push(table);
  }
  return makePage("Page", visuals);
}

test("page density only counts visuals that are on screen at the same time", () => {
  const report = makeReport([busyTogglePage()]);
  report.bookmarks = [
    bookmark({ id: "b1", name: "Charts", hiddenVisuals: ["table0", "table1", "table2"], shownVisuals: ["chart0", "chart1", "chart2"] }),
    bookmark({ id: "b2", name: "Tables", hiddenVisuals: ["chart0", "chart1", "chart2"], shownVisuals: ["table0", "table1", "table2"] }),
  ];
  const page = analyze(report, ALL_CHECKS).pages[0];
  assert.equal(page.clutter.rawVisualCount, 3);
  assert.equal(page.clutter.overlaps.length, 0);
});

test("the busiest view decides page density, and the finding names its bookmark", () => {
  const report = makeReport([busyTogglePage()]);
  // "Everything" shows all six at once, so its view is the busiest.
  report.bookmarks = [bookmark({ id: "b1", name: "Everything", shownVisuals: ["table0", "table1", "table2"] })];
  const page = analyze(report, ALL_CHECKS).pages[0];
  assert.equal(page.clutter.rawVisualCount, 6);
  assert.equal(page.clutterView, "Everything");
  const issue = page.issues.find((i) => i.category === "clutter");
  assert.ok(issue, "expected a clutter finding");
  assert.match(issue.detail, /when bookmark "Everything" is applied/);
});

test("a visual hidden when the page opens that no bookmark shows is listed as never shown", () => {
  const report = makeReport([togglePage()]);
  const result = analyze(report, ALL_CHECKS);
  const notes = buildReviewNotes(result, result.pages);
  assert.deepEqual(notes.neverShown, [{ pageName: "Page", visuals: ['Matrix "Sales table"'] }]);
});
