import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../../index.ts";

test("defaults to non-web with empty rest", () => {
  assert.deepEqual(parseArgs(""), {
    web: false,
    renderHtml: false,
    diffType: undefined,
    base: undefined,
    rest: "",
    error: undefined,
  });
});

test("detects --web and -w and strips them", () => {
  assert.equal(parseArgs("--web").web, true);
  assert.equal(parseArgs("--web").rest, "");
  assert.equal(parseArgs("-w").web, true);
});

test("keeps the url as rest and detects web in any position", () => {
  const url = "https://github.com/o/r/pull/1";
  assert.equal(parseArgs(`--web ${url}`).web, true);
  assert.equal(parseArgs(`--web ${url}`).rest, url);
  assert.equal(parseArgs(`${url} --web`).rest, url);
});

test("--tui overrides --web", () => {
  assert.equal(parseArgs("--web --tui").web, false);
});

test("detects --render-html and keeps the file/url as rest", () => {
  const a = parseArgs("--render-html report.html");
  assert.equal(a.renderHtml, true);
  assert.equal(a.rest, "report.html");
  const b = parseArgs("docs/x.html --render-html");
  assert.equal(b.renderHtml, true);
  assert.equal(b.rest, "docs/x.html");
});

test("parses --diff with a value and an equals form", () => {
  assert.equal(parseArgs("--diff staged").diffType, "staged");
  assert.equal(parseArgs("--diff=unstaged").diffType, "unstaged");
  assert.equal(parseArgs("--diff last").diffType, "last-commit");
  assert.equal(parseArgs("--diff cached").diffType, "staged");
});

test("supports shorthand diff flags", () => {
  assert.equal(parseArgs("--staged").diffType, "staged");
  assert.equal(parseArgs("--unstaged").diffType, "unstaged");
  assert.equal(parseArgs("--last-commit").diffType, "last-commit");
  assert.equal(parseArgs("--branch").diffType, "branch");
});

test("--base implies a branch comparison and captures the ref", () => {
  const a = parseArgs("--base develop");
  assert.equal(a.diffType, "branch");
  assert.equal(a.base, "develop");
  const b = parseArgs("--base=origin/main");
  assert.equal(b.base, "origin/main");
  assert.equal(b.diffType, "branch");
});

test("reports an error for an unknown --diff value", () => {
  const a = parseArgs("--diff bogus");
  assert.ok(a.error);
  assert.match(a.error!, /Unknown --diff value/);
});

test("keeps a PR url as rest alongside diff flags", () => {
  const a = parseArgs("--web --diff staged");
  assert.equal(a.web, true);
  assert.equal(a.diffType, "staged");
  assert.equal(a.rest, "");
});
