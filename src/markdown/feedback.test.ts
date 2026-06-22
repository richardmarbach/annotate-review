import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMarkdownFeedback } from "./feedback.ts";
import { startMarkdownReviewServer } from "./server.ts";
import type { MarkdownSource } from "./types.ts";

const source: MarkdownSource = {
  kind: "markdown",
  title: "Design Notes",
  origin: "/tmp/notes.md",
  originKind: "file",
  markdown: "# Design Notes\n",
};

test("returns null when there is nothing to send", () => {
  assert.equal(formatMarkdownFeedback(source, { summary: "", comments: [] }), null);
  assert.equal(formatMarkdownFeedback(source, { summary: "  ", comments: [] }), null);
});

test("produces the same structured message as html, with markdown wording", () => {
  const msg = formatMarkdownFeedback(source, {
    summary: "Looks good, minor edits.",
    comments: [
      {
        selector: "article > h2:nth-of-type(1)",
        tag: "h2",
        text: "Overview",
        body: "Tighten this section.",
      },
    ],
  });
  assert.ok(msg);
  assert.match(msg!, /Markdown document annotation: Design Notes/);
  assert.match(msg!, /Source: \/tmp\/notes\.md/);
  assert.match(msg!, /## Overall notes/);
  assert.match(msg!, /## Element comments/);
  assert.match(msg!, /\*\*<h2>\*\* `article > h2:nth-of-type\(1\)`/);
  assert.match(msg!, /> Overview/);
  assert.match(msg!, /Tighten this section\./);
});

test("works with comments but no summary", () => {
  const msg = formatMarkdownFeedback(source, {
    summary: "",
    comments: [{ selector: "p", tag: "p", text: "x", body: "fix" }],
  });
  assert.ok(msg);
  assert.doesNotMatch(msg!, /## Overall notes/);
  assert.match(msg!, /## Element comments/);
});

test("a markdown submission round-trips into the expected agent message", async () => {
  const docSource: MarkdownSource = {
    kind: "markdown",
    title: "Guide",
    origin: "/tmp/guide.md",
    originKind: "file",
    markdown: "# Guide\n\nIntro paragraph.\n",
  };
  const server = await startMarkdownReviewServer(docSource);
  const token = new URL(server.url).searchParams.get("t")!;
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/submit`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        summary: "Tighten the intro.",
        comments: [{ selector: "h1", tag: "h1", text: "Guide", body: "Rename heading." }],
      }),
    });
    assert.equal(res.status, 200);

    const result = await server.result;
    assert.ok(result);
    const msg = formatMarkdownFeedback(docSource, result!);
    assert.ok(msg);
    assert.match(msg!, /Markdown document annotation: Guide/);
    assert.match(msg!, /Source: \/tmp\/guide\.md/);
    assert.match(msg!, /## Overall notes\nTighten the intro\./);
    assert.match(msg!, /## Element comments/);
    assert.match(msg!, /\*\*<h1>\*\* `h1`/);
    assert.match(msg!, /> Guide/);
    assert.match(msg!, /Rename heading\./);
  } finally {
    server.close();
  }
});
