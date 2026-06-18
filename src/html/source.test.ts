import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  extractTitle,
  gatherHtmlFromFile,
  parseHtmlTarget,
} from "./source.ts";

test("parseHtmlTarget classifies urls, files, and errors", () => {
  assert.deepEqual(parseHtmlTarget("https://example.com/x"), {
    kind: "url",
    url: "https://example.com/x",
  });
  assert.deepEqual(parseHtmlTarget("report.html"), { kind: "file", path: "report.html" });
  assert.ok("error" in parseHtmlTarget(""));
  assert.ok("error" in parseHtmlTarget("ftp://host/file"));
});

test("extractTitle pulls and collapses the document title", () => {
  assert.equal(extractTitle("<title>  Hello\n  World </title>"), "Hello World");
  assert.equal(extractTitle("<html><body>no title</body></html>"), undefined);
});

test("gatherHtmlFromFile reads a file inside cwd and derives a title", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-html-"));
  await writeFile(join(dir, "page.html"), "<title>My Page</title><h1>Hi</h1>");
  const src = await gatherHtmlFromFile({ kind: "file", path: "page.html" }, dir);
  assert.equal(src.title, "My Page");
  assert.equal(src.originKind, "file");
  assert.match(src.html, /<h1>Hi<\/h1>/);
});

test("gatherHtmlFromFile falls back to filename when no title", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-html-"));
  await writeFile(join(dir, "notitle.html"), "<h1>Hi</h1>");
  const src = await gatherHtmlFromFile({ kind: "file", path: "notitle.html" }, dir);
  assert.equal(src.title, "notitle.html");
});

test("gatherHtmlFromFile rejects paths outside cwd", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-html-"));
  await assert.rejects(
    () => gatherHtmlFromFile({ kind: "file", path: "../escape.html" }, dir),
    /inside the current working directory/,
  );
});
