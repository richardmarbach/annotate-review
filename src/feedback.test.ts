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
        endLine: 12,
        lineContent: "const x = 1;",
        body: "Rename x to count.",
      },
      {
        file: "src/foo.ts",
        side: "old",
        line: 3,
        endLine: 3,
        lineContent: "var y = 2;",
        body: "Why was this removed?",
      },
      {
        file: "src/bar.ts",
        side: "new",
        line: 0,
        endLine: 0,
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
      { file: "a.ts", side: "new", line: 1, endLine: 1, lineContent: "code", body: "fix" },
    ],
  });
  assert.ok(msg);
  assert.doesNotMatch(msg!, /## Overall notes/);
  assert.match(msg!, /## Inline comments/);
});

test("renders a multi-line range with a span label and full snippet", () => {
  const msg = formatFeedback(source, {
    summary: "",
    comments: [
      {
        file: "src/foo.ts",
        side: "new",
        line: 10,
        endLine: 13,
        lineContent: "line a\nline b\nline c\nline d",
        body: "extract this block into a helper",
      },
    ],
  });
  assert.ok(msg);
  assert.match(msg!, /\*\*lines 10\u201313:\*\*/);
  assert.match(msg!, /  line a\n  line b\n  line c\n  line d/);
});

test("old-side range uses the old lines label", () => {
  const msg = formatFeedback(source, {
    summary: "",
    comments: [
      { file: "a.ts", side: "old", line: 4, endLine: 7, lineContent: "x\ny", body: "deleted block" },
    ],
  });
  assert.match(msg!, /\*\*old lines 4\u20137:\*\*/);
});

test("renders a conventional label tag before the anchor", () => {
  const msg = formatFeedback(source, {
    summary: "",
    comments: [
      {
        file: "a.ts",
        side: "new",
        line: 5,
        endLine: 5,
        lineContent: "code",
        body: "consider extracting",
        label: "suggestion",
      },
    ],
  });
  assert.match(msg!, /\*\*\[Suggestion\]\*\* \*\*line 5:\*\*/);
});

test("renders a suggested change block", () => {
  const msg = formatFeedback(source, {
    summary: "",
    comments: [
      {
        file: "a.ts",
        side: "new",
        line: 5,
        endLine: 5,
        lineContent: "const x=1",
        body: "use const",
        suggestion: "const x = 1;",
      },
    ],
  });
  assert.match(msg!, /Suggested change:/);
  assert.match(msg!, /```suggestion\n  const x = 1;\n  ```/);
});

test("renders attached image references for a comment", () => {
  const msg = formatFeedback(source, {
    summary: "",
    comments: [
      {
        file: "a.ts",
        side: "new",
        line: 5,
        endLine: 5,
        lineContent: "const x=1",
        body: "see screenshot",
        images: [
          { path: "/tmp/up/abc.png", name: "screen.png" },
          { path: "/tmp/up/def.png", name: "" },
        ],
      },
    ],
  });
  assert.match(msg!, /Attached images:/);
  assert.match(msg!, /- !\[screen\.png\]\(\/tmp\/up\/abc\.png\)/);
  assert.match(msg!, /- !\[\/tmp\/up\/def\.png\]\(\/tmp\/up\/def\.png\)/);
});

test("an approval with no comments still produces a message", () => {
  const msg = formatFeedback(source, { summary: "", comments: [], approved: true });
  assert.ok(msg);
  assert.match(msg!, /# Code review approved: Uncommitted changes on main/);
  assert.match(msg!, /approved this change/);
  assert.doesNotMatch(msg!, /## Inline comments/);
});

test("an approval can still carry optional notes and comments", () => {
  const msg = formatFeedback(source, {
    summary: "nice work",
    comments: [
      { file: "a.ts", side: "new", line: 1, endLine: 1, lineContent: "x", body: "tiny nit", label: "nitpick" },
    ],
    approved: true,
  });
  assert.match(msg!, /# Code review approved/);
  assert.match(msg!, /Optional notes follow/);
  assert.match(msg!, /## Overall notes/);
  assert.match(msg!, /\*\*\[Nitpick\]\*\*/);
});

test("a non-approval with empty everything is still null", () => {
  assert.equal(formatFeedback(source, { summary: "", comments: [], approved: false }), null);
});

test("notes which files were marked reviewed", () => {
  const msg = formatFeedback(source, {
    summary: "looks good",
    comments: [],
    viewed: ["src/foo.ts", "src/bar.ts"],
  });
  assert.match(msg!, /## Files marked reviewed/);
  assert.match(msg!, /- src\/foo\.ts/);
  assert.match(msg!, /- src\/bar\.ts/);
});

test("reviewed-files note also appears on a bare approval", () => {
  const msg = formatFeedback(source, {
    summary: "",
    comments: [],
    approved: true,
    viewed: ["src/foo.ts"],
  });
  assert.match(msg!, /# Code review approved/);
  assert.match(msg!, /## Files marked reviewed\n- src\/foo\.ts/);
});

test("no reviewed-files section when none were marked", () => {
  const msg = formatFeedback(source, { summary: "ok", comments: [] });
  assert.doesNotMatch(msg!, /Files marked reviewed/);
});
