import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { buildFolderIndex } from "./source.ts";
import type { FileIndex } from "./types.ts";
import { renderFolderBrowserPage } from "./page.ts";

/**
 * Execute the page's embedded client script in a controlled sandbox (a fake DOM
 * + fetch we fully own — no mock library) so the real `render()` grouping logic
 * runs against a fixture index, and return the `#app` element's final innerHTML.
 */
async function renderClient(index: FileIndex): Promise<string> {
  const html = renderFolderBrowserPage("tok");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "page must embed a client script");

  const app = { innerHTML: "" };
  const clientIndex = {
    root: index.root,
    entries: index.entries.map((e) => ({ relPath: e.relPath, kind: e.kind, dir: e.dir, name: e.name, size: e.size })),
    groups: index.groups.map((g) => ({
      dir: g.dir,
      files: g.files.map((e) => ({ relPath: e.relPath, kind: e.kind, dir: e.dir, name: e.name, size: e.size })),
    })),
  };
  const sandbox = {
    document: {
      getElementById: (id: string) => (id === "app" ? app : { innerHTML: "" }),
    },
    fetch: (path: string) =>
      Promise.resolve({
        json: () => Promise.resolve(path === "/api/index" ? clientIndex : {}),
      }),
    location: { href: "" },
    console,
  };
  runInNewContext(script as string, sandbox);
  await new Promise((r) => setTimeout(r, 10));
  return app.innerHTML;
}

async function makeFixtureTree(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "folder-page-"));
  await writeFile(join(root, "guide.md"), "# Guide\n");
  await mkdir(join(root, "api"), { recursive: true });
  await writeFile(join(root, "api", "reference.md"), "# Reference\n");
  await writeFile(join(root, "api", "legacy.html"), "<h1>legacy</h1>");
  return root;
}

test("renders the folder browser page embedding the token", () => {
  const html = renderFolderBrowserPage("abc123");
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /const TOKEN = "abc123"/);
  // Fetches the file index behind the one-time token.
  assert.match(html, /\/api\/index/);
});

test("renders folder-grouped collapsible tree with counts and file-type pills", () => {
  const html = renderFolderBrowserPage("tok");
  // Collapsible folder headers with a per-folder count.
  assert.match(html, /toggleFolder/);
  assert.match(html, /class="pill fcount"/);
  // File-type pills: md / html.
  assert.match(html, /class="kind '\+esc\(f\.kind\)/);
  assert.ok(html.includes('f.kind==="markdown"?"md":"html"'));
});

test("renders an empty-state prompt to pick a file (right pane)", () => {
  const html = renderFolderBrowserPage("tok");
  assert.match(html, /Pick a file to annotate/);
});

test("reuses the dark theme palette from the html annotate page", () => {
  const html = renderFolderBrowserPage("tok");
  assert.match(html, /--bg: #0d1117/);
  assert.match(html, /--accent: #58a6ff/);
});

test("grouped rendering for a small fixture tree: folders, counts, files, kind pills", async () => {
  const root = await makeFixtureTree();
  const index = await buildFolderIndex(root, root);
  const out = await renderClient(index);

  // Root-group header first, then the `api` folder header.
  const rootHead = out.indexOf("(root)");
  const apiHead = out.indexOf('<span class="fname">api</span>');
  assert.ok(rootHead >= 0, "root folder header rendered");
  assert.ok(apiHead >= 0, "api folder header rendered");
  assert.ok(rootHead < apiHead, "root group renders before the api group");

  // Per-folder counts: root has 1 file, api has 2.
  assert.match(out, /<span class="fname">api<\/span><span class="pill fcount">2<\/span>/);

  // Files appear with their basenames.
  assert.match(out, /<span class="filename">guide\.md<\/span>/);
  assert.match(out, /<span class="filename">reference\.md<\/span>/);
  assert.match(out, /<span class="filename">legacy\.html<\/span>/);

  // Kind pills: markdown → "md", html → "html".
  assert.match(out, /<span class="kind markdown">md<\/span>/);
  assert.match(out, /<span class="kind html">html<\/span>/);

  // Within the api group, files are sorted alphabetically: legacy.html before reference.md.
  assert.ok(
    out.indexOf("legacy.html") < out.indexOf("reference.md"),
    "files within a folder are sorted alphabetically",
  );

  // Header shows the total file count.
  assert.match(out, /class="badge">3 files<\/span>/);
});

test("escapes < so an embedded token cannot break out of the script", () => {
  const html = renderFolderBrowserPage('a"b</script>');
  assert.doesNotMatch(html, /const TOKEN = [^\n]*<\/script>/);
  assert.match(html, /\\u003c\/script>/);
});
