import assert from "node:assert/strict";
import { test } from "node:test";
import { htmlToMarkdown } from "./html-to-markdown.ts";

test("htmlToMarkdown converts headings, emphasis, and lists", () => {
  const md = htmlToMarkdown(
    "<h1>Title</h1><p>Some <strong>bold</strong> and <em>italic</em>.</p><ul><li>a</li><li>b</li></ul>",
  );
  assert.match(md, /^# Title/m);
  assert.match(md, /\*\*bold\*\*/);
  assert.match(md, /_italic_/);
  assert.match(md, /^- +a/m);
  assert.match(md, /^- +b/m);
});

test("htmlToMarkdown converts GFM tables", () => {
  const md = htmlToMarkdown(
    "<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
  );
  assert.match(md, /\| A +\| B +\|/);
  assert.match(md, /\| 1 +\| 2 +\|/);
});

test("htmlToMarkdown strips script/style content", () => {
  const md = htmlToMarkdown(
    "<p>visible</p><script>alert('xss')</script><style>.x{color:red}</style>",
  );
  assert.match(md, /visible/);
  assert.doesNotMatch(md, /alert/);
  assert.doesNotMatch(md, /color:red/);
});
