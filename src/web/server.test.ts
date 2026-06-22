import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseUnifiedDiff } from "../diff.ts";
import type { ReviewSource } from "../types.ts";
import {
  gatherLocalDiff,
  listGitCommitsAndBranches,
  readFileContent,
  readFileImage,
  stageFile,
  type Exec,
} from "../sources.ts";
import { startReviewServer, type DiffProvider } from "./server.ts";

const pexec = promisify(execFile);
const realExec: Exec = async (command, args) => {
  try {
    const r = await pexec(command, args, { maxBuffer: 10 * 1024 * 1024 });
    return { stdout: r.stdout, stderr: r.stderr, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", code: e.code ?? 1 };
  }
};
async function rgit(cwd: string, ...args: string[]): Promise<string> {
  return (await realExec("git", ["-C", cwd, ...args])).stdout.trim();
}
async function makeLocalProvider(dir: string): Promise<DiffProvider> {
  const src = await gatherLocalDiff(realExec, dir, { diffType: "uncommitted" });
  return {
    kind: "local",
    source: src,
    current: parseUnifiedDiff(src.diffText),
    rediff: async (opts) => {
      const s = await gatherLocalDiff(realExec, dir, opts);
      return { source: s, parsed: parseUnifiedDiff(s.diffText) };
    },
    gitInfo: () => listGitCommitsAndBranches(realExec, dir),
    fileContent: (opts, p, side) => readFileContent(realExec, dir, opts, p, side),
    fileImage: (opts, p, side) => readFileImage(dir, opts, p, side),
    stage: (p, staged) => stageFile(realExec, dir, p, staged),
  };
}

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

function makeProvider(rediff?: DiffProvider["rediff"]): DiffProvider {
  return { kind: source.kind, source, current: parsed, rediff };
}

test("serves the page and review payload, and resolves on submit", async () => {
  const server = await startReviewServer(makeProvider());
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

test("submit captures the viewed file list", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    await fetch(`${origin}/api/submit`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        summary: "",
        comments: [],
        approved: true,
        viewed: ["src/foo.ts", "src/bar.ts", "", 42],
      }),
    });
    const result = await server.result;
    assert.ok(result);
    assert.deepEqual(result!.viewed, ["src/foo.ts", "src/bar.ts"]); // blanks/non-strings dropped
  } finally {
    server.close();
  }
});

test("draft endpoint round-trips and is cleared after submit", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  const hdr = { "x-review-token": token, "content-type": "application/json" };
  try {
    // Clear any draft left over from a prior crashed run, then expect none.
    await fetch(`${origin}/api/draft`, { method: "DELETE", headers: { "x-review-token": token } });
    const empty = await fetch(`${origin}/api/draft`, { headers: { "x-review-token": token } });
    assert.equal(empty.status, 404);
    assert.deepEqual(await empty.json(), { found: false });

    // Save a draft.
    const draft = { summary: "wip notes", comments: [["c1", { file: "src/foo.ts", body: "x" }]] };
    const saved = await fetch(`${origin}/api/draft`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify(draft),
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { ok: true });

    // Reload restores it verbatim.
    const loaded = await fetch(`${origin}/api/draft`, { headers: { "x-review-token": token } });
    assert.equal(loaded.status, 200);
    assert.deepEqual(await loaded.json(), draft);

    // Submitting clears the draft.
    await fetch(`${origin}/api/submit`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ summary: "", comments: [], approved: false, viewed: [] }),
    });
    await server.result;
    const afterSubmit = await fetch(`${origin}/api/draft`, {
      headers: { "x-review-token": token },
    });
    assert.equal(afterSubmit.status, 404);
  } finally {
    server.close();
  }
});

test("draft endpoint DELETE removes a saved draft", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  const hdr = { "x-review-token": token, "content-type": "application/json" };
  try {
    await fetch(`${origin}/api/draft`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ summary: "to be deleted", comments: [] }),
    });
    const del = await fetch(`${origin}/api/draft`, {
      method: "DELETE",
      headers: { "x-review-token": token },
    });
    assert.equal(del.status, 200);
    assert.deepEqual(await del.json(), { ok: true });
    const gone = await fetch(`${origin}/api/draft`, { headers: { "x-review-token": token } });
    assert.equal(gone.status, 404);
  } finally {
    server.close();
  }
});

