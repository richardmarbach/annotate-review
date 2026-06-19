import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  detectStacked,
  gatherGitHubDiff,
  gatherGitLabDiff,
  gatherPRFullStackDiff,
  getPRDiffScopeOptions,
  listGitHubPRs,
  listGitLabMRs,
  prHasLocalCheckout,
  resolveFullStackBaseRef,
  type Exec,
  type ExecResult,
} from "./sources.ts";
import { parseUnifiedDiff } from "./diff.ts";
import type { PrMeta } from "./types.ts";
import { parseTarget, resolvePrSwitchTarget } from "./sources.ts";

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

test("detectStacked flags a non-default base branch", () => {
  assert.equal(detectStacked("feature/a", "main"), true);
  assert.equal(detectStacked("main", "main"), false);
  // Unknown default branch or base => not stacked (safe default).
  assert.equal(detectStacked("feature/a", undefined), false);
  assert.equal(detectStacked(undefined, "main"), false);
});

function fakeGh(baseRefName: string, defaultBranch: string): Exec {
  return async (command, args): Promise<ExecResult> => {
    assert.equal(command, "gh");
    if (args[0] === "--version") return { stdout: "gh 2.0.0", stderr: "", code: 0 };
    if (args[0] === "pr" && args[1] === "diff") {
      return { stdout: "diff --git a/x b/x\n", stderr: "", code: 0 };
    }
    if (args[0] === "pr" && args[1] === "view") {
      return {
        stdout: JSON.stringify({
          title: "T",
          number: 42,
          baseRefName,
          headRefName: "feature/work",
        }),
        stderr: "",
        code: 0,
      };
    }
    if (args[0] === "repo" && args[1] === "view") {
      return { stdout: `${defaultBranch}\n`, stderr: "", code: 0 };
    }
    return { stdout: "", stderr: "unexpected", code: 1 };
  };
}

test("gatherGitHubDiff flags stacked when base != default branch", async () => {
  const src = await gatherGitHubDiff(
    fakeGh("stack/lower", "main"),
    { kind: "github", url: "https://github.com/owner/repo/pull/42" },
  );
  assert.ok(src.pr);
  assert.equal(src.pr.stacked, true);
  assert.equal(src.pr.baseRefName, "stack/lower");
  assert.equal(src.pr.headRefName, "feature/work");
  assert.equal(src.pr.defaultBranch, "main");
});

test("gatherGitHubDiff is not stacked when base == default branch", async () => {
  const src = await gatherGitHubDiff(
    fakeGh("main", "main"),
    { kind: "github", url: "https://github.com/owner/repo/pull/42" },
  );
  assert.ok(src.pr);
  assert.equal(src.pr.stacked, false);
});

function fakeGitLabFetch(targetBranch: string, defaultBranch: string): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    const json = (body: unknown) =>
      ({ ok: true, status: 200, statusText: "OK", json: async () => body }) as Response;
    if (url.endsWith("/changes")) return json({ changes: [] });
    if (/\/merge_requests\/\d+$/.test(url)) {
      return json({
        title: "T",
        iid: 7,
        target_branch: targetBranch,
        source_branch: "feature/work",
      });
    }
    // project endpoint
    return json({ default_branch: defaultBranch });
  }) as typeof fetch;
}

async function withGitLabEnv<T>(
  targetBranch: string,
  defaultBranch: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prevFetch = globalThis.fetch;
  const prevToken = process.env.GITLAB_TOKEN;
  globalThis.fetch = fakeGitLabFetch(targetBranch, defaultBranch);
  process.env.GITLAB_TOKEN = "test-token";
  try {
    return await fn();
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.GITLAB_TOKEN;
    else process.env.GITLAB_TOKEN = prevToken;
  }
}

const glTarget = {
  kind: "gitlab" as const,
  url: "https://gitlab.example.com/group/project/-/merge_requests/7",
  host: "gitlab.example.com",
  projectPath: "group/project",
  iid: "7",
};

test("gatherGitLabDiff flags stacked when target != default branch", async () => {
  const src = await withGitLabEnv("stack/lower", "main", () => gatherGitLabDiff(glTarget));
  assert.ok(src.pr);
  assert.equal(src.pr.stacked, true);
  assert.equal(src.pr.baseRefName, "stack/lower");
  assert.equal(src.pr.headRefName, "feature/work");
  assert.equal(src.pr.defaultBranch, "main");
});

test("gatherGitLabDiff is not stacked when target == default branch", async () => {
  const src = await withGitLabEnv("main", "main", () => gatherGitLabDiff(glTarget));
  assert.ok(src.pr);
  assert.equal(src.pr.stacked, false);
});

