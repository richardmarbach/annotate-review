import assert from "node:assert/strict";
import { test } from "node:test";
import { renderHtmlAnnotatePage } from "./page.ts";

test("renders the annotation page embedding the token", () => {
  const html = renderHtmlAnnotatePage("abc123");
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /const TOKEN = "abc123"/);
  assert.match(html, /src="\/artifact"/);
  assert.match(html, /sandbox="allow-same-origin"/);
  assert.match(html, /\/api\/submit/);
  assert.match(html, /\/api\/cancel/);
});

test("escapes < so an embedded token cannot break out of the script", () => {
  const html = renderHtmlAnnotatePage('a"b</script>');
  assert.doesNotMatch(html, /const TOKEN = [^\n]*<\/script>/);
  assert.match(html, /\\u003c\/script>/);
});
