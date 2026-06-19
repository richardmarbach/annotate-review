import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gatherLocalDiff, type Exec } from "./sources.ts";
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