test("submit captures labels, suggestions, and the approved flag", async () => {
  const server = await startReviewServer(makeProvider());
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
  const server = await startReviewServer(makeProvider());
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
  const server = await startReviewServer(makeProvider());
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/review`);
    assert.equal(res.status, 403);
  } finally {
    server.close();
  }
});

test("cancel resolves with null", async () => {
  const server = await startReviewServer(makeProvider());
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
  const server = await startReviewServer(makeProvider(), controller.signal);
  try {
    controller.abort();
    assert.equal(await server.result, null);
  } finally {
    server.close();
  }
});

test("closing before a response resolves with null", async () => {
  const server = await startReviewServer(makeProvider());
  server.close();
  assert.equal(await server.result, null);
});

test("accepts a provider with a rediff fn and still serves the review payload", async () => {
  const rediff: DiffProvider["rediff"] = async () => ({ source, parsed });
  const server = await startReviewServer(makeProvider(rediff));
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const review = await fetch(`${origin}/api/review`, {
      headers: { "x-review-token": token },
    });
    assert.equal(review.status, 200);
    const data = (await review.json()) as {
      source: { title: string };
      files: unknown[];
      capabilities: { rediff: boolean };
    };
    assert.equal(data.source.title, "Uncommitted changes on main");
    assert.equal(data.files.length, 1);
    assert.equal(data.capabilities.rediff, true);
  } finally {
    server.close();
  }
});

test("reports rediff capability false for read-only (PR/MR) sources", async () => {
  const prSource: ReviewSource = { ...source, kind: "github", url: "https://github.com/x/y/pull/1" };
  const server = await startReviewServer({ kind: "github", source: prSource, current: parsed });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const review = await fetch(`${origin}/api/review`, {
      headers: { "x-review-token": token },
    });
    const data = (await review.json()) as {
      capabilities: { rediff: boolean };
      gitContext: unknown;
      files: unknown[];
    };
    assert.equal(data.capabilities.rediff, false);
    assert.equal(data.gitContext, null);
    assert.equal(data.files.length, 1);
  } finally {
    server.close();
  }
});

test("diff/switch returns 409 for PR/MR sources (no rediff)", async () => {
  const prSource: ReviewSource = { ...source, kind: "github", url: "https://github.com/x/y/pull/1" };
  const server = await startReviewServer({ kind: "github", source: prSource, current: parsed });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/diff/switch`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ diffType: "staged" }),
    });
    assert.equal(res.status, 409);
    const data = (await res.json()) as { error: string };
    assert.match(data.error, /local git/i);
  } finally {
    server.close();
  }
});

test("pr-list returns 409 when the provider has no prList (local source)", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/pr-list`, { headers: { "x-review-token": token } });
    assert.equal(res.status, 409);
    const data = (await res.json()) as { error: string };
    assert.match(data.error, /GitHub PR \/ GitLab MR/);
  } finally {
    server.close();
  }
});

test("pr-list returns the provider's PRs and caches the result", async () => {
  const prSource: ReviewSource = { ...source, kind: "github", url: "https://github.com/x/y/pull/1" };
  let calls = 0;
  const prList = async () => {
    calls++;
    return [
      {
        number: 42,
        title: "Add thing",
        author: "alice",
        baseRefName: "main",
        headRefName: "feature/work",
        url: "https://github.com/x/y/pull/42",
      },
    ];
  };
  const server = await startReviewServer({
    kind: "github",
    source: prSource,
    current: parsed,
    prList,
  });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const r1 = await fetch(`${origin}/api/pr-list`, { headers: { "x-review-token": token } });
    assert.equal(r1.status, 200);
    const d1 = (await r1.json()) as { prs: { number: number; url: string }[] };
    assert.equal(d1.prs.length, 1);
    assert.equal(d1.prs[0].number, 42);
    // Second call within the 30s window is served from cache.
    const r2 = await fetch(`${origin}/api/pr-list`, { headers: { "x-review-token": token } });
    assert.equal(r2.status, 200);
    assert.equal(calls, 1);
  } finally {
    server.close();
  }
});

test("pr-switch returns 409 when the provider has no prSwitch (local source)", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/pr-switch`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ number: 2 }),
    });
    assert.equal(res.status, 409);
    const data = (await res.json()) as { error: string };
    assert.match(data.error, /GitHub PR \/ GitLab MR/);
  } finally {
    server.close();
  }
});

