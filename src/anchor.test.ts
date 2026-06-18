import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAnchor } from "./anchor.ts";

test("single new-side line", () => {
  const a = resolveAnchor([{ newLine: 5, content: "x" }]);
  assert.deepEqual(a, { side: "new", line: 5, endLine: 5, content: "x" });
});

test("single deletion is anchored on the old side", () => {
  const a = resolveAnchor([{ oldLine: 9, content: "gone" }]);
  assert.deepEqual(a, { side: "old", line: 9, endLine: 9, content: "gone" });
});

test("context line (both sides) prefers the new side", () => {
  const a = resolveAnchor([{ oldLine: 3, newLine: 4, content: "ctx" }]);
  assert.equal(a.side, "new");
  assert.equal(a.line, 4);
  assert.equal(a.endLine, 4);
});

test("range spanning context + additions uses new-side min/max and joins content", () => {
  const a = resolveAnchor([
    { oldLine: 10, newLine: 10, content: "a" },
    { newLine: 11, content: "b" },
    { newLine: 12, content: "c" },
  ]);
  assert.equal(a.side, "new");
  assert.equal(a.line, 10);
  assert.equal(a.endLine, 12);
  assert.equal(a.content, "a\nb\nc");
});

test("pure deletion range uses old-side numbers", () => {
  const a = resolveAnchor([
    { oldLine: 4, content: "x" },
    { oldLine: 5, content: "y" },
  ]);
  assert.equal(a.side, "old");
  assert.equal(a.line, 4);
  assert.equal(a.endLine, 5);
  assert.equal(a.content, "x\ny");
});

test("empty selection is a harmless file-level anchor", () => {
  assert.deepEqual(resolveAnchor([]), { side: "new", line: 0, endLine: 0, content: "" });
});
