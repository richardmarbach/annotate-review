import { gitlabChangesToUnifiedDiff, type GitLabChange } from "./diff.ts";
import type { ReviewSource } from "./types.ts";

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

/** Gather uncommitted changes (tracked working-tree changes + untracked files). */
export async function gatherLocalDiff(exec: Exec, cwd: string): Promise<ReviewSource> {
  const gitArgs = (args: string[]) => ["-C", cwd, "-c", "core.quotePath=false", ...args];

  const isRepo = await exec("git", gitArgs(["rev-parse", "--is-inside-work-tree"]));
  if (isRepo.code !== 0) {
    throw new Error("Not inside a git repository.");
  }

  const parts: string[] = [];

  if (await hasCommits(exec, cwd)) {
    const tracked = await exec("git", gitArgs(["diff", "HEAD"]));
    if (tracked.stdout.trim()) parts.push(tracked.stdout.replace(/\n$/, ""));
  } else {
    // No commits yet: diff the working tree against the empty tree so each
    // tracked file shows once as a clean addition.
    const emptyTree = await exec("git", gitArgs(["hash-object", "-t", "tree", "/dev/null"]));
    const tree = emptyTree.stdout.trim();
    if (tree) {
      const tracked = await exec("git", gitArgs(["diff", tree]));
      if (tracked.stdout.trim()) parts.push(tracked.stdout.replace(/\n$/, ""));
    }
  }

  const untracked = await exec(
    "git",
    gitArgs(["ls-files", "--others", "--exclude-standard"]),
  );
  const untrackedFiles = untracked.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  for (const f of untrackedFiles) {
    // --no-index exits non-zero when files differ; that's expected.
    const d = await exec("git", gitArgs(["diff", "--no-index", "--", "/dev/null", f]));
    if (d.stdout.trim()) parts.push(d.stdout.replace(/\n$/, ""));
  }

  const branch = await exec("git", gitArgs(["rev-parse", "--abbrev-ref", "HEAD"]));
  const branchName = branch.stdout.trim() || "unknown";

  return {
    kind: "local",
    title: `Uncommitted changes on ${branchName}`,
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
