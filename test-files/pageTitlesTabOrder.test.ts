import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeFixture, pageIssuesByCategory, pageIssuesByVisualId } from "./testHelpers";
import { getTabOrderNotesForPage, type Issue } from "../src/lib/rulesEngine";

async function pageIssuesById(category: Issue["category"]) {
  return pageIssuesByCategory(await analyzeFixture(), category);
}

async function issuesByVisualId(category: Issue["category"]) {
  return pageIssuesByVisualId(await analyzeFixture(), category);
}

test("a page with no textbox/card near the top is flagged for pageTitles", async () => {
  const issues = await pageIssuesById("pageTitles");
  const found = issues.get("Page1") ?? [];
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "Page1-page-title-missing");
});

test("a page with a textbox near the top is not flagged for pageTitles", async () => {
  const issues = await pageIssuesById("pageTitles");
  assert.deepEqual(issues.get("Page3"), []);
});

test("two visuals sharing the same authored tab order are flagged for tabOrder", async () => {
  const issues = await pageIssuesById("tabOrder");
  const found = (issues.get("Page4") ?? []).filter((i) => i.id.includes("duplicate"));
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "Page4-tab-duplicate-5");
  assert.equal(found[0].severity, "fail");
});

test("a decorative shape with a non-hidden tab order is flagged for tabOrder", async () => {
  const issues = await issuesByVisualId("tabOrder");
  const found = issues.get("decorativeShape") ?? [];
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "decorativeShape-tab-decorative-focusable");
  assert.equal(found[0].severity, "warn");
});

test("a decorative shape nested inside a group is still flagged for a non-hidden tab order", async () => {
  const issues = await issuesByVisualId("tabOrder");
  const found = issues.get("decorativeShapeInGroup") ?? [];
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "decorativeShapeInGroup-tab-decorative-focusable");
  assert.equal(found[0].severity, "warn");
});

test("a page with unique tab orders and no focusable decorative shapes has no duplicate or decorative-focusable findings", async () => {
  // Page1's authored tab order values (visGoodAlt=1, visMissingAlt=2, visInGroupMissingAlt=3) are all unique and there's no focusable decorative shape here, so neither of those two checks should fire.
  const issues = await pageIssuesById("tabOrder");
  const found = issues.get("Page1") ?? [];
  assert.deepEqual(found.filter((i) => i.id.includes("duplicate") || i.id.includes("decorative-focusable")), []);
});

test("Page1's group children are authored in the same order as their layout, so there is no tab order note", async () => {
  // Ranked lowest first (as on the website), visGoodAlt=1 comes before visInGroupMissingAlt=3, and visGoodAlt also sits above it on the page.
  const result = await analyzeFixture();
  const page = result.pages.find((p) => p.page.id === "Page1")!;
  assert.deepEqual(getTabOrderNotesForPage(page.page).filter((n) => n.kind === "visual-order"), []);
});

// Page8 is a real PBIR fixture (not in-memory) proving the full chain end to end: pbirParser reads each visual.json's parentGroupName, extractPage resolves it to parentGroupId, and finalisePageVisuals works out page positions and nested tab order labels before the tab order notes run. Raw tabOrder values: groupB=4000, topSibling=3000, childA=1000, childB=2000. Steps of 1000 are ranked highest first, as Power BI stores them.
test("Page8: a group's internal tab order vs. layout difference gets a note without disturbing the top-level sequence it sits in", async () => {
  const result = await analyzeFixture();
  const page = result.pages.find((p) => p.page.id === "Page8")!;
  const notes = getTabOrderNotesForPage(page.page).filter((n) => n.kind === "visual-order");

  // The top level (groupB, topSibling) is authored in the same order as its layout, so only the group-internal level gets a note.
  assert.equal(notes.length, 1);
  assert.equal(notes[0].levelName, "Grouped KPIs");
  assert.match(notes[0].heading, /in group "Grouped KPIs"/);
  assert.equal(notes[0].firstDifference, 1);
});
