// Unit tests for the page position pass in finalisePageVisuals (pbixParser.ts): it turns a group-relative x/y into a page position (absoluteX/absoluteY) by walking the parentGroupId chain. The visual's own x/y stays as stored.

import { test } from "node:test";
import assert from "node:assert/strict";
import { finalisePageVisuals } from "../src/lib/pbixParser";
import { makeVisual } from "./testHelpers";

test("a visual with no parentGroupId is left at its own x/y (already page-absolute)", () => {
  const v = makeVisual({ id: "v1", type: "barChart", x: 123, y: 45 });
  const [resolved] = finalisePageVisuals([v]);
  assert.equal(resolved.absoluteX, 123);
  assert.equal(resolved.absoluteY, 45);
});

test("a visual inside one group is offset by that group's own position", () => {
  const group = makeVisual({ id: "groupA", type: "visualGroup", x: 20, y: 20 });
  const child = makeVisual({ id: "child", type: "cardVisual", x: 30, y: 30, parentGroupId: "groupA" });
  const [resolvedGroup, resolvedChild] = finalisePageVisuals([group, child]);
  assert.equal(resolvedGroup.absoluteX, 20);
  assert.equal(resolvedGroup.absoluteY, 20);
  assert.equal(resolvedChild.absoluteX, 50);
  assert.equal(resolvedChild.absoluteY, 50);
});

test("a visual nested two groups deep sums every ancestor group's own position", () => {
  const outer = makeVisual({ id: "outer", type: "visualGroup", x: 100, y: 200 });
  const inner = makeVisual({ id: "inner", type: "visualGroup", x: 10, y: 10, parentGroupId: "outer" });
  const leaf = makeVisual({ id: "leaf", type: "cardVisual", x: 5, y: 5, parentGroupId: "inner" });
  const resolved = finalisePageVisuals([outer, inner, leaf]);
  const byId = new Map(resolved.map((v) => [v.id, v]));
  // inner: 100+10, 200+10
  assert.equal(byId.get("inner")!.absoluteX, 110);
  assert.equal(byId.get("inner")!.absoluteY, 210);
  // leaf: (100+10)+5, (200+10)+5
  assert.equal(byId.get("leaf")!.absoluteX, 115);
  assert.equal(byId.get("leaf")!.absoluteY, 215);
});

test("a parentGroupName referencing a group that doesn't exist on the page degrades to treating the visual as top-level", () => {
  const orphan = makeVisual({ id: "orphan", type: "shape", x: 40, y: 60, parentGroupId: "noSuchGroup" });
  const [resolved] = finalisePageVisuals([orphan]);
  assert.equal(resolved.absoluteX, 40);
  assert.equal(resolved.absoluteY, 60);
});

test("does not infinitely recurse on a cyclic parent chain (defensive - should never occur in real data)", () => {
  const a = makeVisual({ id: "a", type: "visualGroup", x: 10, y: 10, parentGroupId: "b" });
  const b = makeVisual({ id: "b", type: "visualGroup", x: 20, y: 20, parentGroupId: "a" });
  const resolved = finalisePageVisuals([a, b]);
  // No assertion on the exact numbers (a cycle has no "correct" answer) -
  // the point is that this returns rather than stack-overflowing.
  assert.equal(resolved.length, 2);
});
