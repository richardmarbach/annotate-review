import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../../index.ts";

test("defaults to non-web with empty rest", () => {
  assert.deepEqual(parseArgs(""), { web: false, rest: "" });
});

test("detects --web and -w and strips them", () => {
  assert.deepEqual(parseArgs("--web"), { web: true, rest: "" });
  assert.deepEqual(parseArgs("-w"), { web: true, rest: "" });
});

test("keeps the url as rest and detects web in any position", () => {
  const url = "https://github.com/o/r/pull/1";
  assert.deepEqual(parseArgs(`--web ${url}`), { web: true, rest: url });
  assert.deepEqual(parseArgs(`${url} --web`), { web: true, rest: url });
});

test("--tui overrides --web", () => {
  assert.deepEqual(parseArgs("--web --tui"), { web: false, rest: "" });
});
