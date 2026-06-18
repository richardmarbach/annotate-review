import assert from "node:assert/strict";
import { test } from "node:test";
import { formatFeedback } from "./feedback.ts";
import type { ReviewSource } from "./types.ts";

const source: ReviewSource = {
  kind: "local",
  title: "Uncommitted changes on main",
  diffText: "",
};

test("returns null when there is nothing to send", () => {
  assert.equal(formatFeedback(source, { summary: "", comments: [] }), null);
  assert.equal(formatFeedback(source, { summary: "   ", comments: [] }), null);
});

test("includes summary and inline comments grouped by file", () => {
  const msg = formatFeedback(source, {
    summary: "Looks mostly good, a couple of fixes.",
    comments: [
      {
        file: "src/foo.ts",
        side: "new",
        line: 12,
        lineContent: "const x = 1;",
        body: "Rename x to count.",
      },
      {
        file: "src/foo.ts",
        side: "old",
        line: 3,
        lineContent: "var y = 2;",
        body: "Why was this removed?",
      },
      {
        file: "src/bar.ts",
        side: "new",
        line: 0,
        lineContent: "",
        body: "Whole file needs tests.",
      },
    ],
  });

  assert.ok(msg);
  assert.match(msg!, /Code review feedback: Uncommitted changes on main/);
  assert.match(msg!, /## Overall notes/);
  assert.match(msg!, /Looks mostly good/);
  assert.match(msg!, /### src\/foo\.ts/);
  assert.match(msg!, /\*\*line 12:\*\*/);
  assert.match(msg!, /\*\*old line 3:\*\*/);
  assert.match(msg!, /### src\/bar\.ts/);
  assert.match(msg!, /\*\*file-level:\*\*/);
  // foo.ts old line 3 sorts before line 12
  assert.ok(msg!.indexOf("old line 3") < msg!.indexOf("line 12"));
});

test("works with comments but no summary", () => {
  const msg = formatFeedback(source, {
    summary: "",
    comments: [
      { file: "a.ts", side: "new", line: 1, lineContent: "code", body: "fix" },
    ],
  });
  assert.ok(msg);
  assert.doesNotMatch(msg!, /## Overall notes/);
  assert.match(msg!, /## Inline comments/);
});