test("pr-switch with no url/number returns 400 and does not call prSwitch", async () => {
  let calls = 0;
  const prSource: ReviewSource = { ...source, kind: "github", url: "https://github.com/x/y/pull/1" };
  const server = await startReviewServer({
    kind: "github",
    source: prSource,
    current: parsed,
    prSwitch: async () => {
      calls++;
      return { source: prSource, parsed };
    },
  });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/pr-switch`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
    assert.equal(calls, 0);
  } finally {
    server.close();
  }
});

test("pr-switch re-fetches the PR and returns the refreshed review payload", async () => {
  const pr1: ReviewSource = { ...source, kind: "github", title: "PR #1", url: "https://github.com/x/y/pull/1" };
  const pr2Diff = parseUnifiedDiff(
    [
      "diff --git a/other.ts b/other.ts",
      "--- a/other.ts",
      "+++ b/other.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    ].join("\n"),
  );
  let received: { url?: string; number?: number } | undefined;
  const server = await startReviewServer({
    kind: "github",
    source: pr1,
    current: parsed,
    prSwitch: async (ref) => {
      received = ref;
      return {
        source: { ...pr1, title: "PR #42", url: "https://github.com/x/y/pull/42" },
        parsed: pr2Diff,
      };
    },
  });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/pr-switch`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ number: 42 }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      ok: boolean;
      source: { title: string; url: string };
      files: { path: string }[];
    };
    assert.equal(data.ok, true);
    assert.deepEqual(received, { number: 42 });
    assert.equal(data.source.title, "PR #42");
    assert.equal(data.source.url, "https://github.com/x/y/pull/42");
    assert.deepEqual(
      data.files.map((f) => f.path),
      ["other.ts"],
    );
    // The /api/review payload now reflects the switched PR.
    const review = await fetch(`${origin}/api/review`, { headers: { "x-review-token": token } });
    const rdata = (await review.json()) as { source: { title: string } };
    assert.equal(rdata.source.title, "PR #42");
  } finally {
    server.close();
  }
});

test("pr-switch surfaces a same-project guard error as 400", async () => {
  const prSource: ReviewSource = { ...source, kind: "github", url: "https://github.com/x/y/pull/1" };
  const server = await startReviewServer({
    kind: "github",
    source: prSource,
    current: parsed,
    prSwitch: async () => {
      throw new Error("Cannot switch to a PR in a different repository.");
    },
  });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/pr-switch`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ url: "https://github.com/other/repo/pull/3" }),
    });
    assert.equal(res.status, 400);
    const data = (await res.json()) as { error: string };
    assert.match(data.error, /different repository/);
  } finally {
    server.close();
  }
});

test("diff/switch rejects an unknown diffType with 400 and does not call rediff", async () => {
  let calls = 0;
  const rediff: DiffProvider["rediff"] = async () => {
    calls++;
    return { source, parsed };
  };
  const server = await startReviewServer(makeProvider(rediff));
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/diff/switch`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ diffType: "not-a-type" }),
    });
    assert.equal(res.status, 400);
    const data = (await res.json()) as { error: string };
    assert.match(data.error, /Unknown diffType/);
    assert.equal(calls, 0);
  } finally {
    server.close();
  }
});

