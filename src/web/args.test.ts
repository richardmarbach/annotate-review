import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../../index.ts";

test("defaults to non-web with empty rest", () => {
  assert.deepEqual(parseArgs(""), { web: false, renderHtml: false, rest: "" });
});

test("detects --web and -w and strips them", () => {
  assert.deepEqual(parseArgs("--web"), { web: true, renderHtml: false, rest: "" });
  assert.deepEqual(parseArgs("-w"), { web: true, renderHtml: false, rest: "" });
});

test("keeps the url as rest and detects web in any position", () => {
  const url = "https://github.com/o/r/pull/1";
  assert.deepEqual(parseArgs(`--web ${url}`), { web: true, renderHtml: false, rest: url });
  assert.deepEqual(parseArgs(`${url} --web`), { web: true, renderHtml: false, rest: url });
});

test("--tui overrides --web", () => {
  assert.deepEqual(parseArgs("--web --tui"), { web: false, renderHtml: false, rest: "" });
});

test("detects --render-html and keeps the file/url as rest", () => {
  assert.deepEqual(parseArgs("--render-html report.html"), {
    web: false,
    renderHtml: true,
    rest: "report.html",
  });
  assert.deepEqual(parseArgs("docs/x.html --render-html"), {
    web: false,
    renderHtml: true,
    rest: "docs/x.html",
  });
});
