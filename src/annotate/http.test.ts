import { strict as assert } from "node:assert";
import { createServer, type IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";
import { listenLoopback, makeReviewToken, readBody } from "./http.ts";

function fakeRequest(body: string): IncomingMessage {
  return Readable.from([Buffer.from(body, "utf8")]) as unknown as IncomingMessage;
}

test("makeReviewToken returns a unique 32-char hex token", () => {
  const a = makeReviewToken();
  const b = makeReviewToken();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
});

test("readBody resolves the request body as utf-8", async () => {
  const body = await readBody(fakeRequest("héllo"));
  assert.equal(body, "héllo");
});

test("readBody rejects payloads over the cap", async () => {
  await assert.rejects(() => readBody(fakeRequest("x".repeat(64)), 8), /payload too large/);
});

test("listenLoopback binds 127.0.0.1 and returns a token-bearing url", async () => {
  const server = createServer((_req, res) => res.end("ok"));
  const bound = await listenLoopback(server, "abc123", "test server");
  try {
    assert.match(bound.url, /^http:\/\/127\.0\.0\.1:\d+\/\?t=abc123$/);
    assert.equal(typeof bound.port, "number");
    assert.ok(bound.port > 0);
  } finally {
    server.close();
  }
});
