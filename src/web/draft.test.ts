import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { contentHash, deleteDraft, getDraftDir, loadDraft, saveDraft } from "./draft.ts";

function uniqueKey(): string {
  return contentHash(`draft-test-${process.pid}-${Math.random()}-${Date.now()}`);
}

test("draft store: save then load round-trips the data", () => {
  const key = uniqueKey();
  const data = { summary: "wip notes", comments: [["c1", { file: "src/foo.ts", body: "x" }]] };
  try {
    saveDraft(key, data);
    assert.deepEqual(loadDraft(key), data);
  } finally {
    deleteDraft(key);
  }
});

test("draft store: loadDraft returns null when absent", () => {
  assert.equal(loadDraft(uniqueKey()), null);
});

test("draft store: deleteDraft removes the file so a later load is clean", () => {
  const key = uniqueKey();
  saveDraft(key, { summary: "to be cleared" });
  const path = join(getDraftDir(), `${key}.json`);
  assert.equal(existsSync(path), true);

  deleteDraft(key);
  assert.equal(existsSync(path), false);
  assert.equal(loadDraft(key), null);

  // Deleting an already-gone draft is a no-op (no throw).
  assert.doesNotThrow(() => deleteDraft(key));
});

test("draft store: saving the same key overwrites the prior draft", () => {
  const key = uniqueKey();
  try {
    saveDraft(key, { summary: "first" });
    saveDraft(key, { summary: "second" });
    assert.deepEqual(loadDraft(key), { summary: "second" });
  } finally {
    deleteDraft(key);
  }
});

test("draft store: contentHash is stable and content-derived", () => {
  assert.equal(contentHash("same-input"), contentHash("same-input"));
  assert.notEqual(contentHash("a"), contentHash("b"));
  // Truncated SHA-256 → 16 hex chars.
  assert.match(contentHash("anything"), /^[0-9a-f]{16}$/);
});
