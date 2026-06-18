import assert from "node:assert/strict";
import { test } from "node:test";
import { formatHtmlFeedback } from "./feedback.ts";
import type { HtmlSource } from "./types.ts";

const source: HtmlSource = {
  kind: "html",
  title: "Report",
  origin: "/tmp/report.html",
  originKind: "file",
  html: "",
};

test("returns null when there is nothing to send", () => {
  assert.equal(formatHtmlFeedback(source, { summary: "", comments: [] }), null);
  assert.equal(formatHtmlFeedback(source, { summary: "  ", comments: [] }), null);
});

test("renders summary and element comments with selector and text", () => {
  const msg = formatHtmlFeedback(source, {
    summary: "Layout is close, a few tweaks.",
    comments: [
      {
        selector: "main > section:nth-of-type(2) > h2",
        tag: "h2",
        text: "Pricing",
        body: "This heading should be larger.",
      },
      {
        selector: "#cta",
        tag: "button",
        text: "Sign up",
        body: "Use the brand color here.",
      },
    ],
  });
  assert.ok(msg);
  assert.match(msg!, /HTML artifact annotation: Report/);
  assert.match(msg!, /Source: \/tmp\/report\.html/);
  assert.match(msg!, /## Overall notes/);
  assert.match(msg!, /## Element comments/);
  assert.match(msg!, /\*\*<h2>\*\* `main > section:nth-of-type\(2\) > h2`/);
  assert.match(msg!, /> Pricing/);
  assert.match(msg!, /This heading should be larger\./);
  assert.match(msg!, /\*\*<button>\*\* `#cta`/);
});

test("works with comments but no summary", () => {
  const msg = formatHtmlFeedback(source, {
    summary: "",
    comments: [{ selector: "p", tag: "p", text: "x", body: "fix" }],
  });
  assert.ok(msg);
  assert.doesNotMatch(msg!, /## Overall notes/);
  assert.match(msg!, /## Element comments/);
});
