import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  gatherLocalDiff,
  isImagePath,
  listGitCommitsAndBranches,
  mimeForImagePath,
  readFileContent,
  readFileImage,
  MAX_UNTRACKED_FILES,
  resolveRepoRoot,
  selectUntracked,
  type Exec,
} from "./sources.ts";
import { parseUnifiedDiff } from "./diff.ts";

const pexec = promisify(execFile);

// A real Exec backed by child_process, matching the extension's exec shape.
const exec: Exec = async (command, args) => {
  try {
    const r = await pexec(command, args, { maxBuffer: 10 * 1024 * 1024 });
    return { stdout: r.stdout, stderr: r.stderr, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", code: e.code ?? 1 };
  }
};

async function git(cwd: string, ...args: string[]): Promise<void> {
  await exec("git", ["-C", cwd, ...args]);
}

async function makeRepo(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "ar-git-"));
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "config", "user.email", "t@t.test");
  await git(dir, "config", "user.name", "Test");
  return dir;
}

function paths(diffText: string): string[] {
  return parseUnifiedDiff(diffText).files.map((f) => f.path).sort();
}

test("a subdirectory cwd resolves to the repo root so diff paths open and read", async () => {
  const dir = await makeRepo();
  try {
    mkdirSync(join(dir, "core", "lib"), { recursive: true });
    mkdirSync(join(dir, "web"));
    const old = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
    writeFileSync(join(dir, "core", "lib", "foo.ex"), old);
    await git(dir, "add", "-A");
    await git(dir, "commit", "-qm", "init");
    writeFileSync(join(dir, "core", "lib", "foo.ex"), old.replace("line 5\n", "line 5 changed\n"));
    writeFileSync(join(dir, "web", "new.ts"), "x\n");

    const sub = join(dir, "core");
    const root = await resolveRepoRoot(exec, sub);
    assert.equal(realpathSync(root), realpathSync(dir));

    const source = await gatherLocalDiff(exec, root);
    // Git reports root-relative paths, and untracked files outside the
    // subdirectory use the same root-relative form.
    assert.deepEqual(paths(source.diffText), ["core/lib/foo.ex", "web/new.ts"]);

    const newSide = await readFileContent(exec, root, {}, "core/lib/foo.ex", "new");
    const oldSide = await readFileContent(exec, root, {}, "core/lib/foo.ex", "old");
    assert.match(newSide.content ?? "", /line 5 changed/);
    assert.equal(oldSide.content, old);

    // From the subdirectory the same path doubles up (core/core/lib/foo.ex).
    const fromSub = await readFileContent(exec, sub, {}, "core/lib/foo.ex", "new");
    assert.equal(fromSub.content, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveRepoRoot falls back to cwd outside a repo", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ar-norepo-"));
  try {
    assert.equal(await resolveRepoRoot(exec, dir), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("uncommitted includes tracked changes and untracked files", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "one\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");

    writeFileSync(join(dir, "a.txt"), "one\ntwo\n"); // tracked change
    writeFileSync(join(dir, "b.txt"), "new file\n"); // untracked

    const src = await gatherLocalDiff(exec, dir, { diffType: "uncommitted" });
    assert.deepEqual(paths(src.diffText), ["a.txt", "b.txt"]);
    assert.match(src.title, /Uncommitted changes on main/);
    assert.deepEqual(src.git, {
      diffType: "uncommitted",
      base: undefined,
      branchName: "main",
      defaultBranch: "main",
      hideWhitespace: false,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("selectUntracked keeps shallow paths when over the cap", () => {
  const files = ["a/target/x/y/1.o", "a/src/main.rs", "a/target/x/y/2.o", "README.md"];
  assert.deepEqual(selectUntracked(files, 2), { included: ["a/src/main.rs", "README.md"], omitted: 2 });
  assert.deepEqual(selectUntracked(files, 10), { included: files, omitted: 0 });
});

test("a huge untracked build dir is capped instead of stalling the diff", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "one\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");

    mkdirSync(join(dir, "core", "src"), { recursive: true });
    writeFileSync(join(dir, "core", "src", "main.rs"), "fn main() {}\n");
    const deep = join(dir, "core", "target", "debug", "build");
    mkdirSync(deep, { recursive: true });
    const extra = MAX_UNTRACKED_FILES + 25;
    for (let i = 0; i < extra; i++) writeFileSync(join(deep, `f${i}.o`), `${i}\n`);

    const src = await gatherLocalDiff(exec, dir, { diffType: "uncommitted" });
    const files = paths(src.diffText);
    assert.equal(files.length, MAX_UNTRACKED_FILES);
    assert.ok(files.includes("core/src/main.rs"));
    assert.equal(src.git?.omittedUntracked, extra + 1 - MAX_UNTRACKED_FILES);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("staged shows only the index, unstaged shows only the working tree + untracked", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "one\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");

    writeFileSync(join(dir, "a.txt"), "one\nstaged\n");
    await git(dir, "add", "a.txt"); // staged change to a.txt
    writeFileSync(join(dir, "a.txt"), "one\nstaged\nunstaged\n"); // further unstaged change
    writeFileSync(join(dir, "c.txt"), "untracked\n");

    const staged = await gatherLocalDiff(exec, dir, { diffType: "staged" });
    assert.deepEqual(paths(staged.diffText), ["a.txt"]);
    assert.match(staged.title, /Staged changes/);

    const unstaged = await gatherLocalDiff(exec, dir, { diffType: "unstaged" });
    assert.deepEqual(paths(unstaged.diffText), ["a.txt", "c.txt"]);
    assert.match(unstaged.title, /Unstaged changes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("last-commit shows the most recent commit's diff", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "one\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");

    writeFileSync(join(dir, "d.txt"), "second commit\n");
    await git(dir, "add", "d.txt");
    await git(dir, "commit", "-qm", "second");

    const src = await gatherLocalDiff(exec, dir, { diffType: "last-commit" });
    assert.deepEqual(paths(src.diffText), ["d.txt"]);
    assert.match(src.title, /Last commit/);
    assert.equal(src.git?.diffType, "last-commit");
    assert.equal(src.git?.branchName, "main");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("branch compares this branch's commits against the base", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "one\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");

    await git(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "feature.txt"), "feature work\n");
    await git(dir, "add", "feature.txt");
    await git(dir, "commit", "-qm", "feat");

    const src = await gatherLocalDiff(exec, dir, { diffType: "branch", base: "main" });
    assert.deepEqual(paths(src.diffText), ["feature.txt"]);
    assert.match(src.title, /feature vs main/);
    assert.deepEqual(src.git, {
      diffType: "branch",
      base: "main",
      branchName: "feature",
      defaultBranch: "main",
      hideWhitespace: false,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listGitCommitsAndBranches returns recent commits and branch names", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "one\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "first commit");
    writeFileSync(join(dir, "b.txt"), "two\n");
    await git(dir, "add", "b.txt");
    await git(dir, "commit", "-qm", "second commit");
    await git(dir, "branch", "feature");

    const info = await listGitCommitsAndBranches(exec, dir);
    assert.equal(info.commits.length, 2);
    const [newest] = info.commits;
    assert.equal(newest.subject, "second commit");
    assert.match(newest.hash, /^[0-9a-f]{40}$/);
    assert.equal(newest.hash.slice(0, newest.shortHash.length), newest.shortHash);
    assert.equal(newest.author, "Test");
    assert.ok(typeof newest.date === "string" && newest.date.length > 0);
    assert.deepEqual(info.branches.sort(), ["feature", "main"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readFileContent reads new (worktree) and old (HEAD) sides", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n"); // working-tree change

    const opts = { diffType: "uncommitted" as const };
    const newSide = await readFileContent(exec, dir, opts, "a.txt", "new");
    assert.equal(newSide.binary, false);
    assert.equal(newSide.content, "one\ntwo\nthree\n");

    const oldSide = await readFileContent(exec, dir, opts, "a.txt", "old");
    assert.equal(oldSide.content, "one\ntwo\n"); // HEAD version
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mimeForImagePath / isImagePath classify by extension", () => {
  assert.equal(mimeForImagePath("a/b/logo.png"), "image/png");
  assert.equal(mimeForImagePath("HERO.JPG"), "image/jpeg");
  assert.equal(mimeForImagePath("anim.gif"), "image/gif");
  assert.equal(mimeForImagePath("notes.txt"), null);
  assert.equal(mimeForImagePath("noext"), null);
  assert.equal(isImagePath("x.webp"), true);
  assert.equal(isImagePath("x.md"), false);
});

test("readFileImage reads new (worktree) and old (HEAD) bytes for a modified image", async () => {
  const dir = await makeRepo();
  try {
    const oldBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x00]);
    const newBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x10, 0x20]);
    writeFileSync(join(dir, "logo.png"), oldBytes);
    await git(dir, "add", "logo.png");
    await git(dir, "commit", "-qm", "init");
    writeFileSync(join(dir, "logo.png"), newBytes); // working-tree change

    const opts = { diffType: "uncommitted" as const };
    const newSide = await readFileImage(dir, opts, "logo.png", "new");
    assert.equal(newSide.mime, "image/png");
    assert.ok(newSide.data && newSide.data.equals(newBytes));

    const oldSide = await readFileImage(dir, opts, "logo.png", "old");
    assert.equal(oldSide.mime, "image/png");
    assert.ok(oldSide.data && oldSide.data.equals(oldBytes)); // HEAD version, bytes intact
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readFileImage returns null data for an absent side (added / deleted)", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "seed\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");
    // A brand-new (untracked) image: present on the new side, absent on old.
    writeFileSync(join(dir, "new.gif"), Buffer.from([0x47, 0x49, 0x46, 0x38, 0x00]));

    const opts = { diffType: "uncommitted" as const };
    const newSide = await readFileImage(dir, opts, "new.gif", "new");
    assert.ok(newSide.data && newSide.data.length === 5);
    const oldSide = await readFileImage(dir, opts, "new.gif", "old");
    assert.equal(oldSide.data, null); // not in HEAD
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readFileImage rejects paths escaping the repository root", async () => {
  const dir = await makeRepo();
  try {
    const opts = { diffType: "uncommitted" as const };
    await assert.rejects(() => readFileImage(dir, opts, "../escape.png", "new"), /escapes the repository/);
    await assert.rejects(() => readFileImage(dir, opts, "/etc/evil.png", "old"), /escapes the repository/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hideWhitespace drops whitespace-only changes from the diff", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "alpha\nbeta\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");
    // Whitespace-only edit: re-indent the first line.
    writeFileSync(join(dir, "a.txt"), "    alpha\nbeta\n");

    const withWs = await gatherLocalDiff(exec, dir, { diffType: "uncommitted" });
    assert.deepEqual(paths(withWs.diffText), ["a.txt"]); // change is visible normally

    const noWs = await gatherLocalDiff(exec, dir, { diffType: "uncommitted", hideWhitespace: true });
    assert.deepEqual(paths(noWs.diffText), []); // whitespace-only change ignored
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hideWhitespace passes the -w arg to git diff across diff types", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "alpha\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");
    await git(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "a.txt"), "    alpha\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "ws");
    writeFileSync(join(dir, "a.txt"), "      alpha\n");

    // Record every git invocation while delegating to real git (no mocks).
    const diffCalls: string[][] = [];
    const recording: Exec = async (command, args, opts) => {
      if (command === "git" && args.includes("diff")) diffCalls.push(args);
      return exec(command, args, opts);
    };

    const types = ["uncommitted", "staged", "unstaged", "last-commit", "branch"] as const;
    for (const diffType of types) {
      diffCalls.length = 0;
      await gatherLocalDiff(recording, dir, { diffType, base: "main", hideWhitespace: true });
      const diffArgsCalls = diffCalls.filter((a) => a.includes("diff") && !a.includes("--no-index"));
      assert.ok(diffArgsCalls.length > 0, `${diffType}: expected a git diff call`);
      for (const args of diffArgsCalls) {
        assert.ok(args.includes("-w"), `${diffType}: expected -w in ${JSON.stringify(args)}`);
      }
    }

    // With the flag off, -w must never be passed.
    for (const diffType of types) {
      diffCalls.length = 0;
      await gatherLocalDiff(recording, dir, { diffType, base: "main" });
      for (const args of diffCalls) {
        assert.ok(!args.includes("-w"), `${diffType}: -w should be absent in ${JSON.stringify(args)}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readFileContent rejects paths escaping the repository root", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "one\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");

    const opts = { diffType: "uncommitted" as const };
    // Relative traversal (worktree side) and an absolute outside path, on both sides.
    await assert.rejects(() => readFileContent(exec, dir, opts, "../escape.txt", "new"), /escapes the repository/);
    await assert.rejects(() => readFileContent(exec, dir, opts, "../../etc/passwd", "old"), /escapes the repository/);
    await assert.rejects(() => readFileContent(exec, dir, opts, "/etc/passwd", "new"), /escapes the repository/);
    // A nested subpath that stays inside the repo is allowed (returns null when absent).
    const ok = await readFileContent(exec, dir, opts, "sub/dir/missing.txt", "new");
    assert.equal(ok.content, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("branch without a resolvable base raises a helpful error", async () => {
  const dir = await makeRepo();
  try {
    writeFileSync(join(dir, "a.txt"), "one\n");
    await git(dir, "add", "a.txt");
    await git(dir, "commit", "-qm", "init");
    // Only branch is main itself; no origin/HEAD, no other base.
    await assert.rejects(
      () => gatherLocalDiff(exec, dir, { diffType: "branch", base: "nope" }),
      /not found/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
