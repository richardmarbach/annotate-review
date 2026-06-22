import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeRenderedHtml } from "./sanitize.ts";

test("strips <script> blocks including their content", () => {
  const out = sanitizeRenderedHtml(`<p>ok</p><script>alert(1)</script><p>after</p>`);
  assert.equal(out, "<p>ok</p><p>after</p>");
  assert.doesNotMatch(out, /alert/);
});

test("strips <style> blocks including their content", () => {
  const out = sanitizeRenderedHtml(`<style>body{display:none}</style><p>hi</p>`);
  assert.equal(out, "<p>hi</p>");
});

test("strips other active elements (iframe, object, embed, noscript)", () => {
  const out = sanitizeRenderedHtml(
    `<iframe src="x"></iframe><object></object><embed/><noscript>n</noscript><p>keep</p>`,
  );
  assert.equal(out, "<p>keep</p>");
});

test("drops void dangerous elements (link, meta, base)", () => {
  const out = sanitizeRenderedHtml(
    `<link rel="stylesheet" href="x.css"><meta charset="utf-8"><base href="/"><p>body</p>`,
  );
  assert.equal(out, "<p>body</p>");
});

test("removes event-handler attributes in any quote style", () => {
  assert.equal(
    sanitizeRenderedHtml(`<a href="/x" onclick="bad()">link</a>`),
    `<a href="/x">link</a>`,
  );
  assert.equal(
    sanitizeRenderedHtml(`<img src="/y" onerror='steal()'>`),
    `<img src="/y">`,
  );
  assert.equal(
    sanitizeRenderedHtml(`<div onmouseover=go>x</div>`),
    `<div>x</div>`,
  );
});

test("strips javascript: and vbscript: URLs but keeps safe links", () => {
  assert.equal(
    sanitizeRenderedHtml(`<a href="javascript:alert(1)">x</a>`),
    `<a>x</a>`,
  );
  assert.equal(
    sanitizeRenderedHtml(`<a href=" JavaScript:evil()">x</a>`),
    `<a>x</a>`,
  );
  assert.equal(
    sanitizeRenderedHtml(`<a href="https://example.com">ok</a>`),
    `<a href="https://example.com">ok</a>`,
  );
});

test("leaves ordinary markdown-rendered HTML untouched", () => {
  const html = `<h1>Title</h1>\n<p>Hello <strong>world</strong></p>\n<pre><code>x = 1</code></pre>`;
  assert.equal(sanitizeRenderedHtml(html), html);
});
