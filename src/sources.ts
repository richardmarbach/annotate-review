import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gitlabChangesToUnifiedDiff, type GitLabChange } from "./diff.ts";
import type {
  LocalDiffType,
  PrDiffScopeOption,
  PrMeta,
  ReviewSource,
} from "./types.ts";

/**
 * A PR/MR is *stacked* when it merges into a non-default branch. Mirrors
 * plannotator's `getPRStackInfo`: requires a resolvable default branch and a
 * base branch that differs from it. When either is unknown, treat as not
 * stacked (the safe default — Layer view only).
 */
export function detectStacked(
  baseRefName: string | undefined,
  defaultBranch: string | undefined,
): boolean {
  if (!defaultBranch || !baseRefName) return false;
  return baseRefName !== defaultBranch;
}

/**
 * The diff-scope options offered for a PR/MR. Mirrors plannotator's
 * `getPRDiffScopeOptions`:
 *   - "layer" is always enabled (the platform diff; the only mode safe for
 *     posting inline comments).
 *   - "full-stack" is enabled only when the PR is stacked *and* we have a local
 *     checkout of its head branch (the diff is computed locally, default →
 *     HEAD).
 */
export function getPRDiffScopeOptions(
  pr: PrMeta | undefined,
  hasLocalCheckout: boolean,
): PrDiffScopeOption[] {
  return [
    {
      id: "layer",
      label: "Layer",
      description: pr?.baseRefName
        ? `Only changes relative to ${pr.baseRefName}.`
        : "Only changes from this review.",
      enabled: true,
    },
    {
      id: "full-stack",
      label: "Full stack",
      description: pr?.defaultBranch
        ? `All changes from ${pr.defaultBranch} to HEAD in the local checkout.`
        : "All changes from the default branch to HEAD in the local checkout.",
      enabled: Boolean(pr?.stacked && hasLocalCheckout),
    },
  ];
}

function branchNameIsSafe(branch: string): boolean {
  return branch.trim().length > 0 && !branch.startsWith("-") && !branch.includes("\0");
}

/**
 * Resolve the ref to diff the full stack against: prefer `origin/<default>`,
 * else a local `<default>` branch. Returns null when neither exists. Mirrors
 * plannotator's `resolvePRFullStackBaseRef`.
 */
export async function resolveFullStackBaseRef(
  exec: Exec,
  cwd: string,
  defaultBranch: string,
): Promise<string | null> {
  const gitArgs = (args: string[]) => ["-C", cwd, "-c", "core.quotePath=false", ...args];
  const remoteRef = `origin/${defaultBranch}`;
  const remote = await exec("git", gitArgs(["show-ref", "--verify", "--quiet", `refs/remotes/${remoteRef}`]));
  if (remote.code === 0) return remoteRef;
  const local = await exec("git", gitArgs(["show-ref", "--verify", "--quiet", `refs/heads/${defaultBranch}`]));
  if (local.code === 0) return defaultBranch;
  return null;
}

/**
 * True when the working tree is a local checkout of the PR/MR head branch — the
 * precondition for offering a Full-stack diff. We treat the current HEAD branch
 * matching `headRefName` as "checked out".
 */
export async function prHasLocalCheckout(
  exec: Exec,
  cwd: string,
  headRefName: string | undefined,
): Promise<boolean> {
  if (!headRefName || !branchNameIsSafe(headRefName)) return false;
  const inRepo = await exec("git", ["-C", cwd, "rev-parse", "--is-inside-work-tree"]);
  if (inRepo.code !== 0) return false;
  const head = await exec("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"]);
  return head.code === 0 && head.stdout.trim() === headRefName;
}

/**
 * Compute the Full-stack diff for a stacked PR/MR: default branch → HEAD, run
 * against the local checkout (three-dot, so it shows this stack's work since
 * the fork point). Comprehension only — inline comments are posted against the
 * Layer diff. Mirrors plannotator's `runPRFullStackDiff`, adapted to our
 * git-only `ReviewSource` shape. Throws with a clear message when the default
 * branch can't be resolved locally.
 */
