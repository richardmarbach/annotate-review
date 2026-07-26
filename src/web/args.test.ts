import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classifyTarget, isMarkdownTarget, parseArgs } from "../../index.ts";

test("defaults to non-web with empty rest", () => {
  assert.deepEqual(parseArgs(""), {
    web: false,
    tui: false,
    nvim: false,
    nvimCmd: undefined,
    renderHtml: false,
    markdown: false,
    diffType: undefined,
    base: undefined,
    rest: "",
    error: undefined,
  });
});

test("detects --nvim and -n", () => {
  assert.equal(parseArgs("--nvim").nvim, true);
  assert.equal(parseArgs("--nvim").rest, "");
  assert.equal(parseArgs("-n").nvim, true);
});

test("--nvim-cmd captures the command and implies the nvim surface", () => {
  const a = parseArgs("--nvim-cmd nvim");
  assert.equal(a.nvim, true);
  assert.equal(a.nvimCmd, "nvim");
  const b = parseArgs("--nvim-cmd=nvim");
  assert.equal(b.nvim, true);
  assert.equal(b.nvimCmd, "nvim");
});

test("--tui sets the tui flag and clears web", () => {
  const a = parseArgs("--tui");
  assert.equal(a.tui, true);
  assert.equal(a.web, false);
});

test("rejects --web together with --nvim", () => {
  const a = parseArgs("--web --nvim");
  assert.ok(a.error);
  assert.match(a.error!, /not both/);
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

test("detects --markdown and keeps the file/url as rest", () => {
  const a = parseArgs("--markdown report.html");
  assert.equal(a.markdown, true);
  assert.equal(a.renderHtml, false);
  assert.equal(a.rest, "report.html");
  const b = parseArgs("docs/guide.html --markdown");
  assert.equal(b.markdown, true);
  assert.equal(b.rest, "docs/guide.html");
  const c = parseArgs("https://example.com/page --markdown");
  assert.equal(c.markdown, true);
  assert.equal(c.rest, "https://example.com/page");
});

test("--markdown defaults to false when absent", () => {
  assert.equal(parseArgs("report.html").markdown, false);
  assert.equal(parseArgs("--render-html report.html").markdown, false);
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

test("isMarkdownTarget matches .md/.mdx files and urls", () => {
  assert.equal(isMarkdownTarget("notes.md"), true);
  assert.equal(isMarkdownTarget("docs/guide.mdx"), true);
  assert.equal(isMarkdownTarget("  README.md  "), true);
  assert.equal(isMarkdownTarget("https://example.com/spec.md"), true);
  assert.equal(isMarkdownTarget("https://example.com/spec.md?ref=main"), true);
});

test("isMarkdownTarget ignores non-markdown targets", () => {
  assert.equal(isMarkdownTarget(""), false);
  assert.equal(isMarkdownTarget("report.html"), false);
  assert.equal(isMarkdownTarget("https://github.com/o/r/pull/1"), false);
  assert.equal(isMarkdownTarget("src/index.ts"), false);
});

test("classifyTarget: --render-html wins over everything", async () => {
  const c = await classifyTarget("docs/x.md", { renderHtml: true, markdown: false }, process.cwd());
  assert.equal(c.mode, "html");
});

test("classifyTarget: a directory routes to folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "classify-"));
  const c = await classifyTarget(dir, { renderHtml: false, markdown: false }, dir);
  assert.equal(c.mode, "folder");
  if (c.mode === "folder") assert.equal(c.target.kind, "folder");
});

test("classifyTarget: --markdown forces conversion for non-dir targets", async () => {
  const c = await classifyTarget("docs/guide.html", { renderHtml: false, markdown: true }, process.cwd());
  assert.equal(c.mode, "markdown");
  if (c.mode === "markdown") assert.equal(c.convertHtml, true);
});

test("classifyTarget: a .md/.mdx target routes to markdown without conversion", async () => {
  const c = await classifyTarget("notes.md", { renderHtml: false, markdown: false }, process.cwd());
  assert.equal(c.mode, "markdown");
  if (c.mode === "markdown") assert.equal(c.convertHtml, false);
});

test("classifyTarget: a markdown URL routes to markdown", async () => {
  const c = await classifyTarget("https://example.com/spec.md", { renderHtml: false, markdown: false }, process.cwd());
  assert.equal(c.mode, "markdown");
});

test("classifyTarget: everything else is diff review", async () => {
  const a = await classifyTarget("", { renderHtml: false, markdown: false }, process.cwd());
  assert.equal(a.mode, "diff");
  const b = await classifyTarget("https://github.com/o/r/pull/1", { renderHtml: false, markdown: false }, process.cwd());
  assert.equal(b.mode, "diff");
  const c = await classifyTarget("report.html", { renderHtml: false, markdown: false }, process.cwd());
  assert.equal(c.mode, "diff");
});