test("listGitHubPRs maps `gh pr list` json to PrListItem[]", async () => {
  const exec: Exec = async (command, args): Promise<ExecResult> => {
    assert.equal(command, "gh");
    assert.deepEqual(args.slice(0, 4), ["pr", "list", "--repo", "owner/repo"]);
    assert.ok(args.includes("--state") && args[args.indexOf("--state") + 1] === "open");
    return {
      stdout: JSON.stringify([
        {
          number: 42,
          title: "Add thing",
          author: { login: "alice" },
          baseRefName: "main",
          headRefName: "feature/work",
          url: "https://github.com/owner/repo/pull/42",
        },
        // Malformed entries are skipped (no number/url).
        { title: "junk" },
      ]),
      stderr: "",
      code: 0,
    };
  };
  const prs = await listGitHubPRs(exec, {
    kind: "github",
    url: "https://github.com/owner/repo/pull/1",
  });
  assert.deepEqual(prs, [
    {
      number: 42,
      title: "Add thing",
      author: "alice",
      baseRefName: "main",
      headRefName: "feature/work",
      url: "https://github.com/owner/repo/pull/42",
    },
  ]);
});

test("listGitHubPRs returns [] when gh fails", async () => {
  const exec: Exec = async (): Promise<ExecResult> => ({ stdout: "", stderr: "boom", code: 1 });
  const prs = await listGitHubPRs(exec, {
    kind: "github",
    url: "https://github.com/owner/repo/pull/1",
  });
  assert.deepEqual(prs, []);
});

test("listGitLabMRs maps the REST list to PrListItem[]", async () => {
  const prevFetch = globalThis.fetch;
  const prevToken = process.env.GITLAB_TOKEN;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = typeof input === "string" ? input : input.toString();
    assert.match(u, /\/merge_requests\?state=opened/);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => [
        {
          iid: 7,
          title: "MR title",
          author: { username: "bob" },
          target_branch: "main",
          source_branch: "feature/work",
          web_url: "https://gitlab.example.com/group/project/-/merge_requests/7",
        },
      ],
    } as Response;
  }) as typeof fetch;
  process.env.GITLAB_TOKEN = "test-token";
  try {
    const mrs = await listGitLabMRs(glTarget);
    assert.deepEqual(mrs, [
      {
        number: 7,
        title: "MR title",
        author: "bob",
        baseRefName: "main",
        headRefName: "feature/work",
        url: "https://gitlab.example.com/group/project/-/merge_requests/7",
      },
    ]);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.GITLAB_TOKEN;
    else process.env.GITLAB_TOKEN = prevToken;
  }
});

test("listGitLabMRs returns [] without a token", async () => {
  const prevToken = process.env.GITLAB_TOKEN;
  const prevAlt = process.env.GITLAB_API_TOKEN;
  const prevGl = process.env.GL_TOKEN;
  const prevCi = process.env.CI_JOB_TOKEN;
  delete process.env.GITLAB_TOKEN;
  delete process.env.GITLAB_API_TOKEN;
  delete process.env.GL_TOKEN;
  delete process.env.CI_JOB_TOKEN;
  try {
    assert.deepEqual(await listGitLabMRs(glTarget), []);
  } finally {
    if (prevToken !== undefined) process.env.GITLAB_TOKEN = prevToken;
    if (prevAlt !== undefined) process.env.GITLAB_API_TOKEN = prevAlt;
    if (prevGl !== undefined) process.env.GL_TOKEN = prevGl;
    if (prevCi !== undefined) process.env.CI_JOB_TOKEN = prevCi;
  }
});

test("getPRDiffScopeOptions only enables full-stack when stacked + local checkout", () => {
  const stacked: PrMeta = {
    baseRefName: "stack/lower",
    headRefName: "feature/work",
    defaultBranch: "main",
    stacked: true,
  };
  const opts = getPRDiffScopeOptions(stacked, true);
  assert.deepEqual(opts, [
    {
      id: "layer",
      label: "Layer",
      description: "Only changes relative to stack/lower.",
      enabled: true,
    },
    {
      id: "full-stack",
      label: "Full stack",
      description: "All changes from main to HEAD in the local checkout.",
      enabled: true,
    },
  ]);
  // No local checkout => full stack disabled.
  assert.equal(getPRDiffScopeOptions(stacked, false)[1].enabled, false);
  // Not stacked => full stack disabled even with a checkout.
  const flat: PrMeta = { ...stacked, baseRefName: "main", stacked: false };
  assert.equal(getPRDiffScopeOptions(flat, true)[1].enabled, false);
  // Undefined pr => layer-only fallback wording, full stack disabled.
  const fallback = getPRDiffScopeOptions(undefined, true);
  assert.equal(fallback[0].description, "Only changes from this review.");
  assert.equal(fallback[1].enabled, false);
});