export async function gatherPRFullStackDiff(
  exec: Exec,
  cwd: string,
  pr: PrMeta,
): Promise<ReviewSource> {
  const defaultBranch = pr.defaultBranch;
  if (!defaultBranch || !branchNameIsSafe(defaultBranch)) {
    throw new Error("Could not determine a safe default branch for the full-stack diff.");
  }
  const baseRef = await resolveFullStackBaseRef(exec, cwd, defaultBranch);
  if (!baseRef) {
    throw new Error(
      `Could not find origin/${defaultBranch} or local ${defaultBranch} in this checkout.`,
    );
  }
  const gitArgs = (args: string[]) => ["-C", cwd, "-c", "core.quotePath=false", ...args];
  const d = await exec("git", gitArgs(["diff", `${baseRef}...HEAD`]));
  if (d.code !== 0) {
    const msg = d.stderr.trim() || "git diff failed";
    throw new Error(msg.split("\n").find((l) => l.trim().length > 0) ?? msg);
  }
  const head = pr.headRefName || "HEAD";
  return {
    kind: "local",
    title: `Full stack: ${head} vs ${baseRef}`,
    diffText: d.stdout.replace(/\n$/, ""),
  };
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type Exec = (
  command: string,
  args: string[],
  options?: { signal?: AbortSignal; timeout?: number },
) => Promise<ExecResult>;

export interface GitHubTarget {
  kind: "github";
  url: string;
}

export interface GitLabTarget {
  kind: "gitlab";
  url: string;
  host: string;
  projectPath: string;
  iid: string;
}

export type ReviewTarget =
  | { kind: "local" }
  | GitHubTarget
  | GitLabTarget;

const GITHUB_PR_RE = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/;
const GITLAB_MR_RE = /^https?:\/\/([^/]+)\/(.+?)\/-\/merge_requests\/(\d+)/;

/** Classify the command argument into a review target. */
export function parseTarget(arg: string): ReviewTarget | { error: string } {
  const trimmed = arg.trim();
  if (!trimmed) return { kind: "local" };

  if (GITHUB_PR_RE.test(trimmed)) {
    return { kind: "github", url: trimmed };
  }

  const gl = trimmed.match(GITLAB_MR_RE);
  if (gl) {
    return {
      kind: "gitlab",
      url: trimmed,
      host: gl[1],
      projectPath: gl[2],
      iid: gl[3],
    };
  }

  if (/^https?:\/\//.test(trimmed)) {
    return {
      error:
        "Unrecognized URL. Expected a GitHub pull request (…/pull/N) or GitLab merge request (…/-/merge_requests/N) URL.",
    };
  }

  return {
    error: `Unrecognized argument "${trimmed}". Pass nothing for uncommitted changes, or a GitHub PR / GitLab MR URL.`,
  };
}

/**
 * Resolve the target for an in-place PR/MR switch (§9). Mirrors plannotator's
 * `parsePRUrl` + `isSameProject` guard: a switch may only target another PR/MR
 * in the *same* repository. Accepts either a full `url` or a bare `number`
 * (resolved against the current target's repo). Returns an error for a
 * cross-repo or unparseable reference.
 */
export function resolvePrSwitchTarget(
  current: GitHubTarget | GitLabTarget,
  ref: { url?: string; number?: number },
): GitHubTarget | GitLabTarget | { error: string } {
  const num =
    typeof ref.number === "number" && Number.isInteger(ref.number) && ref.number > 0
      ? ref.number
      : undefined;
  const url = typeof ref.url === "string" && ref.url.trim() ? ref.url.trim() : undefined;

  if (current.kind === "github") {
    const m = current.url.match(GITHUB_PR_RE);
    if (!m) return { error: "Current PR URL is unrecognized." };
    const repo = `${m[1]}/${m[2]}`;
    if (url) {
      const tm = url.match(GITHUB_PR_RE);
      if (!tm) return { error: "Invalid GitHub PR URL." };
      if (`${tm[1]}/${tm[2]}` !== repo) {
        return { error: "Cannot switch to a PR in a different repository." };
      }
      return { kind: "github", url };
    }
    if (num !== undefined) {
      return { kind: "github", url: `https://github.com/${repo}/pull/${num}` };
    }
    return { error: "Provide a PR url or number." };
  }

  if (url) {
    const tm = url.match(GITLAB_MR_RE);
    if (!tm) return { error: "Invalid GitLab MR URL." };
    if (tm[1] !== current.host || tm[2] !== current.projectPath) {
      return { error: "Cannot switch to an MR in a different repository." };
    }
    return { kind: "gitlab", url, host: tm[1], projectPath: tm[2], iid: tm[3] };
  }
  if (num !== undefined) {
    return {
      kind: "gitlab",
      url: `https://${current.host}/${current.projectPath}/-/merge_requests/${num}`,
      host: current.host,
      projectPath: current.projectPath,
      iid: String(num),
    };
  }
  return { error: "Provide an MR url or number." };
}

/**
 * The work tree's top-level directory for `cwd`, or `cwd` itself when it is not
 * inside a repo. Git reports diff paths relative to this root, so every local
 * read/stage/open must resolve against it rather than a subdirectory cwd.
 */
export async function resolveRepoRoot(exec: Exec, cwd: string): Promise<string> {
  const r = await exec("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
  const root = r.stdout.trim();
  return r.code === 0 && root ? root : cwd;
}

async function hasCommits(exec: Exec, cwd: string): Promise<boolean> {
  const r = await exec("git", ["-C", cwd, "rev-parse", "--verify", "HEAD"]);
  return r.code === 0;
}

export interface LocalDiffOptions {
  /** What to compare. Defaults to "uncommitted". */
  diffType?: LocalDiffType;
  /** Base ref (branch or commit) for diffType "branch". Defaults to the repo's default branch. */
  base?: string;
  /** When true, re-run diffs ignoring whitespace-only changes (`git diff -w`). */
  hideWhitespace?: boolean;
}

/** Resolve the repository's default branch (origin/HEAD, else main/master). */
async function resolveDefaultBranch(
  exec: Exec,
  gitArgs: (a: string[]) => string[],
): Promise<string | null> {
  const head = await exec("git", gitArgs(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]));
  if (head.code === 0) {
    const ref = head.stdout.trim().replace(/^refs\/remotes\//, "");
    if (ref) return ref;
  }
  for (const cand of ["main", "master"]) {
    const r = await exec("git", gitArgs(["rev-parse", "--verify", "--quiet", cand]));
    if (r.code === 0 && r.stdout.trim()) return cand;
  }
  return null;
}

async function emptyTreeHash(exec: Exec, gitArgs: (a: string[]) => string[]): Promise<string> {
  const r = await exec("git", gitArgs(["hash-object", "-t", "tree", "/dev/null"]));
  return r.stdout.trim();
}

export const MAX_UNTRACKED_FILES = 200;
const UNTRACKED_DIFF_CONCURRENCY = 8;

function pathDepth(p: string): number {
  return p.split("/").length;
}

/**
 * Untracked files to diff, capped so an un-ignored build dir (e.g. `target/`,
 * `node_modules/`) can't stall the review. Shallow paths win: build output nests
 * deep, hand-written sources rarely do.
 */
export function selectUntracked(files: string[], max = MAX_UNTRACKED_FILES): { included: string[]; omitted: number } {
  if (files.length <= max) return { included: files, omitted: 0 };
  const kept = new Set(
    files
      .map((f, i) => ({ f, i, depth: pathDepth(f) }))
      .sort((a, b) => a.depth - b.depth || a.i - b.i)
      .slice(0, max)
      .map((e) => e.f),
  );
  return { included: files.filter((f) => kept.has(f)), omitted: files.length - kept.size };
}

async function mapConcurrent<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Appends untracked-file diffs to `parts`; returns how many files were omitted by the cap. */
async function collectUntracked(
  exec: Exec,
  gitArgs: (a: string[]) => string[],
  parts: string[],
): Promise<number> {
  const untracked = await exec("git", gitArgs(["ls-files", "--others", "--exclude-standard"]));
  const files = untracked.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  const { included, omitted } = selectUntracked(files);
  // --no-index exits non-zero when files differ; that's expected.
  const diffs = await mapConcurrent(included, UNTRACKED_DIFF_CONCURRENCY, (f) =>
    exec("git", gitArgs(["diff", "--no-index", "--", "/dev/null", f])),
  );
  for (const d of diffs) {
    if (d.stdout.trim()) parts.push(d.stdout.replace(/\n$/, ""));
  }
  return omitted;
}

/**
 * Gather a local (git) diff. The `diffType` selects what to compare, mirroring
 * plannotator's diff-type picker:
 *   - uncommitted (default): working tree vs HEAD, plus untracked files
 *   - staged: index vs HEAD
 *   - unstaged: working tree vs index, plus untracked files
 *   - last-commit: the most recent commit (HEAD~1..HEAD)
 *   - branch: committed changes on this branch vs `base` (default branch)
 */
export async function gatherLocalDiff(
  exec: Exec,
  cwd: string,
  options: LocalDiffOptions = {},
): Promise<ReviewSource> {
  const gitArgs = (args: string[]) => ["-C", cwd, "-c", "core.quotePath=false", ...args];
  const diffType: LocalDiffType = options.diffType ?? "uncommitted";
  // `-w` (--ignore-all-space) drops whitespace-only changes from tracked diffs.
  const ws = options.hideWhitespace ? ["-w"] : [];

  const isRepo = await exec("git", gitArgs(["rev-parse", "--is-inside-work-tree"]));
  if (isRepo.code !== 0) {
    throw new Error("Not inside a git repository.");
  }

  const committed = await hasCommits(exec, cwd);
  const branch = await exec("git", gitArgs(["rev-parse", "--abbrev-ref", "HEAD"]));
  const branchName = branch.stdout.trim() || "unknown";
  const defaultBranch = (await resolveDefaultBranch(exec, gitArgs)) ?? undefined;
  const parts: string[] = [];
  let title: string;
  let resolvedBase: string | undefined;
  let omittedUntracked = 0;

  if (diffType === "staged") {
    const cmp = committed ? "HEAD" : await emptyTreeHash(exec, gitArgs);
    const staged = await exec("git", gitArgs(["diff", ...ws, "--cached", cmp]));
    if (staged.stdout.trim()) parts.push(staged.stdout.replace(/\n$/, ""));
    title = `Staged changes on ${branchName}`;
  } else if (diffType === "unstaged") {
    const unstaged = await exec("git", gitArgs(["diff", ...ws]));
    if (unstaged.stdout.trim()) parts.push(unstaged.stdout.replace(/\n$/, ""));
    omittedUntracked = await collectUntracked(exec, gitArgs, parts);
    title = `Unstaged changes on ${branchName}`;
  } else if (diffType === "last-commit") {
    if (!committed) {
      throw new Error("No commits yet — nothing to show for the last commit.");
    }
    const hasParent = await exec("git", gitArgs(["rev-parse", "--verify", "--quiet", "HEAD~1"]));
    const range = hasParent.code === 0 ? "HEAD~1" : await emptyTreeHash(exec, gitArgs);
    const last = await exec("git", gitArgs(["diff", ...ws, range, "HEAD"]));
    if (last.stdout.trim()) parts.push(last.stdout.replace(/\n$/, ""));
    title = `Last commit on ${branchName}`;
  } else if (diffType === "branch") {
    if (!committed) {
      throw new Error("No commits yet — nothing to compare against a base branch.");
    }
    const base = options.base?.trim() || defaultBranch;
    if (!base) {
      throw new Error(
        "Could not determine a base branch. Pass --base <branch|commit> to compare against.",
      );
    }
    const verify = await exec("git", gitArgs(["rev-parse", "--verify", "--quiet", base]));
    if (verify.code !== 0 || !verify.stdout.trim()) {
      throw new Error(`Base ref "${base}" not found.`);
    }
    resolvedBase = base;
    // Three-dot: diff from the merge-base of <base> and HEAD, i.e. this branch's work.
    const d = await exec("git", gitArgs(["diff", ...ws, `${base}...HEAD`]));
    if (d.stdout.trim()) parts.push(d.stdout.replace(/\n$/, ""));
    title = `${branchName} vs ${base}`;
  } else {
    // uncommitted (default)
    if (committed) {
      const tracked = await exec("git", gitArgs(["diff", ...ws, "HEAD"]));
      if (tracked.stdout.trim()) parts.push(tracked.stdout.replace(/\n$/, ""));
    } else {
      const tree = await emptyTreeHash(exec, gitArgs);
      if (tree) {
        const tracked = await exec("git", gitArgs(["diff", ...ws, tree]));
        if (tracked.stdout.trim()) parts.push(tracked.stdout.replace(/\n$/, ""));
      }
    }
    omittedUntracked = await collectUntracked(exec, gitArgs, parts);
    title = `Uncommitted changes on ${branchName}`;
  }

  return {
    kind: "local",
    title,
    diffText: parts.join("\n"),
    git: {
      diffType,
      base: resolvedBase,
      branchName,
      defaultBranch,
      hideWhitespace: !!options.hideWhitespace,
      ...(omittedUntracked > 0 ? { omittedUntracked } : {}),
    },
  };
}

export interface GitCommit {
  /** Full commit SHA — usable as a diff base. */
  hash: string;
  /** Abbreviated SHA for display. */
  shortHash: string;
  /** First line of the commit message. */
  subject: string;
  /** Author name. */
  author: string;
  /** Human-readable relative date, e.g. "2 hours ago". */
  date: string;
}

export interface GitCommitsInfo {
  commits: GitCommit[];
  branches: string[];
}

// A unit-separator can't appear in git's formatted fields, so it safely
// delimits them (a subject could contain tabs/pipes, but never \x1f).
const COMMIT_FIELD_SEP = "\x1f";

/** Walk HEAD's ancestry and return the most recent commits (newest first). */
export async function listRecentCommits(
  exec: Exec,
  cwd: string,
  limit = 20,
): Promise<GitCommit[]> {
  const gitArgs = (args: string[]) => ["-C", cwd, "-c", "core.quotePath=false", ...args];
  const fmt = ["%H", "%h", "%s", "%an", "%cr"].join(COMMIT_FIELD_SEP);
  const r = await exec("git", gitArgs(["log", `--max-count=${limit}`, `--pretty=format:${fmt}`, "HEAD"]));
  if (r.code !== 0) return [];
  const out: GitCommit[] = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const parts = line.split(COMMIT_FIELD_SEP);
    if (parts.length < 5) continue;
    // hash/shortHash are fixed at the start, author/date at the end; rejoin the
    // middle in case a subject somehow contained the separator.
    const hash = parts[0];
    const shortHash = parts[1];
    const date = parts[parts.length - 1];
    const author = parts[parts.length - 2];
    const subject = parts.slice(2, parts.length - 2).join(COMMIT_FIELD_SEP);
    out.push({ hash, shortHash, subject, author, date });
  }
  return out;
}

/** List local + remote branch names (short form), sorted; excludes HEAD refs. */
export async function listBranches(exec: Exec, cwd: string): Promise<string[]> {
  const gitArgs = (args: string[]) => ["-C", cwd, "-c", "core.quotePath=false", ...args];
  const r = await exec(
    "git",
    gitArgs(["for-each-ref", "--format=%(refname)\t%(refname:short)", "refs/heads", "refs/remotes"]),
  );
  if (r.code !== 0) return [];
  const out: string[] = [];
  for (const line of r.stdout.split("\n")) {
    const [fullRef, shortName] = line.split("\t");
    if (!fullRef || !shortName) continue;
    if (shortName.endsWith("/HEAD")) continue;
    out.push(shortName);
  }
  out.sort();
  return out;
}

/** Gather recent commits + branch names for the base picker. */
export async function listGitCommitsAndBranches(
  exec: Exec,
  cwd: string,
  limit = 20,
): Promise<GitCommitsInfo> {
  const [commits, branches] = await Promise.all([
    listRecentCommits(exec, cwd, limit),
    listBranches(exec, cwd),
  ]);
  return { commits, branches };
}

export interface FileContentResult {
  /** Full file text, or null when the file is binary or absent at this ref. */
  content: string | null;
  binary: boolean;
}

/** Where to read a given side of a file from, derived from the diff type. */
type ReadSpec = { kind: "worktree" } | { kind: "index" } | { kind: "ref"; ref: string };

function readSpecFor(diffType: LocalDiffType, side: "old" | "new", base?: string): ReadSpec {
  if (side === "new") {
    if (diffType === "uncommitted" || diffType === "unstaged") return { kind: "worktree" };
    if (diffType === "staged") return { kind: "index" };
    return { kind: "ref", ref: "HEAD" }; // last-commit, branch
  }
  // old side
  if (diffType === "uncommitted" || diffType === "staged") return { kind: "ref", ref: "HEAD" };
  if (diffType === "unstaged") return { kind: "index" };
  if (diffType === "last-commit") return { kind: "ref", ref: "HEAD~1" };
  return { kind: "ref", ref: base || "HEAD" }; // branch old = base
}

/**
 * Read the full text of one side of a file, resolving the correct ref from the
 * active diff type/base. `new` reads the working tree (or index/ref for
 * committed types); `old` reads the prior ref via `git show`. Returns
 * `{ content: null }` when the file is absent at that ref, and `{ binary: true }`
 * for binary content. Worktree reads are constrained to inside `cwd`.
 */
export async function readFileContent(
  exec: Exec,
  cwd: string,
  opts: LocalDiffOptions,
  filePath: string,
  side: "old" | "new",
): Promise<FileContentResult> {
  const diffType: LocalDiffType = opts.diffType ?? "uncommitted";
  // Path safety (mirrors the HTML source server): the path must resolve inside
  // the repo root — reject `..` traversal and absolute paths pointing elsewhere.
  // Applied to every read (worktree and git-show) so nothing can escape.
  const abs = isAbsolute(filePath) ? filePath : resolve(cwd, filePath);
  const rel = relative(cwd, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Path escapes the repository root.");
  }

  const spec = readSpecFor(diffType, side, opts.base);

  if (spec.kind === "worktree") {
    let buf: Buffer;
    try {
      buf = await readFile(abs);
    } catch {
      return { content: null, binary: false };
    }
    if (buf.includes(0)) return { content: null, binary: true };
    return { content: buf.toString("utf8"), binary: false };
  }

  const gitArgs = (args: string[]) => ["-C", cwd, "-c", "core.quotePath=false", ...args];
  // Use the repo-relative path (with a leading ./ stripped) for git's pathspec.
  const gitPath = rel.split(sep).join("/");
  const target = spec.kind === "index" ? `:${gitPath}` : `${spec.ref}:${gitPath}`;
  const r = await exec("git", gitArgs(["show", target]));
  if (r.code !== 0) return { content: null, binary: false };
  if (r.stdout.includes("\u0000")) return { content: null, binary: true };
  return { content: r.stdout, binary: false };
}

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  tiff: "image/tiff",
  tif: "image/tiff",
  avif: "image/avif",
};

