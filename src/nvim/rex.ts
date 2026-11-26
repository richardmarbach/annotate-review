import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, readFile, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNvimCommand, type NvimCommand } from "./detect.ts";

/** Runs a command and resolves with its output; never rejects. */
export type Run = (
  cmd: string,
  args: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;

export const runCommand: Run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { encoding: "utf8", timeout: 15_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stdout: stdout ?? "", stderr: stderr ?? (err?.message ?? "") });
    });
  });

export interface RexEnv {
  REX_SESSION?: string;
  REX_BLOCK?: string;
  ANNOTATE_REVIEW_REX?: string;
}

export interface RexTarget {
  /** A session ID, or a block ID standing in for its session until resolved. */
  session: string;
  /** The pane pi runs in, refocused when the review ends. */
  block?: string;
  /** True when `session` is still the pane's block ID (only `$REX_BLOCK` was set). */
  unresolved?: boolean;
}

/**
 * The Rex session to host the persistent review nvim in, or null when pi is not
 * running inside Rex (or `ANNOTATE_REVIEW_REX=0` opts out). Rex may set only
 * `$REX_BLOCK`; its `-s` accepts a block ID too, so that still counts.
 */
export function detectRex(env: RexEnv): RexTarget | null {
  const optOut = env.ANNOTATE_REVIEW_REX?.trim().toLowerCase();
  if (optOut === "0" || optOut === "false" || optOut === "off") return null;
  const session = env.REX_SESSION?.trim();
  const block = env.REX_BLOCK?.trim() || undefined;
  if (session) return { session, block };
  if (block) return { session: block, block, unresolved: true };
  return null;
}

/**
 * Swap a block ID for its session's ID so all panes in a session share one
 * review nvim. Keeps the block ID if rex can't tell us.
 */
export async function resolveSession(run: Run, rex: RexTarget): Promise<RexTarget> {
  if (!rex.unresolved) return rex;
  const r = await run("rex", ["window", "list", "-s", rex.session, "--json"]);
  let session: unknown;
  try {
    session = r.code === 0 ? JSON.parse(r.stdout)?.session_id : undefined;
  } catch {
    session = undefined;
  }
  return typeof session === "string" && session
    ? { session, block: rex.block }
    : rex;
}

/**
 * One review nvim per Rex session. Hashed so the path stays under the ~104-byte
 * unix socket limit on macOS's long `$TMPDIR`.
 */
export function socketPathFor(session: string, dir: string = tmpdir()): string {
  const id = createHash("sha256").update(session).digest("hex").slice(0, 12);
  return join(dir, `annotate-review-${id}.sock`);
}

export function socketAlive(path: string, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect(path);
    const finish = (ok: boolean) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once("connect", () => finish(true));
    sock.once("error", () => finish(false));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForSocket(path: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await socketAlive(path)) return true;
    await sleep(100);
  }
  return false;
}

/** The binary used as the `--server` RPC client (a wrapper may not support it). */
function clientCmd(nvim: NvimCommand): string {
  return isNvimCommand(nvim.cmd) ? nvim.cmd : "nvim";
}

/** Vimscript string/list literal: JSON's escapes are a subset of vim's `"…"`. */
function vimList(items: string[]): string {
  return JSON.stringify(items);
}

/**
 * Lua run inside the persistent nvim to start a review. Aborts any review still
 * in progress (its caller sees a cancel), then reloads the plugin so edits to
 * plugin.lua take effect without restarting nvim.
 */
export function startExpr(plugin: string, spec: string, result: string): string {
  const lua =
    "(function(a) local old = _G.AnnotateReview " +
    "if old and old.active then old.abort() end " +
    "local m = dofile(a[1]) m.start(a[2], a[3], { persistent = true }) " +
    "return m.active and 1 or 0 end)(_A)";
  return `luaeval(${JSON.stringify(lua)}, ${vimList([plugin, spec, result])})`;
}

export const ABORT_EXPR =
  'luaeval("(function() local m = _G.AnnotateReview if m and m.active then m.abort() end return 1 end)()")';

export async function remoteExpr(
  run: Run,
  nvim: NvimCommand,
  socket: string,
  expr: string,
): Promise<{ ok: boolean; output: string }> {
  const r = await run(clientCmd(nvim), ["--server", socket, "--remote-expr", expr]);
  return { ok: r.code === 0, output: (r.code === 0 ? r.stdout : r.stderr || r.stdout).trim() };
}

export interface ReviewNvim {
  socket: string;
  /** Rex block running nvim, for focusing. */
  block?: string;
  /** True when this call opened the tab. */
  created: boolean;
}

/**
 * Reuse the session's review nvim if its socket answers, otherwise open a new
 * Rex tab running `nvim --listen <socket>`. The tab outlives the review.
 */
export async function ensureReviewNvim(
  run: Run,
  rex: RexTarget,
  nvim: NvimCommand,
  cwd: string,
  label = "Review",
): Promise<ReviewNvim> {
  const socket = socketPathFor(rex.session);
  if (await socketAlive(socket)) {
    const r = await remoteExpr(run, nvim, socket, "$REX_BLOCK");
    return { socket, block: r.ok && r.output ? r.output : undefined, created: false };
  }
  try {
    await access(socket);
    await rm(socket, { force: true });
  } catch {
    /* no stale socket */
  }
  const created = await run("rex", [
    "window",
    "new",
    "-s",
    rex.session,
    label,
    "-c",
    cwd,
    "--json",
    "--",
    nvim.cmd,
    ...nvim.args,
    "--listen",
    socket,
  ]);
  if (created.code !== 0) {
    throw new Error(`rex window new failed: ${(created.stderr || created.stdout).trim()}`);
  }
  let block: string | undefined;
  try {
    block = JSON.parse(created.stdout)?.block_ids?.[0];
  } catch {
    block = undefined;
  }
  if (!(await waitForSocket(socket, 10_000))) {
    throw new Error(`Neovim did not start listening on ${socket}.`);
  }
  return { socket, block, created: true };
}

export async function focusBlock(run: Run, session: string, block?: string): Promise<void> {
  if (!block) return;
  await run("rex", ["focus", "-s", session, block]);
}

/**
 * Wait for the plugin's result file. Resolves with its text (empty = cancel),
 * or null when nvim went away or `signal` aborted first.
 */
export async function waitForResult(
  resultPath: string,
  socket: string,
  signal: AbortSignal,
  pollMs = 200,
): Promise<string | null> {
  let tick = 0;
  while (!signal.aborted) {
    try {
      return await readFile(resultPath, "utf8");
    } catch {
      /* not written yet */
    }
    if (++tick % 5 === 0 && !(await socketAlive(socket))) {
      try {
        return await readFile(resultPath, "utf8");
      } catch {
        return null;
      }
    }
    await sleep(pollMs);
  }
  return null;
}
