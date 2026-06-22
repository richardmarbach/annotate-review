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

// Pins the security invariants (DECISIONS.md §0.3) that markdown (§1) and folder
// (§2) modes inherit by reusing this server: loopback bind, random ephemeral
// port, one-time token gate, and the script-disabling artifact CSP. A future
// refactor must not silently weaken any of them.
test("server enforces loopback bind, random port, token gate, and artifact CSP", async () => {
  const server = await startHtmlReviewServer(source);
  const token = new URL(server.url).searchParams.get("t")!;
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    // 1. Loopback bind + advertised on 127.0.0.1 only.
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:/);
    // 2. Random ephemeral port (OS-assigned, never 0).
    assert.ok(server.port > 0 && server.port < 65536);
    // 3. One-time random token (32 hex chars from randomBytes(16)).
    assert.match(token, /^[0-9a-f]{32}$/);

    // 3b. Token gates every /api/* route.
    for (const route of ["/api/review", "/api/status"]) {
      const noToken = await fetch(`${origin}${route}`);
      assert.equal(noToken.status, 403, `${route} must require the token`);
      const wrongToken = await fetch(`${origin}${route}`, {
        headers: { "x-review-token": "deadbeef" },
      });
      assert.equal(wrongToken.status, 403, `${route} must reject a wrong token`);
    }

    // 4. Artifact served with a script-disabling CSP (object-src locked too).
    const art = await fetch(`${origin}/artifact`);
    const csp = art.headers.get("content-security-policy") ?? "";
    assert.match(csp, /script-src 'none'/);
    assert.match(csp, /object-src 'none'/);
  } finally {
    server.close();
  }
});