/** Whether a path looks like an image we can render in the diff viewer. */
export function isImagePath(filePath: string): boolean {
  return mimeForImagePath(filePath) !== null;
}

/** MIME type for an image path, or null when the extension is not an image. */
export function mimeForImagePath(filePath: string): string | null {
  const lastDot = filePath.lastIndexOf(".");
  if (lastDot === -1) return null;
  const ext = filePath.slice(lastDot + 1).toLowerCase();
  return IMAGE_MIME[ext] ?? null;
}

export interface FileImageResult {
  /** Raw image bytes, or null when the file is absent at this ref. */
  data: Buffer | null;
  /** MIME type derived from the file extension. */
  mime: string;
}

const pexecFile = promisify(execFile);

/**
 * Read the raw bytes of one side of an image file, resolving the correct ref
 * from the active diff type/base (mirrors {@link readFileContent} but returns
 * binary `Buffer`s instead of decoded text). `new` reads the working tree (or
 * index/ref for committed types); `old` reads the prior ref via `git show`.
 * Returns `{ data: null }` when the file is absent at that ref (added/deleted
 * side). Reads are constrained to inside `cwd`.
 */
export async function readFileImage(
  cwd: string,
  opts: LocalDiffOptions,
  filePath: string,
  side: "old" | "new",
): Promise<FileImageResult> {
  const diffType: LocalDiffType = opts.diffType ?? "uncommitted";
  const mime = mimeForImagePath(filePath) ?? "application/octet-stream";
  const abs = isAbsolute(filePath) ? filePath : resolve(cwd, filePath);
  const rel = relative(cwd, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Path escapes the repository root.");
  }

  const spec = readSpecFor(diffType, side, opts.base);

  if (spec.kind === "worktree") {
    try {
      return { data: await readFile(abs), mime };
    } catch {
      return { data: null, mime };
    }
  }

  const gitPath = rel.split(sep).join("/");
  const target = spec.kind === "index" ? `:${gitPath}` : `${spec.ref}:${gitPath}`;
  try {
    const r = await pexecFile(
      "git",
      ["-C", cwd, "-c", "core.quotePath=false", "show", target],
      { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
    );
    return { data: r.stdout, mime };
  } catch {
    return { data: null, mime };
  }
}

/**
 * Resolve `filePath` to a repo-relative POSIX pathspec, rejecting anything that
 * escapes `cwd` (no `..` traversal, no absolute path pointing elsewhere). Mirrors
 * the guard in {@link readFileContent}.
 */
function repoRelativePath(cwd: string, filePath: string): string {
  const abs = isAbsolute(filePath) ? filePath : resolve(cwd, filePath);
  const rel = relative(cwd, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Path escapes the repository root.");
  }
  return rel.split(sep).join("/");
}

/**
 * Stage (`git add -- <path>`) or unstage (`git reset -q HEAD -- <path>`) a single
 * file. Path is validated to stay inside `cwd`. Throws on a non-zero git exit.
 */
export async function stageFile(
  exec: Exec,
  cwd: string,
  filePath: string,
  staged: boolean,
): Promise<void> {
  const gitPath = repoRelativePath(cwd, filePath);
  const gitArgs = (args: string[]) => ["-C", cwd, "-c", "core.quotePath=false", ...args];
  const r = staged
    ? await exec("git", gitArgs(["add", "--", gitPath]))
    : await exec("git", gitArgs(["reset", "-q", "HEAD", "--", gitPath]));
  if (r.code !== 0) {
    throw new Error(`git ${staged ? "add" : "reset"} failed: ${r.stderr.trim() || "unknown error"}`);
  }
}

interface GhPrView {
  title?: string;
  number?: number;
  body?: string;
  author?: { login?: string };
  baseRefName?: string;
  headRefName?: string;
}

export interface PrListItem {
  number: number;
  title: string;
  author: string;
  baseRefName: string;
  headRefName: string;
  url: string;
}

interface GhPrListItem {
  number?: number;
  title?: string;
  author?: { login?: string };
  baseRefName?: string;
  headRefName?: string;
  url?: string;
}

/**
 * List the repo's open pull requests via `gh pr list`. Mirrors plannotator's
 * `fetchGhPRList` (adapted to our `{ number, title, author, baseRefName,
 * headRefName, url }` shape and scoped to open PRs per §9). Returns `[]` on any
 * `gh` failure so the picker degrades gracefully.
 */
export async function listGitHubPRs(
  exec: Exec,
  target: GitHubTarget,
): Promise<PrListItem[]> {
  const m = target.url.match(GITHUB_PR_RE);
  if (!m) return [];
  const repo = `${m[1]}/${m[2]}`;
  const r = await exec("gh", [
    "pr",
    "list",
    "--repo",
    repo,
    "--json",
    "number,title,author,baseRefName,headRefName,url",
    "--limit",
    "30",
    "--state",
    "open",
  ]);
  if (r.code !== 0) return [];
  let raw: GhPrListItem[];
  try {
    raw = JSON.parse(r.stdout) as GhPrListItem[];
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: PrListItem[] = [];
  for (const pr of raw) {
    if (typeof pr.number !== "number" || typeof pr.url !== "string") continue;
    out.push({
      number: pr.number,
      title: pr.title ?? "",
      author: pr.author?.login ?? "",
      baseRefName: pr.baseRefName ?? "",
      headRefName: pr.headRefName ?? "",
      url: pr.url,
    });
  }
  return out;
}

interface GitLabMrListItem {
  iid?: number;
  title?: string;
  author?: { username?: string };
  target_branch?: string;
  source_branch?: string;
  web_url?: string;
}

/**
 * List the project's open merge requests via the GitLab REST API. Plannotator
 * leaves GitLab PR-listing unimplemented; we reuse our REST path (the same one
 * `gatherGitLabDiff` uses) rather than shelling out to `glab`, for consistency
 * with the rest of our GitLab support. Returns `[]` without a token or on error.
 */
export async function listGitLabMRs(
  target: GitLabTarget,
  signal?: AbortSignal,
): Promise<PrListItem[]> {
  const token = gitlabToken();
  if (!token) return [];
  const url =
    `https://${target.host}/api/v4/projects/${encodeURIComponent(target.projectPath)}` +
    `/merge_requests?state=opened&per_page=30&order_by=updated_at`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { "PRIVATE-TOKEN": token }, signal });
  } catch {
    return [];
  }
  if (!res.ok) return [];
  let raw: GitLabMrListItem[];
  try {
    raw = (await res.json()) as GitLabMrListItem[];
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: PrListItem[] = [];
  for (const mr of raw) {
    if (typeof mr.iid !== "number" || typeof mr.web_url !== "string") continue;
    out.push({
      number: mr.iid,
      title: mr.title ?? "",
      author: mr.author?.username ?? "",
      baseRefName: mr.target_branch ?? "",
      headRefName: mr.source_branch ?? "",
      url: mr.web_url,
    });
  }
  return out;
}

