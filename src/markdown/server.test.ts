import assert from "node:assert/strict";
import { test } from "node:test";
import { startMarkdownReviewServer } from "./server.ts";
import type { MarkdownSource } from "./types.ts";

const source: MarkdownSource = {
  kind: "markdown",
  title: "Guide",
  origin: "/tmp/guide.md",
  originKind: "file",
  markdown: "# Guide\n\nSome **bold** text and a `code` span.\n",
};

test("markdown server renders the artifact and inherits the html server", async () => {
  const server = await startMarkdownReviewServer(source);
  const token = new URL(server.url).searchParams.get("t")!;
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    // Loopback bind + random port + one-time token (inherited invariants).
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:/);
    assert.ok(server.port > 0 && server.port < 65536);
    assert.match(token, /^[0-9a-f]{32}$/);

    // Artifact is the rendered markdown, under the script-disabling CSP.
    const art = await fetch(`${origin}/artifact`);
    assert.equal(art.status, 200);
    const html = await art.text();
    assert.match(html, /<h1[^>]*>Guide<\/h1>/);
    assert.match(html, /<strong>bold<\/strong>/);
    assert.match(art.headers.get("content-security-policy") ?? "", /script-src 'none'/);

    // The review metadata reports the markdown source title/origin.
    const review = await fetch(`${origin}/api/review`, { headers: { "x-review-token": token } });
    const body = (await review.json()) as { source: { title: string; originKind: string } };
    assert.equal(body.source.title, "Guide");
    assert.equal(body.source.originKind, "file");
  } finally {
    server.close();
  }
});

// Mirrors the html server smoke test (src/html/server.test.ts): the markdown
// server delegates to startHtmlReviewServer, so it must inherit the same
// security invariants (DECISIONS.md §0.3) — token gate on every /api/* route,
// the script/object-disabling artifact CSP, and one-time close semantics.
test("markdown server gates the api by token, locks the artifact CSP, and closes once", async () => {
  const server = await startMarkdownReviewServer(source);
  const token = new URL(server.url).searchParams.get("t")!;
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    // Token gate: every /api/* route rejects a missing or wrong token.
    for (const route of ["/api/review", "/api/status"]) {
      const noToken = await fetch(`${origin}${route}`);
      assert.equal(noToken.status, 403, `${route} must require the token`);
      const wrongToken = await fetch(`${origin}${route}`, {
        headers: { "x-review-token": "deadbeef" },
      });
      assert.equal(wrongToken.status, 403, `${route} must reject a wrong token`);
    }

    // Artifact CSP locks both script-src and object-src.
    const art = await fetch(`${origin}/artifact`);
    const csp = art.headers.get("content-security-policy") ?? "";
    assert.match(csp, /script-src 'none'/);
    assert.match(csp, /object-src 'none'/);

    // Status is open before any submission.
    const before = await fetch(`${origin}/api/status`, { headers: { "x-review-token": token } });
    assert.deepEqual(await before.json(), { open: true });

    // First submit settles the result.
    await fetch(`${origin}/api/submit`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ summary: "first", comments: [] }),
    });
    const result = await server.result;
    assert.equal(result!.summary, "first");

    // One-time close: status flips to closed and a second submit/cancel is a no-op.
    const after = await fetch(`${origin}/api/status`, { headers: { "x-review-token": token } });
    assert.deepEqual(await after.json(), { open: false });
    await fetch(`${origin}/api/submit`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ summary: "second", comments: [] }),
    });
    await fetch(`${origin}/api/cancel`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal((await server.result)!.summary, "first");
  } finally {
    server.close();
  }
});

test("submitting against the markdown server resolves annotations", async () => {
  const server = await startMarkdownReviewServer(source);
  const token = new URL(server.url).searchParams.get("t")!;
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/submit`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        summary: "tighten the intro",
        comments: [{ selector: "h1", tag: "h1", text: "Guide", body: "rename" }],
      }),
    });
    assert.equal(res.status, 200);
    const result = await server.result;
    assert.ok(result);
    assert.equal(result!.summary, "tighten the intro");
    assert.equal(result!.comments.length, 1);
    assert.equal(result!.comments[0].body, "rename");
  } finally {
    server.close();
  }
});