test("diff/switch re-runs rediff and returns the new source, files, and gitContext", async () => {
  const stagedSource: ReviewSource = {
    kind: "local",
    title: "Staged changes on main",
    diffText: "",
    git: { diffType: "staged", branchName: "main", defaultBranch: "main" },
  };
  const stagedParsed = parseUnifiedDiff(
    [
      "diff --git a/src/bar.ts b/src/bar.ts",
      "--- a/src/bar.ts",
      "+++ b/src/bar.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    ].join("\n"),
  );
  const localSource: ReviewSource = {
    ...source,
    git: { diffType: "uncommitted", branchName: "main", defaultBranch: "main" },
  };
  const rediff: DiffProvider["rediff"] = async (opts) => {
    if (opts.diffType === "staged") return { source: stagedSource, parsed: stagedParsed };
    return { source: localSource, parsed };
  };
  const server = await startReviewServer({ kind: "local", source: localSource, current: parsed, rediff });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/diff/switch`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ diffType: "staged" }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      source: { title: string };
      files: { path: string }[];
      gitContext: { diffType: string };
    };
    assert.equal(data.source.title, "Staged changes on main");
    assert.deepEqual(data.files.map((f) => f.path), ["src/bar.ts"]);
    assert.equal(data.gitContext.diffType, "staged");

    // A subsequent /api/review reflects the switched diff.
    const review = await fetch(`${origin}/api/review`, { headers: { "x-review-token": token } });
    const rdata = (await review.json()) as { source: { title: string } };
    assert.equal(rdata.source.title, "Staged changes on main");
  } finally {
    server.close();
  }
});

async function gitContextFor(git: ReviewSource["git"]): Promise<Record<string, unknown>> {
  const s: ReviewSource = { ...source, git };
  const server = await startReviewServer({
    kind: "local",
    source: s,
    current: parsed,
    rediff: async () => ({ source: s, parsed }),
  });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const review = await fetch(`${origin}/api/review`, { headers: { "x-review-token": token } });
    const data = (await review.json()) as { gitContext: Record<string, unknown> };
    return data.gitContext;
  } finally {
    server.close();
  }
}

test("gitContext reflects hideWhitespace state", async () => {
  const off = await gitContextFor({ diffType: "uncommitted", branchName: "main", defaultBranch: "main" });
  assert.equal(off.hideWhitespace, false);
  const on = await gitContextFor({
    diffType: "uncommitted",
    branchName: "main",
    defaultBranch: "main",
    hideWhitespace: true,
  });
  assert.equal(on.hideWhitespace, true);
});

test("hides branch from availableDiffTypes on the default branch", async () => {
  const gc = await gitContextFor({ diffType: "uncommitted", branchName: "main", defaultBranch: "main" });
  assert.deepEqual(gc.availableDiffTypes, ["uncommitted", "staged", "unstaged", "last-commit"]);
});

test("hides branch when no default branch is resolvable", async () => {
  const gc = await gitContextFor({ diffType: "uncommitted", branchName: "main", defaultBranch: undefined });
  assert.deepEqual(gc.availableDiffTypes, ["uncommitted", "staged", "unstaged", "last-commit"]);
});

test("shows branch off the default branch", async () => {
  const gc = await gitContextFor({ diffType: "uncommitted", branchName: "feature", defaultBranch: "main" });
  assert.ok((gc.availableDiffTypes as string[]).includes("branch"));
});

test("keeps branch available when it is the active diff type even on default branch", async () => {
  const gc = await gitContextFor({ diffType: "branch", base: "abc123", branchName: "main", defaultBranch: "main" });
  assert.ok((gc.availableDiffTypes as string[]).includes("branch"));
});

test("includes a gitContext blob for local sources with rediff", async () => {
  const localSource: ReviewSource = {
    ...source,
    git: {
      diffType: "branch",
      base: "main",
      branchName: "feature",
      defaultBranch: "main",
      hideWhitespace: true,
    },
  };
  const rediff: DiffProvider["rediff"] = async () => ({ source: localSource, parsed });
  const server = await startReviewServer({
    kind: "local",
    source: localSource,
    current: parsed,
    rediff,
  });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const review = await fetch(`${origin}/api/review`, {
      headers: { "x-review-token": token },
    });
    const data = (await review.json()) as { gitContext: Record<string, unknown> };
    assert.deepEqual(data.gitContext, {
      branchName: "feature",
      defaultBranch: "main",
      isRepo: true,
      diffType: "branch",
      base: "main",
      hideWhitespace: true,
      availableDiffTypes: ["uncommitted", "staged", "unstaged", "last-commit", "branch"],
    });
  } finally {
    server.close();
  }
});

test("git/commits returns the expected shape (real git, end to end)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "a.txt"), "one\n");
    await rgit(dir, "add", "a.txt");
    await rgit(dir, "commit", "-qm", "first commit");
    await rgit(dir, "branch", "feature");

    const server = await startReviewServer(await makeLocalProvider(dir));
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const res = await fetch(`${origin}/api/git/commits`, { headers: { "x-review-token": token } });
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        commits: { hash: string; shortHash: string; subject: string; author: string; date: string }[];
        branches: string[];
      };
      assert.equal(data.commits.length, 1);
      const c = data.commits[0];
      assert.match(c.hash, /^[0-9a-f]{40}$/);
      assert.ok(c.hash.startsWith(c.shortHash));
      assert.equal(c.subject, "first commit");
      assert.equal(c.author, "Test");
      assert.ok(typeof c.date === "string" && c.date.length > 0);
      assert.deepEqual(data.branches.slice().sort(), ["feature", "main"]);
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("git/commits returns 409 for PR/MR sources (no gitInfo)", async () => {
  const prSource: ReviewSource = { ...source, kind: "github", url: "https://github.com/x/y/pull/1" };
  const server = await startReviewServer({ kind: "github", source: prSource, current: parsed });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/git/commits`, { headers: { "x-review-token": token } });
    assert.equal(res.status, 409);
  } finally {
    server.close();
  }
});

