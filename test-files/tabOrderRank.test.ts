// Unit tests for the tab order labels built by finalisePageVisuals (pbixParser.ts). These follow the PBIX A11y website rules: authored tab order values are ranked from 1 inside each sibling level (visuals that share a parent group), and the label walks up the group chain, for example "2.1" for the first visual inside the second top-level item.

import { test } from "node:test";
import assert from "node:assert/strict";
import { finalisePageVisuals } from "../src/lib/pbixParser";
import { makeVisual } from "./testHelpers";

function labels(visuals: ReturnType<typeof makeVisual>[]): Map<string, string | null> {
  return new Map(finalisePageVisuals(visuals).map((v) => [v.id, v.tabOrderLabel]));
}

test("small authored values are ranked lowest first", () => {
  const byId = labels([
    makeVisual({ id: "c", type: "cardVisual", tabOrderIndex: 15 }),
    makeVisual({ id: "a", type: "textbox", tabOrderIndex: 0 }),
    makeVisual({ id: "b", type: "lineChart", tabOrderIndex: 5 }),
  ]);
  assert.equal(byId.get("a"), "1");
  assert.equal(byId.get("b"), "2");
  assert.equal(byId.get("c"), "3");
});

test("Power BI layout values in steps of 1000 are ranked highest first", () => {
  const byId = labels([
    makeVisual({ id: "childC", type: "cardVisual", tabOrderIndex: 0 }),
    makeVisual({ id: "childA", type: "cardVisual", tabOrderIndex: 2000 }),
    makeVisual({ id: "childB", type: "cardVisual", tabOrderIndex: 1000 }),
  ]);
  assert.equal(byId.get("childA"), "1");
  assert.equal(byId.get("childB"), "2");
  assert.equal(byId.get("childC"), "3");
});

test("visuals inside a group get a nested label under the group's own position", () => {
  const byId = labels([
    makeVisual({ id: "title", type: "textbox", tabOrderIndex: 1 }),
    makeVisual({ id: "group", type: "visualGroup", tabOrderIndex: 2 }),
    makeVisual({ id: "inner2", type: "cardVisual", tabOrderIndex: 2, parentGroupId: "group" }),
    makeVisual({ id: "inner1", type: "cardVisual", tabOrderIndex: 1, parentGroupId: "group" }),
  ]);
  assert.equal(byId.get("title"), "1");
  assert.equal(byId.get("group"), "2");
  assert.equal(byId.get("inner1"), "2.1");
  assert.equal(byId.get("inner2"), "2.2");
});

test("visuals hidden from tab order or with no authored value get no label", () => {
  const byId = labels([
    makeVisual({ id: "hidden", type: "shape", tabOrderIndex: 99, isHiddenFromTabOrder: true }),
    makeVisual({ id: "unauthored", type: "shape" }),
    makeVisual({ id: "authored", type: "shape", tabOrderIndex: 1 }),
  ]);
  assert.equal(byId.get("hidden"), null);
  assert.equal(byId.get("unauthored"), null);
  assert.equal(byId.get("authored"), "1");
});
