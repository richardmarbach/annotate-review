import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BorderedLoader,
  type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import type { ParsedDiff, ReviewResult, ReviewSource } from "../types.ts";
import { resolveNvimEditor, type NvimCommand } from "./detect.ts";
import { buildReviewSpec, parseReviewResult, type ReviewMode } from "./spec.ts";

const PLUGIN_PATH = join(dirname(fileURLToPath(import.meta.url)), "plugin.lua");

export interface NvimReviewOptions {
  /** Explicit nvim command from `--nvim-cmd`; overrides `$EDITOR`/`$VISUAL`. */
  nvimCmd?: string;
  /**
   * Render mode. "edit" (local git) opens native editable diffs over real
   * files; "unified" (PR/MR) keeps read-only scratch diffs. Defaults to
   * "unified".
   */
  mode?: ReviewMode;
  /** Repo root for edit mode's real-file opens. */
  cwd?: string;
  /** Fetch the full old-side text of a file (edit mode only). */
  oldContent?: (path: string) => Promise<string | null>;
}

/**
 * Outcome of an nvim review attempt. `ok: false` means the surface could not be
 * used (no TTY, launch failure) and the caller should fall back to the built-in
 * TUI; `ok: true` carries the review (or null for a cancel).
 */
export type NvimReviewOutcome =
  | { ok: true; result: ReviewResult | null }
  | { ok: false; reason: string };

/**
 * Hand pi's terminal to Neovim, wait for it to close, then reclaim and redraw.
 * Mirrors pi's own external-editor flow (`ui.stop()` → inherit the TTY →
 * `ui.start()` + full redraw). Resolves with the child's exit code, or null on
 * a spawn error.
 */
function handoff(
  tui: TUI,
  cmd: string,
  argv: string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<number | null> {
  return new Promise((resolve) => {
    tui.stop();
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      tui.start();
      tui.requestRender(true);
      resolve(code);
    };
    const onAbort = () => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    };
    const child = spawn(cmd, argv, {
      stdio: "inherit",
      env,
      shell: process.platform === "win32",
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code ?? 0));
  });
}

/**
 * Run a diff review inside Neovim. Writes a spec + the plugin to a per-review
 * temp dir, hands the terminal to nvim, then reads back `result.json`. Any
 * failure to launch is reported via `ok: false` so the caller can fall back to
 * the built-in TUI rather than aborting the review.
 */
export async function runNvimReview(
  ctx: ExtensionCommandContext,
  source: ReviewSource,
  parsed: ParsedDiff,
  opts: NvimReviewOptions = {},
): Promise<NvimReviewOutcome> {
  if (ctx.mode !== "tui") {
    return { ok: false, reason: "Neovim review requires an interactive terminal." };
  }

  const nvim: NvimCommand = resolveNvimEditor(process.env, opts.nvimCmd) ?? {
    cmd: "nvim",
    args: [],
  };

  const dir = await mkdtemp(join(tmpdir(), "annotate-review-"));
  const specPath = join(dir, "spec.json");
  const resultPath = join(dir, "result.json");
  const mode: ReviewMode = opts.mode ?? "unified";

  try {
    const spec = await buildReviewSpec(source, parsed, {
      mode,
      cwd: opts.cwd,
      oldContent: opts.oldContent,
    });
    await writeFile(specPath, JSON.stringify(spec), "utf8");

    // Edit mode edits real files, so the user deserves swap/undo protection;
    // unified mode is read-only scratch, so keep `-n`/`noswapfile`.
    const argv = [
      ...nvim.args,
      ...(mode === "edit" ? [] : ["-n", "--cmd", "set noswapfile"]),
      "-c",
      "lua dofile(vim.env.ANNOTATE_REVIEW_PLUGIN)",
    ];
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ANNOTATE_REVIEW_PLUGIN: PLUGIN_PATH,
      ANNOTATE_REVIEW_SPEC: specPath,
      ANNOTATE_REVIEW_RESULT: resultPath,
    };

    return await ctx.ui.custom<NvimReviewOutcome>((tui, theme, _kb, done) => {
      const loader = new BorderedLoader(
        tui,
        theme,
        "Reviewing in Neovim — submit there (\u2318 :qa to cancel)…",
      );
      void (async () => {
        let outcome: NvimReviewOutcome;
        try {
          const code = await handoff(tui, nvim.cmd, argv, env, ctx.signal);
          if (code === null) {
            outcome = {
              ok: false,
              reason: `Could not launch Neovim (${nvim.cmd}).`,
            };
          } else {
            let raw = "";
            try {
              raw = await readFile(resultPath, "utf8");
            } catch {
              raw = "";
            }
            outcome = { ok: true, result: raw.trim() ? parseReviewResult(raw) : null };
          }
        } catch (err) {
          outcome = {
            ok: false,
            reason: err instanceof Error ? err.message : String(err),
          };
        }
        done(outcome);
      })();
      return loader;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
