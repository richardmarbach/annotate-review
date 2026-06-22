import assert from "node:assert/strict";
import { test } from "node:test";
import { renderHtmlAnnotatePage } from "./page.ts";

test("renders the annotation page embedding the token", () => {
  const html = renderHtmlAnnotatePage("abc123");
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /const TOKEN = "abc123"/);
  assert.match(html, /src="\/artifact"/);
  assert.match(html, /sandbox="allow-same-origin"/);
  // Security invariant (DECISIONS.md §0.3): the artifact iframe must NOT grant
  // allow-scripts. Markdown (§1) and folder (§2) modes inherit this page as-is.
  assert.doesNotMatch(html, /sandbox="[^"]*allow-scripts/);
  assert.match(html, /\/api\/submit/);
  assert.match(html, /\/api\/cancel/);
});

test("labels the submit button 'Send annotations' (annotate mode, not diff review)", () => {
  const html = renderHtmlAnnotatePage("tok");
  assert.match(html, /Send annotations/);
  assert.doesNotMatch(html, /Submit review/);
});

test("renders a source badge: hostname for URLs, basename for files (TODO §1.4)", () => {
  const html = renderHtmlAnnotatePage("tok");
  // URL → hostname
  assert.match(html, /s\.originKind === "url"/);
  assert.match(html, /new URL\(s\.origin\)\.hostname/);
  // file → basename (split on path separators, take last segment)
  assert.ok(html.includes(".split(/[\\/]/).pop()"));
  // badge wrapper still present and titled with the full origin
  assert.match(html, /sourceBadge\(s\)/);
  assert.match(html, /class="badge" title="'\+esc\(s\.origin\)/);
});

test("escapes < so an embedded token cannot break out of the script", () => {
  const html = renderHtmlAnnotatePage('a"b</script>');
  assert.doesNotMatch(html, /const TOKEN = [^\n]*<\/script>/);
  assert.match(html, /\\u003c\/script>/);
});
