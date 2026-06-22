import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownSourceToHtmlSource, renderMarkdownToHtml } from "./render.ts";
import type { MarkdownSource } from "./types.ts";

test("renders headings, lists, and inline formatting", () => {
  const out = renderMarkdownToHtml("# Title\n\n- one\n- two\n\n**bold**");
  assert.match(out, /<h1[^>]*>Title<\/h1>/);
  assert.match(out, /<ul>[\s\S]*<li>one<\/li>[\s\S]*<li>two<\/li>[\s\S]*<\/ul>/);
  assert.match(out, /<strong>bold<\/strong>/);
});

test("renders GFM tables", () => {
  const md = "| a | b |\n| - | - |\n| 1 | 2 |";
  const out = renderMarkdownToHtml(md);
  assert.match(out, /<table>/);
  assert.match(out, /<th>a<\/th>/);
  assert.match(out, /<td>1<\/td>/);
});

test("renders GFM task lists", () => {
  const out = renderMarkdownToHtml("- [x] done\n- [ ] todo");
  assert.match(out, /<input[^>]*checked[^>]*type="checkbox"/);
  assert.match(out, /<input[^>]*type="checkbox"/);
});

test("renders fenced code blocks", () => {
  const out = renderMarkdownToHtml("```\nconst x = 1;\n```");
  assert.match(out, /<pre><code/);
  assert.match(out, /const x = 1;/);
});

test("strips <script> embedded in markdown", () => {
  const out = renderMarkdownToHtml("# Hi\n\n<script>alert(1)</script>\n\ntext");
  assert.doesNotMatch(out, /<script>alert/);
  assert.doesNotMatch(out, /alert\(1\)/);
});

test("strips event-handler attributes from raw HTML", () => {
  const out = renderMarkdownToHtml('<p onclick="evil()">click</p>');
  assert.doesNotMatch(out, /onclick/);
});

test("wraps output in a complete styled document", () => {
  const out = renderMarkdownToHtml("# Title", "My Doc");
  assert.match(out, /^<!doctype html>/);
  assert.match(out, /<title>My Doc<\/title>/);
  assert.match(out, /<article class="markdown-body">/);
  assert.match(out, /--bg: #0d1117/);
});

test("escapes the document title", () => {
  const out = renderMarkdownToHtml("# x", "<script>");
  assert.match(out, /<title>&lt;script&gt;<\/title>/);
  assert.doesNotMatch(out, /<title><script>/);
});

test("markdownSourceToHtmlSource bridges onto the html pipeline", () => {
  const src: MarkdownSource = {
    kind: "markdown",
    title: "Notes",
    origin: "/work/notes.md",
    originKind: "file",
    markdown: "# Notes\n\n- one\n- two",
  };
  const html = markdownSourceToHtmlSource(src);
  assert.equal(html.kind, "html");
  assert.equal(html.title, "Notes");
  assert.equal(html.origin, "/work/notes.md");
  assert.equal(html.originKind, "file");
  assert.match(html.html, /^<!doctype html>/);
  assert.match(html.html, /<title>Notes<\/title>/);
  assert.match(html.html, /<h1[^>]*>Notes<\/h1>/);
  assert.match(html.html, /<li>one<\/li>/);
});

test("markdownSourceToHtmlSource keeps url origins", () => {
  const src: MarkdownSource = {
    kind: "markdown",
    title: "example.com",
    origin: "https://example.com/doc.md",
    originKind: "url",
    markdown: "hello",
  };
  const html = markdownSourceToHtmlSource(src);
  assert.equal(html.originKind, "url");
  assert.equal(html.origin, "https://example.com/doc.md");
});
