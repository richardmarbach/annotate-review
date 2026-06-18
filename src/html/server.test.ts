import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeHtmlComments, startHtmlReviewServer } from "./server.ts";
import type { HtmlSource } from "./types.ts";

const source: HtmlSource = {
  kind: "html",
  title: "Report",
  origin: "/tmp/report.html",
  originKind: "file",
  html: "<title>Report</title><h1 id='top'>Hello</h1>",
};

test("sanitizeHtmlComments drops invalid entries and trims bodies", () => {
  const out = sanitizeHtmlComments([
    { selector: "h1", tag: "h1", text: "Hello", body: "  fix this  " },
    { selector: "p", body: "" },
    { tag: "p", body: "no selector" },
    "nope",
    { selector: "div", body: "ok" },
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { selector: "h1", tag: "h1", text: "Hello", body: "fix this" });
  assert.deepEqual(out[1], { selector: "div", tag: "element", text: "", body: "ok" });
});

async function getJson(url: string, token: string) {
  const res = await fetch(url, { headers: { "x-review-token": token } });
  return { status: res.status, body: await res.json() };
}

test("server serves the artifact, app, and gates the api by token", async () => {
  const server = await startHtmlReviewServer(source);
  const token = new URL(server.url).searchParams.get("t")!;
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    // Artifact served raw (no token), with a script-disabling CSP.
    const art = await fetch(`${origin}/artifact`);
    assert.equal(art.status, 200);
    assert.match(await art.text(), /Hello/);
    assert.match(art.headers.get("content-security-policy") ?? "", /script-src 'none'/);

    // SPA on the root path.
    const app = await fetch(origin + "/");
    assert.match(await app.text(), /annotate-html/);

    // API forbidden without the token.
    const forbidden = await fetch(`${origin}/api/review`);
    assert.equal(forbidden.status, 403);

    // API ok with the token.
    const review = await getJson(`${origin}/api/review`, token);
    assert.equal(review.status, 200);
    assert.equal((review.body as { source: { title: string } }).source.title, "Report");
  } finally {
    server.close();
  }
});

test("submitting resolves the result with sanitized comments", async () => {
  const server = await startHtmlReviewServer(source);
  const token = new URL(server.url).searchParams.get("t")!;
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/submit`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        summary: "looks good",
        comments: [{ selector: "h1", tag: "h1", text: "Hello", body: "tweak" }],
      }),
    });
    assert.equal(res.status, 200);
    const result = await server.result;
    assert.ok(result);
    assert.equal(result!.summary, "looks good");
    assert.equal(result!.comments.length, 1);
    assert.equal(result!.comments[0].body, "tweak");
  } finally {
    server.close();
  }
});

test("cancel resolves the result with null", async () => {
  const server = await startHtmlReviewServer(source);
  const token = new URL(server.url).searchParams.get("t")!;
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