/** Resolve a GitHub repo's default branch via `gh repo view`; undefined on failure. */
async function resolveGitHubDefaultBranch(
  exec: Exec,
  url: string,
): Promise<string | undefined> {
  const m = url.match(GITHUB_PR_RE);
  if (!m) return undefined;
  const repo = `${m[1]}/${m[2]}`;
  const r = await exec("gh", [
    "repo",
    "view",
    repo,
    "--json",
    "defaultBranchRef",
    "--jq",
    ".defaultBranchRef.name",
  ]);
  if (r.code === 0) {
    const name = r.stdout.trim();
    if (name) return name;
  }
  return undefined;
}

/** Fetch a GitHub PR diff and metadata via the `gh` CLI. */
export async function gatherGitHubDiff(
  exec: Exec,
  target: GitHubTarget,
): Promise<ReviewSource> {
  const which = await exec("gh", ["--version"]);
  if (which.code !== 0) {
    throw new Error(
      "GitHub CLI `gh` is required to review pull requests. Install it from https://cli.github.com and run `gh auth login`.",
    );
  }

  const diff = await exec("gh", ["pr", "diff", target.url]);
  if (diff.code !== 0) {
    throw new Error(`gh pr diff failed: ${diff.stderr.trim() || "unknown error"}`);
  }

  let meta: GhPrView = {};
  const view = await exec("gh", [
    "pr",
    "view",
    target.url,
    "--json",
    "title,number,body,author,baseRefName,headRefName",
  ]);
  if (view.code === 0) {
    try {
      meta = JSON.parse(view.stdout) as GhPrView;
    } catch {
      meta = {};
    }
  }

  const num = meta.number ? `#${meta.number}` : "";
  const title = meta.title
    ? `GitHub PR ${num}: ${meta.title}`.trim()
    : `GitHub PR ${target.url}`;

  const defaultBranch = await resolveGitHubDefaultBranch(exec, target.url);
  const baseRefName = meta.baseRefName;
  const headRefName = meta.headRefName;

  return {
    kind: "github",
    title,
    description: meta.body?.trim() || undefined,
    url: target.url,
    diffText: diff.stdout.replace(/\n$/, ""),
    pr: {
      baseRefName,
      headRefName,
      defaultBranch,
      stacked: detectStacked(baseRefName, defaultBranch),
    },
  };
}

