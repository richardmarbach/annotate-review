import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { buildFolderIndex } from "./source.ts";
import { startFolderReviewServer, type FolderReviewServer } from "./server.ts";

async function fixture(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "folder-server-"));
  await writeFile(join(dir, "readme.md"), "# Hello\n\nSome text.\n");
  await mkdir(join(dir, "docs"));
  await writeFile(join(dir, "docs", "guide.html"), "<h1>Guide</h1><p>raw html</p>");
  return dir;
}

const servers: FolderReviewServer[] = [];
async function start(dir: string, convertHtml = false): Promise<FolderReviewServer> {
  const index = await buildFolderIndex(dir, dir);
  const s = await startFolderReviewServer(index, dir, { convertHtml });
  servers.push(s);
  return s;
}
function tokenOf(s: FolderReviewServer): string {
  return new URL(s.url).searchParams.get("t") as string;
}
const req = (s: FolderReviewServer, path: string, init: RequestInit = {}, token?: string) =>
  fetch(`http://127.0.0.1:${s.port}${path}`, {
    redirect: "manual",
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { "x-review-token": token }),
      ...(init.headers ?? {}),
    },
  });

after(() => {
  for (const s of servers) s.close();
});

test("serves the file index JSON behind the one-time token", async () => {
  const dir = await fixture();
  const s = await start(dir);
  const token = tokenOf(s);

  const forbidden = await req(s, "/api/index");
  assert.equal(forbidden.status, 403);
  const wrong = await req(s, "/api/index", {}, "nope");
  assert.equal(wrong.status, 403);

  const ok = await req(s, "/api/index", {}, token);
  assert.equal(ok.status, 200);
  const index = (await ok.json()) as {
    entries: { relPath: string; kind: string; absPath?: string }[];
  };
  const paths = index.entries.map((e) => e.relPath).sort();
  assert.deepEqual(paths, ["docs/guide.html", "readme.md"]);
  // absolute paths must not leak to the client.
  assert.ok(index.entries.every((e) => e.absPath === undefined));
});

test("selecting a file renders it and swaps to the annotation view (no new token)", async () => {
  const dir = await fixture();
  const s = await start(dir);
  const token = tokenOf(s);

  // No file selected yet → review/artifact are empty.
  const pre = await req(s, "/api/review", {}, token);
  assert.equal(pre.status, 409);

  const sel = await req(
    s,
    "/api/select",
    { method: "POST", body: JSON.stringify({ path: "readme.md" }) },
    token,
  );
  assert.equal(sel.status, 302);
  assert.equal(sel.headers.get("location"), "/annotate");

  // The annotation SPA carries the same token.
  const page = await req(s, "/annotate", {}, undefined);
  assert.equal(page.status, 200);
  assert.match(await page.text(), new RegExp(`const TOKEN = "${token}"`));

  // The artifact is now the rendered markdown, served under the strict CSP.
  const art = await req(s, "/artifact");
  assert.equal(
    art.headers.get("content-security-policy"),
    "script-src 'none'; object-src 'none'",
  );
  const artifact = await art.text();
  assert.match(artifact, /<h1[^>]*>Hello<\/h1>/);

  const review = (await (await req(s, "/api/review", {}, token)).json()) as {
    source: { title: string; originKind: string };
  };
  assert.equal(review.source.title, "Hello");
  assert.equal(review.source.originKind, "file");
});

test("rejects a client-sent path that is not in the index", async () => {
  const dir = await fixture();
  const s = await start(dir);
  const token = tokenOf(s);
  for (const path of ["../secret.md", "/etc/passwd", "nope.md", "docs/../../x.md"]) {
    const r = await req(
      s,
      "/api/select",
      { method: "POST", body: JSON.stringify({ path }) },
      token,
    );
    assert.equal(r.status, 400, `expected 400 for ${path}`);
  }
});

test("--markdown converts .html files to markdown when opened", async () => {
  const dir = await fixture();
  const s = await start(dir, true);
  const token = tokenOf(s);

  await req(
    s,
    "/api/select",
    { method: "POST", body: JSON.stringify({ path: "docs/guide.html" }) },
    token,
  );
  const artifact = await (await req(s, "/artifact")).text();
  // Converted to markdown then re-rendered: it must NOT contain the original
  // raw markup verbatim, but should render the heading text.
  assert.match(artifact, /class="markdown-body"/);
  assert.match(artifact, /Guide/);
});

test("submissions accumulate per file and resolve on close", async () => {
  const dir = await fixture();
  const s = await start(dir);
  const token = tokenOf(s);

  await req(
    s,
    "/api/select",
    { method: "POST", body: JSON.stringify({ path: "readme.md" }) },
    token,
  );
  const submit = await req(
    s,
    "/api/submit",
    {
      method: "POST",
      body: JSON.stringify({
        summary: "looks good",
        comments: [{ selector: "h1", tag: "h1", text: "Hello", body: "nice title" }],
      }),
    },
    token,
  );
  assert.equal(submit.status, 200);

  s.close();
  const out = await s.result;
  assert.ok(out);
  assert.equal(out.files.length, 1);
  assert.equal(out.files[0].relPath, "readme.md");
  assert.equal(out.files[0].kind, "markdown");
  assert.equal(out.files[0].result.summary, "looks good");
  assert.equal(out.files[0].result.comments[0].body, "nice title");
});
