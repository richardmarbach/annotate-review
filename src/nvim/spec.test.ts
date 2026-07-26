import assert from "node:assert/strict";
import { test } from "node:test";
import { parseUnifiedDiff } from "../diff.ts";
import { formatFeedback } from "../feedback.ts";
import type { ReviewResult, ReviewSource } from "../types.ts";
import { buildReviewSpec, parseReviewResult } from "./spec.ts";

const DIFF = `diff --git a/foo.ts b/foo.ts
--- a/foo.ts
+++ b/foo.ts
@@ -1,3 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 const d = 5;
`;

function source(): ReviewSource {
  return { kind: "local", title: "Uncommitted changes", diffText: DIFF };
}

test("buildReviewSpec carries the header and parsed files", async () => {
  const parsed = parseUnifiedDiff(DIFF);
  const spec = await buildReviewSpec(source(), parsed);
  assert.equal(spec.source.title, "Uncommitted changes");
  assert.equal(spec.source.kind, "local");
  assert.equal(spec.mode, "unified");
  assert.equal(spec.files.length, 1);
  assert.equal(spec.files[0].path, "foo.ts");
  const lines = spec.files[0].hunks[0].lines;
  assert.ok(lines.some((l) => l.kind === "add" && l.newLine === 2));
  assert.ok(lines.some((l) => l.kind === "del" && l.oldLine === 2));
});

test("buildReviewSpec edit mode round-trips mode, cwd, and old content", async () => {
  const parsed = parseUnifiedDiff(DIFF);
  const spec = await buildReviewSpec(source(), parsed, {
    mode: "edit",
    cwd: "/repo/root",
    oldContent: async (path) => `OLD:${path}`,
  });
  assert.equal(spec.mode, "edit");
  assert.equal(spec.cwd, "/repo/root");
  assert.equal(spec.files[0].oldContent, "OLD:foo.ts");
});

test("buildReviewSpec skips old content for added and binary files", async () => {
  const parsed = parseUnifiedDiff(DIFF);
  parsed.files[0].status = "added";
  let called = false;
  const spec = await buildReviewSpec(source(), parsed, {
    mode: "edit",
    cwd: "/repo",
    oldContent: async () => {
      called = true;
      return "nope";
    },
  });
  assert.equal(called, false);
  assert.equal(spec.files[0].oldContent, undefined);
});

test("parseReviewResult round-trips a well-formed result", () => {
  const raw = JSON.stringify({
    summary: "Looks good",
    approved: false,
    comments: [
      {
        file: "foo.ts",
        side: "new",
        line: 2,
        endLine: 3,
        lineContent: "const b = 3;\nconst c = 4;",
        body: "Prefer a constant.",
        label: "suggestion",
        suggestion: "const b = THREE;",
      },
    ],
    viewed: [],
  });
  const result = parseReviewResult(raw);
  assert.ok(result);
  assert.equal(result!.summary, "Looks good");
  assert.equal(result!.comments.length, 1);
  assert.equal(result!.comments[0].label, "suggestion");
  assert.equal(result!.comments[0].endLine, 3);
});

test("parseReviewResult normalizes bad labels and line numbers", () => {
  const raw = JSON.stringify({
    summary: "",
    comments: [
      { file: "foo.ts", side: "weird", line: "5", endLine: 2, body: "hi", label: "bogus" },
      { file: "foo.ts", body: "   " }, // empty body is dropped
    ],
  });
  const result = parseReviewResult(raw);
  assert.ok(result);
  assert.equal(result!.comments.length, 1);
  const c = result!.comments[0];
  assert.equal(c.side, "new");
  assert.equal(c.line, 0); // non-numeric string coerced to 0
  assert.equal(c.endLine, 2);
  assert.equal(c.label, undefined);
});

test("empty or invalid JSON is a cancel", () => {
  assert.equal(parseReviewResult(""), null);
  assert.equal(parseReviewResult("   "), null);
  assert.equal(parseReviewResult("not json"), null);
  assert.equal(parseReviewResult("[1,2,3]"), null);
});

test("nvim result formats identically to any other surface", () => {
  const result: ReviewResult = {
    summary: "Overall fine",
    approved: false,
    comments: [
      {
        file: "foo.ts",
        side: "new",
        line: 2,
        endLine: 2,
        lineContent: "const b = 3;",
        body: "Consider naming this.",
        label: "suggestion",
      },
    ],
    viewed: [],
  };
  const raw = JSON.stringify(result);
  const parsed = parseReviewResult(raw);
  assert.ok(parsed);
  assert.equal(formatFeedback(source(), parsed!), formatFeedback(source(), result));
});
