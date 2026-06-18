import assert from "node:assert/strict";
import { test } from "node:test";
import { renderPage } from "./page.ts";

test("renders an html page embedding the token", () => {
  const html = renderPage("abc123");
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /const TOKEN = "abc123"/);
  assert.match(html, /\/api\/review/);
  assert.match(html, /\/api\/submit/);
  assert.match(html, /\/api\/cancel/);
});

test("escapes < so an embedded token cannot break out of the script", () => {
  const html = renderPage('a"b</script>');
  assert.doesNotMatch(html, /const TOKEN = [^\n]*<\/script>/);
  assert.match(html, /\\u003c\/script>/);
});
