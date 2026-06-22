import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  extractTitle,
  gatherMarkdownFromFile,
  gatherMarkdownFromUrl,
  isHtmlPath,
  isLocalUrl,
  isMarkdownPath,
  looksLikeHtml,
  parseMarkdownTarget,
} from "./source.ts";

async function serveWith(
  handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function serve(
  body: string,
  contentType: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": contentType });
    res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

test("parseMarkdownTarget classifies urls, files, and errors", () => {
  assert.deepEqual(parseMarkdownTarget("https://example.com/notes.md"), {
    kind: "url",
    url: "https://example.com/notes.md",
  });
  assert.deepEqual(parseMarkdownTarget("notes.md"), { kind: "file", path: "notes.md" });
  assert.ok("error" in parseMarkdownTarget(""));
  assert.ok("error" in parseMarkdownTarget("ftp://host/file.md"));
});

test("isMarkdownPath recognizes .md and .mdx, ignoring query/hash", () => {
  assert.equal(isMarkdownPath("notes.md"), true);
  assert.equal(isMarkdownPath("guide.mdx"), true);
  assert.equal(isMarkdownPath("https://x.com/a/b.md?raw=1"), true);
  assert.equal(isMarkdownPath("page.html"), false);
  assert.equal(isMarkdownPath("README"), false);
});

test("isHtmlPath recognizes .html and .htm, ignoring query/hash", () => {
  assert.equal(isHtmlPath("page.html"), true);
  assert.equal(isHtmlPath("page.htm"), true);
  assert.equal(isHtmlPath("https://x.com/a/b.html?v=1"), true);
  assert.equal(isHtmlPath("notes.md"), false);
  assert.equal(isHtmlPath("README"), false);
});

test("extractTitle pulls the first markdown H1", () => {
  assert.equal(extractTitle("# Hello  World\n\ntext"), "Hello World");
  assert.equal(extractTitle("intro\n\n#  Trailing  ###  \nmore"), "Trailing");
  assert.equal(extractTitle("## Subheading only\n\ntext"), undefined);
  assert.equal(extractTitle("no heading here"), undefined);
});

test("gatherMarkdownFromFile reads a file inside cwd and derives a title", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-md-"));
  await writeFile(join(dir, "doc.md"), "# My Notes\n\nbody text");
  const src = await gatherMarkdownFromFile({ kind: "file", path: "doc.md" }, dir);
  assert.equal(src.kind, "markdown");
  assert.equal(src.title, "My Notes");
  assert.equal(src.originKind, "file");
  assert.match(src.markdown, /body text/);
});

test("gatherMarkdownFromFile falls back to filename when no H1", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-md-"));
  await writeFile(join(dir, "plain.md"), "just paragraphs, no heading");
  const src = await gatherMarkdownFromFile({ kind: "file", path: "plain.md" }, dir);
  assert.equal(src.title, "plain.md");
});

test("gatherMarkdownFromFile converts an .html file when convertHtml is set", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-md-"));
  await writeFile(
    join(dir, "report.html"),
    "<h1>Report</h1><p>Hello <strong>world</strong>.</p><script>alert(1)</script>",
  );
  const src = await gatherMarkdownFromFile(
    { kind: "file", path: "report.html" },
    dir,
    { convertHtml: true },
  );
  assert.equal(src.kind, "markdown");
  assert.match(src.markdown, /^# Report/m);
  assert.match(src.markdown, /\*\*world\*\*/);
  assert.doesNotMatch(src.markdown, /alert/);
});

test("gatherMarkdownFromFile leaves a .md file verbatim even with convertHtml", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-md-"));
  await writeFile(join(dir, "doc.md"), "# My Notes\n\nbody text");
  const src = await gatherMarkdownFromFile({ kind: "file", path: "doc.md" }, dir, {
    convertHtml: true,
  });
  assert.equal(src.title, "My Notes");
  assert.match(src.markdown, /body text/);
});

test("gatherMarkdownFromFile rejects paths outside cwd", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-md-"));
  await assert.rejects(
    () => gatherMarkdownFromFile({ kind: "file", path: "../escape.md" }, dir),
    /inside the current working directory/,
  );
});