function gitlabToken(): string | undefined {
  return (
    process.env.GITLAB_TOKEN ||
    process.env.GITLAB_API_TOKEN ||
    process.env.GL_TOKEN ||
    process.env.CI_JOB_TOKEN ||
    undefined
  );
}

interface GitLabMr {
  title?: string;
  description?: string;
  iid?: number;
  author?: { username?: string };
  target_branch?: string;
  source_branch?: string;
}

/** Fetch a GitLab MR diff and metadata via the REST API. */
export async function gatherGitLabDiff(
  target: GitLabTarget,
  signal?: AbortSignal,
): Promise<ReviewSource> {
  const token = gitlabToken();
  if (!token) {
    throw new Error(
      "A GitLab token is required to review merge requests. Set GITLAB_TOKEN (api scope) in your environment.",
    );
  }

  const base = `https://${target.host}/api/v4/projects/${encodeURIComponent(target.projectPath)}/merge_requests/${target.iid}`;
  const headers = { "PRIVATE-TOKEN": token };

  const mrRes = await fetch(base, { headers, signal });
  if (!mrRes.ok) {
    throw new Error(
      `GitLab API error fetching MR (${mrRes.status} ${mrRes.statusText}). Check the URL and token permissions.`,
    );
  }
  const mr = (await mrRes.json()) as GitLabMr;

  const changesRes = await fetch(`${base}/changes`, { headers, signal });
  if (!changesRes.ok) {
    throw new Error(
      `GitLab API error fetching MR changes (${changesRes.status} ${changesRes.statusText}).`,
    );
  }
  const changesPayload = (await changesRes.json()) as { changes?: GitLabChange[] };
  const changes = changesPayload.changes ?? [];

  let defaultBranch: string | undefined;
  const projRes = await fetch(
    `https://${target.host}/api/v4/projects/${encodeURIComponent(target.projectPath)}`,
    { headers, signal },
  );
  if (projRes.ok) {
    const proj = (await projRes.json()) as { default_branch?: string };
    defaultBranch = proj.default_branch || undefined;
  }

  const title = mr.title
    ? `GitLab MR !${target.iid}: ${mr.title}`
    : `GitLab MR ${target.url}`;

  const baseRefName = mr.target_branch;
  const headRefName = mr.source_branch;

  return {
    kind: "gitlab",
    title,
    description: mr.description?.trim() || undefined,
    url: target.url,
    diffText: gitlabChangesToUnifiedDiff(changes),
    pr: {
      baseRefName,
      headRefName,
      defaultBranch,
      stacked: detectStacked(baseRefName, defaultBranch),
    },
  };
}
