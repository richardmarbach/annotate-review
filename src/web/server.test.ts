import assert from "node:assert/strict";
import { test } from "node:test";
import { parseUnifiedDiff } from "../diff.ts";
import type { ReviewSource } from "../types.ts";
import { startReviewServer } from "./server.ts";

const source: ReviewSource = {
  kind: "local",
  title: "Uncommitted changes on main",
  url: undefined,
  diffText: "",
};

const parsed = parseUnifiedDiff(
  [
    "diff --git a/src/foo.ts b/src/foo.ts",
    "--- a/src/foo.ts",
    "+++ b/src/foo.ts",
    "@@ -1,2 +1,2 @@",
    " keep",
    "-old",
    "+new",
  ].join("\n"),
);

function tokenFromUrl(url: string): string {
  return new URL(url).searchParams.get("t")!;
}

test("serves the page and review payload, and resolves on submit", async () => {
  const server = await startReviewServer(source, parsed);
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const page = await fetch(`${origin}/?t=${token}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    const html = await page.text();
    assert.match(html, /annotate-review/);

    const review = await fetch(`${origin}/api/review`, {
      headers: { "x-review-token": token },
    });
    assert.equal(review.status, 200);
    const data = (await review.json()) as { source: { title: string }; files: unknown[] };
    assert.equal(data.source.title, "Uncommitted changes on main");
    assert.equal(data.files.length, 1);

    const submit = await fetch(`${origin}/api/submit`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        summary: "looks good",
        comments: [
          { file: "src/foo.ts", side: "new", line: 2, lineContent: "new", body: "rename" },
          { file: "src/foo.ts", side: "new", line: 1, endLine: 2, lineContent: "keep\nnew", body: "range note" },
          { file: "src/foo.ts", side: "new", line: 2, lineContent: "new", body: "   " }, // dropped
          { file: "x", body: 123 }, // dropped (bad body)
        ],
      }),
    });
    assert.equal(submit.status, 200);

    const result = await server.result;
    assert.ok(result);
    assert.equal(result!.summary, "looks good");
    assert.equal(result!.comments.length, 2);
    assert.equal(result!.comments[0].body, "rename");
    assert.equal(result!.comments[0].endLine, 2); // defaults to line
    const range = result!.comments[1];
    assert.equal(range.line, 1);
    assert.equal(range.endLine, 2);
    assert.equal(range.lineContent, "keep\nnew");
  } finally {
    server.close();
  }
});

test("submit captures labels, suggestions, and the approved flag", async () => {
  const server = await startReviewServer(source, parsed);
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    await fetch(`${origin}/api/submit`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        summary: "",
        approved: true,
        comments: [
          {
            file: "src/foo.ts",
            side: "new",
            line: 2,
            lineContent: "new",
            body: "tighten this",
            label: "suggestion",
            suggestion: "const value = next;",
          },
          {
            file: "src/foo.ts",
            side: "new",
            line: 1,
            lineContent: "keep",
            body: "bad label dropped",
            label: "not-a-real-label",
            suggestion: "   ",
          },
        ],
      }),
    });
    const result = await server.result;
    assert.ok(result);
    assert.equal(result!.approved, true);
    assert.equal(result!.comments.length, 2);
    assert.equal(result!.comments[0].label, "suggestion");
    assert.equal(result!.comments[0].suggestion, "const value = next;");
    assert.equal(result!.comments[1].label, undefined); // invalid label dropped
    assert.equal(result!.comments[1].suggestion, undefined); // blank suggestion dropped
  } finally {
    server.close();
  }
});

test("status reports open then closed", async () => {
  const server = await startReviewServer(source, parsed);
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const before = await (await fetch(`${origin}/api/status`, { headers: { "x-review-token": token } })).json();
    assert.deepEqual(before, { open: true });
    await fetch(`${origin}/api/cancel`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: "{}",
    });
    await server.result;
    const after = await (await fetch(`${origin}/api/status`, { headers: { "x-review-token": token } })).json();
    assert.deepEqual(after, { open: false });
  } finally {
    server.close();
  }
});

test("rejects api requests without the token", async () => {
  const server = await startReviewServer(source, parsed);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/review`);
    assert.equal(res.status, 403);
  } finally {
    server.close();
  }
});

test("cancel resolves with null", async () => {
  const server = await startReviewServer(source, parsed);
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    await fetch(`${origin}/api/cancel`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(await server.result, null);
  } finally {
    server.close();
  }
});

test("aborting the signal resolves with null", async () => {
  const controller = new AbortController();
  const server = await startReviewServer(source, parsed, controller.signal);
  try {
    controller.abort();
    assert.equal(await server.result, null);
  } finally {
    server.close();
  }
});

test("closing before a response resolves with null", async () => {
  const server = await startReviewServer(source, parsed);
  server.close();
  assert.equal(await server.result, null);
});