test("gatherMarkdownFromUrl converts a non-.md HTML URL to markdown", async () => {
  const { url, close } = await serve(
    "<h1>Page Title</h1><p>Hello <strong>world</strong>.</p><script>alert(1)</script>",
    "text/html",
  );
  try {
    const src = await gatherMarkdownFromUrl({ kind: "url", url });
    assert.equal(src.kind, "markdown");
    assert.equal(src.originKind, "url");
    assert.match(src.markdown, /^# Page Title/m);
    assert.match(src.markdown, /\*\*world\*\*/);
    assert.doesNotMatch(src.markdown, /alert/);
    assert.equal(src.title, "Page Title");
  } finally {
    await close();
  }
});

test("gatherMarkdownFromUrl fetches a .md URL raw without conversion", async () => {
  const raw = "# Raw Doc\n\nverbatim **markdown** body";
  const { url, close } = await serve(raw, "text/markdown");
  try {
    const src = await gatherMarkdownFromUrl({ kind: "url", url: `${url}/doc.md` });
    assert.equal(src.markdown, raw);
    assert.equal(src.title, "Raw Doc");
  } finally {
    await close();
  }
});

test("gatherMarkdownFromUrl forces conversion of a .md URL when convertHtml is set", async () => {
  const raw = "<h1>Forced</h1><p>was <em>html</em></p>";
  const { url, close } = await serve(raw, "text/markdown");
  try {
    const src = await gatherMarkdownFromUrl(
      { kind: "url", url: `${url}/doc.md` },
      undefined,
      { convertHtml: true },
    );
    assert.match(src.markdown, /^# Forced/m);
    assert.match(src.markdown, /_html_/);
  } finally {
    await close();
  }
});

test("isLocalUrl flags loopback, private, and link-local hosts", () => {
  assert.equal(isLocalUrl("http://localhost/x"), true);
  assert.equal(isLocalUrl("http://127.0.0.1:8080/"), true);
  assert.equal(isLocalUrl("http://10.0.0.5/"), true);
  assert.equal(isLocalUrl("http://192.168.1.1/"), true);
  assert.equal(isLocalUrl("http://172.16.4.9/"), true);
  assert.equal(isLocalUrl("http://169.254.169.254/latest/meta-data"), true);
  assert.equal(isLocalUrl("http://[::1]/"), true);
  assert.equal(isLocalUrl("http://[fe80::1]/"), true);
  assert.equal(isLocalUrl("http://api.example.com/"), false);
  assert.equal(isLocalUrl("http://8.8.8.8/"), false);
  assert.equal(isLocalUrl("not a url"), false);
});

test("gatherMarkdownFromUrl blocks a redirect into the private network", async () => {
  const { url, close } = await serveWith((_req, res) => {
    res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" });
    res.end();
  });
  try {
    await assert.rejects(
      () => gatherMarkdownFromUrl({ kind: "url", url }),
      /private\/local URL was blocked/,
    );
  } finally {
    await close();
  }
});

test("gatherMarkdownFromUrl rejects an oversized response", async () => {
  const { url, close } = await serveWith((_req, res) => {
    res.writeHead(200, {
      "content-type": "text/html",
      "content-length": String(11 * 1024 * 1024),
    });
    res.end("<h1>too big</h1>");
  });
  try {
    await assert.rejects(
      () => gatherMarkdownFromUrl({ kind: "url", url }),
      /too large/i,
    );
  } finally {
    await close();
  }
});

test("looksLikeHtml detects html by content-type and body sniff", () => {
  assert.equal(looksLikeHtml("text/html; charset=utf-8", "# md"), true);
  assert.equal(looksLikeHtml("text/markdown", "<!DOCTYPE html>\n<html>"), true);
  assert.equal(looksLikeHtml("", "  <html lang=\"en\">"), true);
  assert.equal(looksLikeHtml("text/markdown", "# Real Markdown\n\nbody"), false);
  assert.equal(looksLikeHtml("text/plain", "plain <html> mention mid-line"), false);
});

test("gatherMarkdownFromUrl falls back to conversion when a .md URL serves HTML", async () => {
  const { url, close } = await serve(
    "<!DOCTYPE html><html><body><h1>Rendered</h1><p>Hi <em>there</em>.</p></body></html>",
    "text/html",
  );
  try {
    const src = await gatherMarkdownFromUrl({ kind: "url", url: `${url}/README.md` });
    assert.match(src.markdown, /^# Rendered/m);
    assert.match(src.markdown, /_there_/);
    assert.doesNotMatch(src.markdown, /<h1>/);
    assert.equal(src.title, "Rendered");
  } finally {
    await close();
  }
});