test("diff/switch accepts an explicit commit-sha base (real git, end to end)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "a.txt"), "one\n");
    await rgit(dir, "add", "a.txt");
    await rgit(dir, "commit", "-qm", "init");
    const baseSha = await rgit(dir, "rev-parse", "HEAD");
    await rgit(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "feature.txt"), "feature work\n");
    await rgit(dir, "add", "feature.txt");
    await rgit(dir, "commit", "-qm", "feat");

    const server = await startReviewServer(await makeLocalProvider(dir));
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const res = await fetch(`${origin}/api/diff/switch`, {
        method: "POST",
        headers: { "x-review-token": token, "content-type": "application/json" },
        body: JSON.stringify({ diffType: "branch", base: baseSha }),
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        files: { path: string }[];
        gitContext: { diffType: string; base: string };
      };
      assert.deepEqual(data.files.map((f) => f.path), ["feature.txt"]);
      assert.equal(data.gitContext.diffType, "branch");
      assert.equal(data.gitContext.base, baseSha);
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("diff/switch returns a source.title that names the active base (<branch> vs <base>)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "a.txt"), "one\n");
    await rgit(dir, "add", "a.txt");
    await rgit(dir, "commit", "-qm", "init");
    await rgit(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "feature.txt"), "feature work\n");
    await rgit(dir, "add", "feature.txt");
    await rgit(dir, "commit", "-qm", "feat");

    const server = await startReviewServer(await makeLocalProvider(dir));
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const res = await fetch(`${origin}/api/diff/switch`, {
        method: "POST",
        headers: { "x-review-token": token, "content-type": "application/json" },
        body: JSON.stringify({ diffType: "branch", base: "main" }),
      });
      const data = (await res.json()) as { source: { title: string } };
      assert.equal(data.source.title, "feature vs main");
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("file-content returns the new-side working-tree text (real git, end to end)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    await rgit(dir, "add", "a.txt");
    await rgit(dir, "commit", "-qm", "init");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n");

    const server = await startReviewServer(await makeLocalProvider(dir));
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const res = await fetch(`${origin}/api/file-content?path=a.txt&side=new`, {
        headers: { "x-review-token": token },
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { path: string; side: string; content: string };
      assert.equal(data.path, "a.txt");
      assert.equal(data.side, "new");
      assert.equal(data.content, "one\ntwo\nthree\n");
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("file-content rejects path traversal (400) and binary files (415)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "a.txt"), "one\n");
    writeFileSync(join(dir, "bin.dat"), Buffer.from([0x00, 0x01, 0x02, 0x00, 0x03]));
    await rgit(dir, "add", "a.txt", "bin.dat");
    await rgit(dir, "commit", "-qm", "init");

    const server = await startReviewServer(await makeLocalProvider(dir));
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const trav = await fetch(`${origin}/api/file-content?path=${encodeURIComponent("../escape.txt")}&side=new`, {
        headers: { "x-review-token": token },
      });
      assert.equal(trav.status, 400);
      assert.match(((await trav.json()) as { error: string }).error, /escapes the repository/i);

      const bin = await fetch(`${origin}/api/file-content?path=bin.dat&side=new`, {
        headers: { "x-review-token": token },
      });
      assert.equal(bin.status, 415);
      assert.match(((await bin.json()) as { error: string }).error, /binary/i);
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("file-image serves raw old/new bytes for a modified image and 404 for an absent side", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    const oldBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0x1b]);
    const newBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0x42, 0x7e]);
    writeFileSync(join(dir, "logo.png"), oldBytes);
    await rgit(dir, "add", "logo.png");
    await rgit(dir, "commit", "-qm", "init");
    writeFileSync(join(dir, "logo.png"), newBytes);
    // An untracked image: present on new side, absent on old.
    writeFileSync(join(dir, "added.gif"), Buffer.from([0x47, 0x49, 0x46, 0x38]));

    const server = await startReviewServer(await makeLocalProvider(dir));
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const review = (await (
        await fetch(`${origin}/api/review`, { headers: { "x-review-token": token } })
      ).json()) as { capabilities: { fileImage: boolean } };
      assert.equal(review.capabilities.fileImage, true);

      const newRes = await fetch(`${origin}/api/file-image?path=logo.png&side=new&t=${token}`);
      assert.equal(newRes.status, 200);
      assert.equal(newRes.headers.get("content-type"), "image/png");
      const newBuf = Buffer.from(await newRes.arrayBuffer());
      assert.ok(newBuf.equals(newBytes));

      const oldRes = await fetch(`${origin}/api/file-image?path=logo.png&side=old&t=${token}`);
      assert.equal(oldRes.status, 200);
      const oldBuf = Buffer.from(await oldRes.arrayBuffer());
      assert.ok(oldBuf.equals(oldBytes));

      const missing = await fetch(`${origin}/api/file-image?path=added.gif&side=old&t=${token}`);
      assert.equal(missing.status, 404);

      const trav = await fetch(
        `${origin}/api/file-image?path=${encodeURIComponent("../escape.png")}&side=new&t=${token}`,
      );
      assert.equal(trav.status, 400);
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("file-image requires the review token", async () => {
  const server = await startReviewServer(makeProvider());
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/file-image?path=logo.png&side=new`);
    assert.equal(res.status, 403);
  } finally {
    server.close();
  }
});

test("file-image returns 409 for PR/MR sources (no fileImage hook)", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/file-image?path=logo.png&side=new&t=${token}`);
    assert.equal(res.status, 409);
  } finally {
    server.close();
  }
});