// --- Real-git tests for the full-stack diff ---

const realExec: Exec = async (command, args) => {
  try {
    const r = await promisify(execFile)(command, args, { maxBuffer: 10 * 1024 * 1024 });
    return { stdout: r.stdout, stderr: r.stderr, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", code: e.code ?? 1 };
  }
};

async function makeStackedRepo(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "ar-stack-"));
  const g = (...a: string[]) => realExec("git", ["-C", dir, ...a]);
  await g("init", "-q", "-b", "main");
  await g("config", "user.email", "t@t.test");
  await g("config", "user.name", "Test");
  writeFileSync(join(dir, "base.txt"), "base\n");
  await g("add", "base.txt");
  await g("commit", "-qm", "base");
  // lower stacked branch off main
  await g("checkout", "-q", "-b", "stack/lower");
  writeFileSync(join(dir, "lower.txt"), "lower\n");
  await g("add", "lower.txt");
  await g("commit", "-qm", "lower");
  // head branch off the lower branch
  await g("checkout", "-q", "-b", "feature/work");
  writeFileSync(join(dir, "head.txt"), "head\n");
  await g("add", "head.txt");
  await g("commit", "-qm", "head");
  return dir;
}

test("prHasLocalCheckout matches the checked-out head branch", async () => {
  const dir = await makeStackedRepo();
  try {
    assert.equal(await prHasLocalCheckout(realExec, dir, "feature/work"), true);
    assert.equal(await prHasLocalCheckout(realExec, dir, "stack/lower"), false);
    assert.equal(await prHasLocalCheckout(realExec, dir, undefined), false);
    assert.equal(await prHasLocalCheckout(realExec, dir, "-evil"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveFullStackBaseRef falls back to a local default branch", async () => {
  const dir = await makeStackedRepo();
  try {
    // No origin remote; should resolve the local `main`.
    assert.equal(await resolveFullStackBaseRef(realExec, dir, "main"), "main");
    assert.equal(await resolveFullStackBaseRef(realExec, dir, "nope"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gatherPRFullStackDiff shows default-branch→head (whole stack), not just the layer", async () => {
  const dir = await makeStackedRepo();
  try {
    const pr: PrMeta = {
      baseRefName: "stack/lower",
      headRefName: "feature/work",
      defaultBranch: "main",
      stacked: true,
    };
    const src = await gatherPRFullStackDiff(realExec, dir, pr);
    const files = parseUnifiedDiff(src.diffText).files.map((f) => f.path).sort();
    // Full stack includes both the lower layer and the head layer.
    assert.deepEqual(files, ["head.txt", "lower.txt"]);
    assert.match(src.title, /Full stack: feature\/work vs main/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gatherPRFullStackDiff throws when the default branch is unresolvable", async () => {
  const dir = await makeStackedRepo();
  try {
    const pr: PrMeta = {
      baseRefName: "stack/lower",
      headRefName: "feature/work",
      defaultBranch: "ghost",
      stacked: true,
    };
    await assert.rejects(() => gatherPRFullStackDiff(realExec, dir, pr), /ghost/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolvePrSwitchTarget: GitHub same-repo url and number, cross-repo rejected", () => {
  const current = { kind: "github" as const, url: "https://github.com/x/y/pull/1" };

  const byUrl = resolvePrSwitchTarget(current, { url: "https://github.com/x/y/pull/42" });
  assert.deepEqual(byUrl, { kind: "github", url: "https://github.com/x/y/pull/42" });

  const byNum = resolvePrSwitchTarget(current, { number: 7 });
  assert.deepEqual(byNum, { kind: "github", url: "https://github.com/x/y/pull/7" });

  const cross = resolvePrSwitchTarget(current, { url: "https://github.com/other/repo/pull/3" });
  assert.ok("error" in cross && /different repository/.test(cross.error));

  const bad = resolvePrSwitchTarget(current, { url: "https://github.com/x/y/issues/3" });
  assert.ok("error" in bad && /Invalid GitHub/.test(bad.error));

  const none = resolvePrSwitchTarget(current, {});
  assert.ok("error" in none);
});

test("resolvePrSwitchTarget: GitLab same-project url and number, cross-project rejected", () => {
  const current = {
    kind: "gitlab" as const,
    url: "https://gitlab.com/grp/proj/-/merge_requests/1",
    host: "gitlab.com",
    projectPath: "grp/proj",
    iid: "1",
  };

  const byUrl = resolvePrSwitchTarget(current, {
    url: "https://gitlab.com/grp/proj/-/merge_requests/9",
  });
  assert.deepEqual(byUrl, {
    kind: "gitlab",
    url: "https://gitlab.com/grp/proj/-/merge_requests/9",
    host: "gitlab.com",
    projectPath: "grp/proj",
    iid: "9",
  });

  const byNum = resolvePrSwitchTarget(current, { number: 5 });
  assert.deepEqual(byNum, {
    kind: "gitlab",
    url: "https://gitlab.com/grp/proj/-/merge_requests/5",
    host: "gitlab.com",
    projectPath: "grp/proj",
    iid: "5",
  });

  const cross = resolvePrSwitchTarget(current, {
    url: "https://gitlab.com/grp/other/-/merge_requests/2",
  });
  assert.ok("error" in cross && /different repository/.test(cross.error));
});

// A `gh` fake that derives the PR number from the requested URL, so switching
// between PRs produces distinct sources. PR #99 has no changes (empty diff) to
// exercise the "no reviewable changes" guard.
function fakeGhByUrl(defaultBranch: string): Exec {
  const numOf = (url: string) => Number(url.match(/\/pull\/(\d+)/)?.[1] ?? "0");
  return async (command, args): Promise<ExecResult> => {
    assert.equal(command, "gh");
    if (args[0] === "--version") return { stdout: "gh 2.0.0", stderr: "", code: 0 };
    if (args[0] === "pr" && args[1] === "diff") {
      const n = numOf(args[2]);
      const body = n === 99 ? "" : `diff --git a/f${n} b/f${n}\n@@ -0,0 +1 @@\n+pr ${n}\n`;
      return { stdout: body, stderr: "", code: 0 };
    }
    if (args[0] === "pr" && args[1] === "view") {
      const n = numOf(args[2]);
      return {
        stdout: JSON.stringify({
          title: `PR ${n}`,
          number: n,
          baseRefName: "main",
          headRefName: `feature/${n}`,
        }),
        stderr: "",
        code: 0,
      };
    }
    if (args[0] === "repo" && args[1] === "view") {
      return { stdout: `${defaultBranch}\n`, stderr: "", code: 0 };
    }
    return { stdout: "", stderr: "unexpected", code: 1 };
  };
}

// Mirrors index.ts's prSwitch composer: resolve target → re-fetch → parse →
// guard empty. Exercised here against the real sources.ts code via a fake gh.
async function runGitHubPrSwitch(
  current: { kind: "github"; url: string },
  ref: { url?: string; number?: number },
  exec: Exec,
) {
  const next = resolvePrSwitchTarget(current, ref);
  if ("error" in next) throw new Error(next.error);
  if (next.kind !== "github") throw new Error("expected github target");
  const source = await gatherGitHubDiff(exec, next);
  const parsed = parseUnifiedDiff(source.diffText);
  if (parsed.files.length === 0) {
    throw new Error("That PR/MR has no reviewable changes.");
  }
  return { source, parsed };
}

test("GitHub pr-switch flow: switching by number re-fetches the new PR's diff", async () => {
  const exec = fakeGhByUrl("main");
  const current = { kind: "github" as const, url: "https://github.com/x/y/pull/1" };

  const { source, parsed } = await runGitHubPrSwitch(current, { number: 42 }, exec);

  assert.equal(source.url, "https://github.com/x/y/pull/42");
  assert.equal(source.title, "GitHub PR #42: PR 42");
  assert.ok(source.pr);
  assert.equal(source.pr.headRefName, "feature/42");
  assert.equal(parsed.files.length, 1);
  assert.equal(parsed.files[0]?.newPath, "f42");
});

test("GitHub pr-switch flow: switching by url to an empty PR is rejected", async () => {
  const exec = fakeGhByUrl("main");
  const current = { kind: "github" as const, url: "https://github.com/x/y/pull/1" };

  await assert.rejects(
    () => runGitHubPrSwitch(current, { url: "https://github.com/x/y/pull/99" }, exec),
    /no reviewable changes/,
  );
});

test("GitHub pr-switch flow: cross-repo target is rejected before any fetch", async () => {
  let called = false;
  const exec: Exec = async () => {
    called = true;
    return { stdout: "", stderr: "", code: 0 };
  };
  const current = { kind: "github" as const, url: "https://github.com/x/y/pull/1" };

  await assert.rejects(
    () => runGitHubPrSwitch(current, { url: "https://github.com/other/repo/pull/3" }, exec),
    /different repository/,
  );
  assert.equal(called, false);
});
