import assert from "node:assert/strict";
import { test } from "node:test";
import { formatFolderFeedback, formatFolderFileFeedback } from "./feedback.ts";
import type { FolderReviewResult } from "./types.ts";

test("per-file feedback names the file in the header and Source line", () => {
  const msg = formatFolderFileFeedback({
    relPath: "docs/guide.md",
    kind: "markdown",
    result: {
      summary: "Tighten the intro.",
      comments: [{ selector: "h1", tag: "h1", text: "Guide", body: "Rename heading." }],
    },
  });
  assert.ok(msg);
  assert.match(msg!, /Markdown document annotation: docs\/guide\.md/);
  assert.match(msg!, /Source: docs\/guide\.md/);
  assert.match(msg!, /## Overall notes\nTighten the intro\./);
  assert.match(msg!, /\*\*<h1>\*\* `h1`/);
});

test("html files use the HTML artifact wording", () => {
  const msg = formatFolderFileFeedback({
    relPath: "site/index.html",
    kind: "html",
    result: { summary: "", comments: [{ selector: "p", tag: "p", text: "x", body: "fix" }] },
  });
  assert.ok(msg);
  assert.match(msg!, /HTML artifact annotation: site\/index\.html/);
  assert.match(msg!, /Source: site\/index\.html/);
});

test("per-file feedback returns null when the file has nothing to send", () => {
  assert.equal(
    formatFolderFileFeedback({
      relPath: "empty.md",
      kind: "markdown",
      result: { summary: "  ", comments: [] },
    }),
    null,
  );
});

test("folder feedback joins each annotated file with a rule, skipping empties", () => {
  const result: FolderReviewResult = {
    files: [
      {
        relPath: "a.md",
        kind: "markdown",
        result: { summary: "note A", comments: [] },
      },
      {
        relPath: "skip.md",
        kind: "markdown",
        result: { summary: "", comments: [] },
      },
      {
        relPath: "b/c.html",
        kind: "html",
        result: { summary: "", comments: [{ selector: "h2", tag: "h2", text: "T", body: "B" }] },
      },
    ],
  };
  const msg = formatFolderFeedback(result);
  assert.ok(msg);
  assert.match(msg!, /annotation: a\.md/);
  assert.match(msg!, /annotation: b\/c\.html/);
  assert.doesNotMatch(msg!, /skip\.md/);
  assert.match(msg!, /\n---\n/);
  assert.equal(msg!.split("\n---\n").length, 2);
});

test("folder feedback is null when nothing was annotated", () => {
  assert.equal(formatFolderFeedback({ files: [] }), null);
  assert.equal(
    formatFolderFeedback({
      files: [{ relPath: "x.md", kind: "markdown", result: { summary: "", comments: [] } }],
    }),
    null,
  );
});