test("git-add stages and unstages a file (real git, end to end)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "a.txt"), "one\n");
    await rgit(dir, "add", "a.txt");
    await rgit(dir, "commit", "-qm", "init");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");

    const server = await startReviewServer(await makeLocalProvider(dir));
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const stage = await fetch(`${origin}/api/git-add`, {
        method: "POST",
        headers: { "x-review-token": token, "content-type": "application/json" },
        body: JSON.stringify({ path: "a.txt", staged: true }),
      });
      assert.equal(stage.status, 200);
      assert.equal(((await stage.json()) as { ok: boolean }).ok, true);
      assert.match(await rgit(dir, "diff", "--staged", "--name-only"), /a\.txt/);

      const unstage = await fetch(`${origin}/api/git-add`, {
        method: "POST",
        headers: { "x-review-token": token, "content-type": "application/json" },
        body: JSON.stringify({ path: "a.txt", staged: false }),
      });
      assert.equal(unstage.status, 200);
      assert.equal((await rgit(dir, "diff", "--staged", "--name-only")).trim(), "");
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("git-add returns the refreshed diff reflecting the staged change", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "a.txt"), "one\n");
    await rgit(dir, "add", "a.txt");
    await rgit(dir, "commit", "-qm", "init");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");

    // Provider pinned to the "unstaged" view: staging the file should remove it.
    const src = await gatherLocalDiff(realExec, dir, { diffType: "unstaged" });
    const provider: DiffProvider = {
      kind: "local",
      source: src,
      current: parseUnifiedDiff(src.diffText),
      rediff: async (opts) => {
        const s = await gatherLocalDiff(realExec, dir, opts);
        return { source: s, parsed: parseUnifiedDiff(s.diffText) };
      },
      stage: (p, staged) => stageFile(realExec, dir, p, staged),
    };
    const server = await startReviewServer(provider);
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      // Before staging, the unstaged view shows the modified file.
      assert.ok(provider.current.files.some((f) => f.path === "a.txt"));

      const stage = await fetch(`${origin}/api/git-add`, {
        method: "POST",
        headers: { "x-review-token": token, "content-type": "application/json" },
        body: JSON.stringify({ path: "a.txt", staged: true }),
      });
      assert.equal(stage.status, 200);
      const data = (await stage.json()) as {
        ok: boolean;
        files: { path: string }[];
        gitContext: { diffType: string } | null;
      };
      assert.equal(data.ok, true);
      // The refreshed unstaged diff no longer lists the now-staged file.
      assert.ok(!data.files.some((f) => f.path === "a.txt"));
      assert.equal(data.gitContext?.diffType, "unstaged");
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("git-add unstaging refreshes the staged view (real git)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "a.txt"), "one\n");
    await rgit(dir, "add", "a.txt");
    await rgit(dir, "commit", "-qm", "init");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    await rgit(dir, "add", "a.txt");

    // Provider pinned to the "staged" view: unstaging the file should remove it.
    const src = await gatherLocalDiff(realExec, dir, { diffType: "staged" });
    const provider: DiffProvider = {
      kind: "local",
      source: src,
      current: parseUnifiedDiff(src.diffText),
      rediff: async (opts) => {
        const s = await gatherLocalDiff(realExec, dir, opts);
        return { source: s, parsed: parseUnifiedDiff(s.diffText) };
      },
      stage: (p, staged) => stageFile(realExec, dir, p, staged),
    };
    const server = await startReviewServer(provider);
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      assert.ok(provider.current.files.some((f) => f.path === "a.txt"));

      const unstage = await fetch(`${origin}/api/git-add`, {
        method: "POST",
        headers: { "x-review-token": token, "content-type": "application/json" },
        body: JSON.stringify({ path: "a.txt", staged: false }),
      });
      assert.equal(unstage.status, 200);
      const data = (await unstage.json()) as {
        ok: boolean;
        files: { path: string }[];
        gitContext: { diffType: string } | null;
      };
      assert.equal(data.ok, true);
      // The refreshed staged diff no longer lists the now-unstaged file.
      assert.ok(!data.files.some((f) => f.path === "a.txt"));
      assert.equal(data.gitContext?.diffType, "staged");
      assert.equal((await rgit(dir, "diff", "--staged", "--name-only")).trim(), "");
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("git-add rejects path traversal and missing path with 400", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-srv-"));
  try {
    await rgit(dir, "init", "-q", "-b", "main");
    await rgit(dir, "config", "user.email", "t@t.test");
    await rgit(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "a.txt"), "one\n");
    await rgit(dir, "add", "a.txt");
    await rgit(dir, "commit", "-qm", "init");

    const server = await startReviewServer(await makeLocalProvider(dir));
    const token = tokenFromUrl(server.url);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const res = await fetch(`${origin}/api/git-add`, {
        method: "POST",
        headers: { "x-review-token": token, "content-type": "application/json" },
        body: JSON.stringify({ path: "../escape.txt", staged: true }),
      });
      assert.equal(res.status, 400);
      assert.match(((await res.json()) as { error: string }).error, /escapes the repository/i);

      const missing = await fetch(`${origin}/api/git-add`, {
        method: "POST",
        headers: { "x-review-token": token, "content-type": "application/json" },
        body: JSON.stringify({ staged: true }),
      });
      assert.equal(missing.status, 400);
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("git-add returns 409 for PR/MR sources (no stage)", async () => {
  const prSource: ReviewSource = { ...source, kind: "github", url: "https://github.com/x/y/pull/1" };
  const server = await startReviewServer({ kind: "github", source: prSource, current: parsed });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/git-add`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ path: "a.txt", staged: true }),
    });
    assert.equal(res.status, 409);
  } finally {
    server.close();
  }
});

const fullStackParsed = parseUnifiedDiff(
  [
    "diff --git a/base.ts b/base.ts",
    "--- a/base.ts",
    "+++ b/base.ts",
    "@@ -0,0 +1 @@",
    "+added in base",
    "diff --git a/src/foo.ts b/src/foo.ts",
    "--- a/src/foo.ts",
    "+++ b/src/foo.ts",
    "@@ -1,2 +1,2 @@",
    " keep",
    "-old",
    "+new",
  ].join("\n"),
);

function makeStackedPrProvider(): DiffProvider {
  const layerSource: ReviewSource = {
    kind: "github",
    title: "PR #2 (layer)",
    url: "https://github.com/o/r/pull/2",
    diffText: "",
    pr: { baseRefName: "feature-base", headRefName: "feature-top", defaultBranch: "main", stacked: true },
  };
  const fullSource: ReviewSource = {
    ...layerSource,
    title: "Full stack: feature-top vs origin/main",
  };
  return {
    kind: "github",
    source: layerSource,
    current: parsed,
    prScopeOptions: [
      { id: "layer", label: "Layer", description: "", enabled: true },
      { id: "full-stack", label: "Full stack", description: "", enabled: true },
    ],
    prScope: async (scope) =>
      scope === "full-stack"
        ? { source: fullSource, parsed: fullStackParsed }
        : { source: layerSource, parsed },
  };
}

test("pr-scope switches a stacked PR between Layer and Full stack", async () => {
  const server = await startReviewServer(makeStackedPrProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const review = await (await fetch(`${origin}/api/review`, { headers: { "x-review-token": token } })).json() as {
      source: { pr: { stacked: boolean } };
      prScopeOptions: { id: string; enabled: boolean }[];
    };
    assert.equal(review.source.pr.stacked, true);
    assert.equal(review.prScopeOptions.length, 2);

    const full = await fetch(`${origin}/api/pr-scope`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ scope: "full-stack" }),
    });
    assert.equal(full.status, 200);
    const fd = (await full.json()) as { ok: boolean; source: { title: string }; files: { path: string }[] };
    assert.equal(fd.ok, true);
    assert.match(fd.source.title, /Full stack/);
    assert.deepEqual(fd.files.map((f) => f.path).sort(), ["base.ts", "src/foo.ts"]);

    const layer = await fetch(`${origin}/api/pr-scope`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ scope: "layer" }),
    });
    assert.equal(layer.status, 200);
    const ld = (await layer.json()) as { files: { path: string }[] };
    assert.deepEqual(ld.files.map((f) => f.path), ["src/foo.ts"]);
  } finally {
    server.close();
  }
});

test("pr-scope rejects an unknown scope (400) and a disabled scope (409)", async () => {
  const provider = makeStackedPrProvider();
  provider.prScopeOptions = [
    { id: "layer", label: "Layer", description: "", enabled: true },
    { id: "full-stack", label: "Full stack", description: "", enabled: false },
  ];
  const server = await startReviewServer(provider);
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const bad = await fetch(`${origin}/api/pr-scope`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ scope: "sideways" }),
    });
    assert.equal(bad.status, 400);

    const disabled = await fetch(`${origin}/api/pr-scope`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ scope: "full-stack" }),
    });
    assert.equal(disabled.status, 409);
  } finally {
    server.close();
  }
});

test("pr-scope returns 409 when the source has no prScope hook", async () => {
  const prSource: ReviewSource = { ...source, kind: "github", url: "https://github.com/x/y/pull/1" };
  const server = await startReviewServer({ kind: "github", source: prSource, current: parsed });
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const res = await fetch(`${origin}/api/pr-scope`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "application/json" },
      body: JSON.stringify({ scope: "full-stack" }),
    });
    assert.equal(res.status, 409);
  } finally {
    server.close();
  }
});

test("upload + image round-trip: stores an image and serves it back", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  // 1x1 transparent PNG.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pT0AAAAAElFTkSuQmCC",
    "base64",
  );
  try {
    const up = await fetch(`${origin}/api/upload?filename=shot.png`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "image/png" },
      body: png,
    });
    assert.equal(up.status, 200);
    const upBody = (await up.json()) as { path: string; ext: string; originalName: string };
    assert.equal(upBody.ext, "png");
    assert.equal(upBody.originalName, "shot.png");
    assert.match(upBody.path, /\.png$/);

    // Serve it back via the token-in-query path (mirrors <img src>).
    const img = await fetch(
      `${origin}/api/image?path=${encodeURIComponent(upBody.path)}&t=${token}`,
    );
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    const served = Buffer.from(await img.arrayBuffer());
    assert.ok(served.equals(png));
  } finally {
    server.close();
  }
});

test("upload rejects an unsupported extension and an empty body", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const bad = await fetch(`${origin}/api/upload?filename=notes.txt`, {
      method: "POST",
      headers: { "x-review-token": token },
      body: Buffer.from("hello"),
    });
    assert.equal(bad.status, 400);

    const empty = await fetch(`${origin}/api/upload?filename=a.png`, {
      method: "POST",
      headers: { "x-review-token": token },
      body: Buffer.alloc(0),
    });
    assert.equal(empty.status, 400);
  } finally {
    server.close();
  }
});

test("image rejects path traversal and non-image extensions", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const traversal = await fetch(
      `${origin}/api/image?path=${encodeURIComponent("../../etc/passwd")}&t=${token}`,
    );
    assert.equal(traversal.status, 403);

    const absEscape = await fetch(
      `${origin}/api/image?path=${encodeURIComponent("/etc/hosts")}&t=${token}`,
    );
    assert.equal(absEscape.status, 403);

    const missingPath = await fetch(`${origin}/api/image?t=${token}`);
    assert.equal(missingPath.status, 400);
  } finally {
    server.close();
  }
});

test("upload + image require the review token", async () => {
  const server = await startReviewServer(makeProvider());
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const up = await fetch(`${origin}/api/upload?filename=a.png`, {
      method: "POST",
      body: Buffer.from("x"),
    });
    assert.equal(up.status, 403);
    const img = await fetch(`${origin}/api/image?path=x.png`);
    assert.equal(img.status, 403);
  } finally {
    server.close();
  }
});

test("upload + serve round-trip preserves bytes and mime", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
    const up = await fetch(`${origin}/api/upload?filename=shot.png`, {
      method: "POST",
      headers: { "x-review-token": token, "content-type": "image/png" },
      body: bytes,
    });
    assert.equal(up.status, 200);
    const meta = (await up.json()) as { path: string; ext: string; originalName: string };
    assert.equal(meta.ext, "png");
    assert.equal(meta.originalName, "shot.png");
    assert.ok(meta.path.endsWith(".png"));

    const img = await fetch(`${origin}/api/image?path=${encodeURIComponent(meta.path)}`, {
      headers: { "x-review-token": token },
    });
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    const served = Buffer.from(await img.arrayBuffer());
    assert.deepEqual(served, bytes);
  } finally {
    server.close();
  }
});

test("upload rejects oversize bodies and empty/bad uploads", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    // The 10 MB guard aborts the request: either a clean 413 or a dropped
    // socket (the guard calls req.destroy()). Both mean "rejected".
    const tooBig = Buffer.alloc(10 * 1024 * 1024 + 1, 0x61);
    let rejected = false;
    try {
      const big = await fetch(`${origin}/api/upload?filename=huge.png`, {
        method: "POST",
        headers: { "x-review-token": token },
        body: tooBig,
      });
      rejected = big.status === 413;
    } catch {
      rejected = true;
    }
    assert.ok(rejected, "oversize upload should be rejected");

    const empty = await fetch(`${origin}/api/upload?filename=a.png`, {
      method: "POST",
      headers: { "x-review-token": token },
      body: Buffer.alloc(0),
    });
    assert.equal(empty.status, 400);

    const badExt = await fetch(`${origin}/api/upload?filename=evil.exe`, {
      method: "POST",
      headers: { "x-review-token": token },
      body: Buffer.from("x"),
    });
    assert.equal(badExt.status, 400);
  } finally {
    server.close();
  }
});

test("image serve rejects path traversal and non-image paths", async () => {
  const server = await startReviewServer(makeProvider());
  const token = tokenFromUrl(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    const missing = await fetch(`${origin}/api/image`, {
      headers: { "x-review-token": token },
    });
    assert.equal(missing.status, 400);

    const traversal = await fetch(
      `${origin}/api/image?path=${encodeURIComponent("../../etc/passwd.png")}`,
      { headers: { "x-review-token": token } },
    );
    assert.equal(traversal.status, 403);

    const absEscape = await fetch(
      `${origin}/api/image?path=${encodeURIComponent("/etc/hosts.png")}`,
      { headers: { "x-review-token": token } },
    );
    assert.equal(absEscape.status, 403);

    const notImage = await fetch(
      `${origin}/api/image?path=${encodeURIComponent("notes.txt")}`,
      { headers: { "x-review-token": token } },
    );
    assert.equal(notImage.status, 403);
  } finally {
    server.close();
  }
});
