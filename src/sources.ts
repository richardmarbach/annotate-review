import { gitlabChangesToUnifiedDiff, type GitLabChange } from "./diff.ts";
import type { LocalDiffType, ReviewSource } from "./types.ts";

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

async function hasCommits(exec: Exec, cwd: string): Promise<boolean> {
  const r = await exec("git", ["-C", cwd, "rev-parse", "--verify", "HEAD"]);
  return r.code === 0;
}

export interface LocalDiffOptions {
  /** What to compare. Defaults to "uncommitted". */
  diffType?: LocalDiffType;
  /** Base ref (branch or commit) for diffType "branch". Defaults to the repo's default branch. */
  base?: string;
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

async function collectUntracked(
  exec: Exec,
  gitArgs: (a: string[]) => string[],
  parts: string[],
): Promise<void> {
  const untracked = await exec("git", gitArgs(["ls-files", "--others", "--exclude-standard"]));
  const files = untracked.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  for (const f of files) {
    // --no-index exits non-zero when files differ; that's expected.
    const d = await exec("git", gitArgs(["diff", "--no-index", "--", "/dev/null", f]));
    if (d.stdout.trim()) parts.push(d.stdout.replace(/\n$/, ""));
  }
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

  const isRepo = await exec("git", gitArgs(["rev-parse", "--is-inside-work-tree"]));
  if (isRepo.code !== 0) {
    throw new Error("Not inside a git repository.");
  }

  const committed = await hasCommits(exec, cwd);
  const branch = await exec("git", gitArgs(["rev-parse", "--abbrev-ref", "HEAD"]));
  const branchName = branch.stdout.trim() || "unknown";
  const parts: string[] = [];
  let title: string;

  if (diffType === "staged") {
    const cmp = committed ? "HEAD" : await emptyTreeHash(exec, gitArgs);
    const staged = await exec("git", gitArgs(["diff", "--cached", cmp]));
    if (staged.stdout.trim()) parts.push(staged.stdout.replace(/\n$/, ""));
    title = `Staged changes on ${branchName}`;
  } else if (diffType === "unstaged") {
    const unstaged = await exec("git", gitArgs(["diff"]));
    if (unstaged.stdout.trim()) parts.push(unstaged.stdout.replace(/\n$/, ""));
    await collectUntracked(exec, gitArgs, parts);
    title = `Unstaged changes on ${branchName}`;
  } else if (diffType === "last-commit") {
    if (!committed) {
      throw new Error("No commits yet — nothing to show for the last commit.");
    }
    const hasParent = await exec("git", gitArgs(["rev-parse", "--verify", "--quiet", "HEAD~1"]));
    const range = hasParent.code === 0 ? "HEAD~1" : await emptyTreeHash(exec, gitArgs);
    const last = await exec("git", gitArgs(["diff", range, "HEAD"]));
    if (last.stdout.trim()) parts.push(last.stdout.replace(/\n$/, ""));
    title = `Last commit on ${branchName}`;
  } else if (diffType === "branch") {
    if (!committed) {
      throw new Error("No commits yet — nothing to compare against a base branch.");
    }
    const base = options.base?.trim() || (await resolveDefaultBranch(exec, gitArgs));
    if (!base) {
      throw new Error(
        "Could not determine a base branch. Pass --base <branch|commit> to compare against.",
      );
    }
    const verify = await exec("git", gitArgs(["rev-parse", "--verify", "--quiet", base]));
    if (verify.code !== 0 || !verify.stdout.trim()) {
      throw new Error(`Base ref "${base}" not found.`);
    }
    // Three-dot: diff from the merge-base of <base> and HEAD, i.e. this branch's work.
    const d = await exec("git", gitArgs(["diff", `${base}...HEAD`]));
    if (d.stdout.trim()) parts.push(d.stdout.replace(/\n$/, ""));
    title = `${branchName} vs ${base}`;
  } else {
    // uncommitted (default)
    if (committed) {
      const tracked = await exec("git", gitArgs(["diff", "HEAD"]));
      if (tracked.stdout.trim()) parts.push(tracked.stdout.replace(/\n$/, ""));
    } else {
      const tree = await emptyTreeHash(exec, gitArgs);
      if (tree) {
        const tracked = await exec("git", gitArgs(["diff", tree]));
        if (tracked.stdout.trim()) parts.push(tracked.stdout.replace(/\n$/, ""));
      }
    }
    await collectUntracked(exec, gitArgs, parts);
    title = `Uncommitted changes on ${branchName}`;
  }

  return {
    kind: "local",
    title,
    diffText: parts.join("\n"),
  };
}

interface GhPrView {
  title?: string;
  number?: number;
  body?: string;
  author?: { login?: string };
  baseRefName?: string;
  headRefName?: string;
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

  return {
    kind: "github",
    title,
    description: meta.body?.trim() || undefined,
    url: target.url,
    diffText: diff.stdout.replace(/\n$/, ""),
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

  const title = mr.title
    ? `GitLab MR !${target.iid}: ${mr.title}`
    : `GitLab MR ${target.url}`;

  return {
    kind: "gitlab",
    title,
    description: mr.description?.trim() || undefined,
    url: target.url,
    diffText: gitlabChangesToUnifiedDiff(changes),
  };
}
