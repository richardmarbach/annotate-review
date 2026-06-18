import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTarget } from "./sources.ts";

test("empty argument is a local review", () => {
  assert.deepEqual(parseTarget(""), { kind: "local" });
  assert.deepEqual(parseTarget("   "), { kind: "local" });
});

test("parses a github pull request url", () => {
  const t = parseTarget("https://github.com/owner/repo/pull/42");
  assert.ok(!("error" in t));
  assert.equal(t.kind, "github");
});

test("parses a gitlab merge request url including self-hosted hosts and nested groups", () => {
  const t = parseTarget("https://gitlab.example.com/group/sub/project/-/merge_requests/7");
  assert.ok(!("error" in t));
  assert.ok(t.kind === "gitlab");
  if (t.kind === "gitlab") {
    assert.equal(t.host, "gitlab.example.com");
    assert.equal(t.projectPath, "group/sub/project");
    assert.equal(t.iid, "7");
  }
});

test("rejects unknown urls", () => {
  const t = parseTarget("https://example.com/foo/bar");
  assert.ok("error" in t);
});

test("rejects non-url junk", () => {
  const t = parseTarget("not-a-url");
  assert.ok("error" in t);
});
