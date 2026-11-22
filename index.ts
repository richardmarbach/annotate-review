import {
  BorderedLoader,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { parseUnifiedDiff } from "./src/diff.ts";
import { formatFeedback } from "./src/feedback.ts";
import { ReviewComponent } from "./src/review-ui.ts";
import {
  type Exec,
  gatherGitHubDiff,
  gatherGitLabDiff,
  gatherLocalDiff,
  gatherPRFullStackDiff,
  getPRDiffScopeOptions,
  listGitCommitsAndBranches,
  listGitHubPRs,
  listGitLabMRs,
  parseTarget,
  prHasLocalCheckout,
  readFileContent,
  readFileImage,
  resolvePrSwitchTarget,
  resolveRepoRoot,
  stageFile,
} from "./src/sources.ts";
import type {
  LocalDiffType,
  ParsedDiff,
  ReviewResult,
  ReviewSource,
} from "./src/types.ts";
import { LOCAL_DIFF_TYPES } from "./src/types.ts";
import { formatHtmlFeedback } from "./src/html/feedback.ts";
import {
  gatherHtmlFromFile,
  gatherHtmlFromUrl,
  parseHtmlTarget,
} from "./src/html/source.ts";
import { startHtmlReviewServer } from "./src/html/server.ts";
import type { HtmlReviewResult, HtmlSource } from "./src/html/types.ts";
import { formatMarkdownFeedback } from "./src/markdown/feedback.ts";
import { markdownSourceToHtmlSource } from "./src/markdown/render.ts";
import {
  gatherMarkdownFromFile,
  gatherMarkdownFromUrl,
  isMarkdownPath,
  parseMarkdownTarget,
} from "./src/markdown/source.ts";
import type { MarkdownSource } from "./src/markdown/types.ts";
import { formatFolderFeedback } from "./src/folder/feedback.ts";
import {
  buildFolderIndex,
  type FolderTarget,
  parseFolderTarget,
} from "./src/folder/source.ts";
import { startFolderReviewServer } from "./src/folder/server.ts";
import type { FileIndex, FolderReviewResult } from "./src/folder/types.ts";
import { openBrowser } from "./src/web/browser.ts";
import { startReviewServer, type DiffProvider } from "./src/web/server.ts";
import { resolveNvimEditor } from "./src/nvim/detect.ts";
import { runNvimReview } from "./src/nvim/launch.ts";

interface ParsedArgs {
  web: boolean;
  tui: boolean;
  nvim: boolean;
  nvimCmd?: string;
  renderHtml: boolean;
  markdown: boolean;
  diffType?: LocalDiffType;
  base?: string;
  rest: string;
  error?: string;
}

/** Which surface drives a diff review. */
type ReviewSurface = "tui" | "web" | "nvim";

interface AnnotateLoaderLabels {
  opened: string;
  notOpened: string;
  status: string;
  loaderText: string;
}

const HTML_LOADER_LABELS: AnnotateLoaderLabels = {
  opened: "HTML artifact opened in your browser.",
  notOpened: "Could not open a browser. Open this URL to annotate:",
  status: "Annotating in browser…",
  loaderText: "Artifact open in browser — submit there, or press esc to cancel",
};

const MARKDOWN_LOADER_LABELS: AnnotateLoaderLabels = {
  opened: "Rendered markdown opened in your browser.",
  notOpened: "Could not open a browser. Open this URL to annotate:",
  status: "Annotating markdown in browser…",
  loaderText: "Markdown open in browser — submit there, or press esc to cancel",
};

const FOLDER_LOADER_LABELS: AnnotateLoaderLabels = {
  opened: "File browser opened in your browser.",
  notOpened: "Could not open a browser. Open this URL to browse files:",
  status: "Browsing files in browser…",
  loaderText: "File browser open — pick a file and annotate, or press esc to finish",
};

const DIFF_ALIASES: Record<string, LocalDiffType> = {
  uncommitted: "uncommitted",
  staged: "staged",
  cached: "staged",
  unstaged: "unstaged",
  "last-commit": "last-commit",
  last: "last-commit",
  branch: "branch",
};

export function parseArgs(raw: string): ParsedArgs {
  let web = false;
  let tui = false;
  let nvim = false;
  let nvimCmd: string | undefined;
  let renderHtml = false;
  let markdown = false;
  let diffType: LocalDiffType | undefined;
  let base: string | undefined;
  let error: string | undefined;
  const kept: string[] = [];

  const setDiff = (value: string) => {
    const mapped = DIFF_ALIASES[value];
    if (!mapped) {
      error = `Unknown --diff value "${value}". Use one of: ${LOCAL_DIFF_TYPES.join(", ")}.`;
      return;
    }
    diffType = mapped;
  };

  const tokens = raw.split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--web" || token === "-w") web = true;
    else if (token === "--tui") {
      web = false;
      tui = true;
    } else if (token === "--nvim" || token === "-n") nvim = true;
    else if (token.startsWith("--nvim-cmd=")) {
      nvimCmd = token.slice("--nvim-cmd=".length);
      nvim = true;
    } else if (token === "--nvim-cmd") {
      nvimCmd = tokens[++i] ?? "";
      nvim = true;
    } else if (token === "--render-html") renderHtml = true;
    else if (token === "--markdown") markdown = true;
    else if (token.startsWith("--diff=")) setDiff(token.slice("--diff=".length));
    else if (token === "--diff") setDiff(tokens[++i] ?? "");
    else if (token.startsWith("--base=")) base = token.slice("--base=".length);
    else if (token === "--base") base = tokens[++i] ?? "";
    // Shorthand flags for diff types.
    else if (token === "--staged" || token === "--cached") diffType = "staged";
    else if (token === "--unstaged") diffType = "unstaged";
    else if (token === "--last-commit") diffType = "last-commit";
    else if (token === "--branch") diffType = "branch";
    else kept.push(token);
  }

  // Supplying a base implies a branch comparison.
  if (base && !diffType) diffType = "branch";

  // The browser and Neovim surfaces are mutually exclusive.
  if (web && nvim) {
    error = error ?? "Choose one review surface: --web or --nvim, not both.";
  }

  return { web, tui, nvim, nvimCmd, renderHtml, markdown, diffType, base, rest: kept.join(" "), error };
}

/**
 * Decide which surface drives a diff review. `--web` and `--nvim` are explicit;
 * `--tui` forces the built-in component; otherwise Neovim is the default when it
 * is the editor of choice (`$VISUAL`/`$EDITOR` → nvim, or `$ANNOTATE_REVIEW_NVIM`).
 */
export function decideSurface(
  flags: { web: boolean; tui: boolean; nvim: boolean; nvimCmd?: string },
  env: NodeJS.ProcessEnv = process.env,
): ReviewSurface {
  if (flags.web) return "web";
  if (flags.nvim) return "nvim";
  if (flags.tui) return "tui";
  return resolveNvimEditor(env, flags.nvimCmd) ? "nvim" : "tui";
}

/**
 * True when the command argument names a markdown document (`.md`/`.mdx`),
 * whether a local file or an http(s) URL. Such targets route to the markdown
 * annotation flow instead of diff review. PR/MR URLs (which never end in
 * `.md`/`.mdx`) are left for {@link parseTarget}.
 */
export function isMarkdownTarget(rest: string): boolean {
  return isMarkdownPath(rest.trim());
}

/** Flags that influence how a target argument is classified. */
export interface ClassifyFlags {
  renderHtml: boolean;
  markdown: boolean;
}

/**
 * The single routing decision for a command argument. Every annotate/diff mode
 * is selected here so target classification lives in exactly one place
 * (DECISIONS §0.1 order): explicit `--render-html` → directory → `--markdown`
 * → `.md`/`.mdx` target → otherwise diff review.
 */
export type TargetClass =
  | { mode: "html" }
  | { mode: "folder"; target: FolderTarget }
  | { mode: "markdown"; convertHtml: boolean }
  | { mode: "diff" };

/**
 * Classify a command argument into one routing decision, mirroring the
 * DECISIONS §0.1 order. This is the one place target classification happens:
 *
 * 1. `--render-html` → raw HTML artifact annotation.
 * 2. A directory target → folder file-browser flow.
 * 3. `--markdown` → markdown annotation, forcing HTML→markdown conversion of
 *    `.html`/URL inputs (the inverse of `--render-html`).
 * 4. A `.md`/`.mdx` file or URL → markdown annotation.
 * 5. Otherwise → diff review (local git, GitHub PR, GitLab MR).
 */
export async function classifyTarget(
  rest: string,
  flags: ClassifyFlags,
  cwd: string,
): Promise<TargetClass> {
  if (flags.renderHtml) return { mode: "html" };

  if (rest.trim()) {
    const folderTarget = await parseFolderTarget(rest, cwd);
    if (!("error" in folderTarget)) return { mode: "folder", target: folderTarget };
  }

  if (flags.markdown) return { mode: "markdown", convertHtml: true };

  if (isMarkdownTarget(rest)) return { mode: "markdown", convertHtml: false };

  return { mode: "diff" };
}

export default function (pi: ExtensionAPI) {
  const exec: Exec = async (command, args, options) => {
    const r = await pi.exec(command, args, options);
    return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.code ?? 0 };
  };

  async function runTuiReview(
    ctx: ExtensionCommandContext,
    source: ReviewSource,
    parsed: ParsedDiff,
  ): Promise<ReviewResult | null> {
    return ctx.ui.custom<ReviewResult | null>(
      (tui, theme, _keybindings, done) =>
        new ReviewComponent(tui, theme, source, parsed, done),
    );
  }

  async function runWebReview(
    ctx: ExtensionCommandContext,
    provider: DiffProvider,
  ): Promise<ReviewResult | null> {
    const server = await startReviewServer(provider, ctx.signal);
    try {
      const opened = await openBrowser(server.url, exec);
      ctx.ui.notify(
        opened
          ? "Review opened in your browser."
          : `Could not open a browser. Open this URL to review:\n${server.url}`,
        "info",
      );
      ctx.ui.setStatus("annotate-review", "Review open in browser…");

      if (ctx.mode === "tui") {
        return await ctx.ui.custom<ReviewResult | null>((tui, theme, _kb, done) => {
          const loader = new BorderedLoader(
            tui,
            theme,
            `Review open in browser — submit there, or press esc to cancel\n${server.url}`,
          );
          loader.onAbort = () => done(null);
          void server.result.then((r) => done(r));
          return loader;
        });
      }
      return await server.result;
    } finally {
      ctx.ui.setStatus("annotate-review", undefined);
      server.close();
    }
  }

  async function runHtmlReview(
    ctx: ExtensionCommandContext,
    source: HtmlSource,
    labels: AnnotateLoaderLabels = HTML_LOADER_LABELS,
  ): Promise<HtmlReviewResult | null> {
    const server = await startHtmlReviewServer(source, ctx.signal);
    try {
      const opened = await openBrowser(server.url, exec);
      ctx.ui.notify(
        opened
          ? labels.opened
          : `${labels.notOpened}\n${server.url}`,
        "info",
      );
      ctx.ui.setStatus("annotate-review", labels.status);

      if (ctx.mode === "tui") {
        return await ctx.ui.custom((tui, theme, _kb, done) => {
          const loader = new BorderedLoader(
            tui,
            theme,
            `${labels.loaderText}\n${server.url}`,
          );
          loader.onAbort = () => done(null);
          void server.result.then((r) => done(r));
          return loader;
        });
      }
      return await server.result;
    } finally {
      ctx.ui.setStatus("annotate-review", undefined);
      server.close();
    }
  }

  async function runHtmlAnnotation(
    ctx: ExtensionCommandContext,
    rest: string,
  ): Promise<void> {
    const target = parseHtmlTarget(rest);
    if ("error" in target) {
      ctx.ui.notify(target.error, "error");
      return;
    }
    if (!ctx.hasUI) {
      ctx.ui.notify(
        "--render-html requires a UI surface to open the browser annotator.",
        "error",
      );
      return;
    }

    let source: HtmlSource;
    try {
      ctx.ui.setStatus("annotate-review", "Loading artifact…");
      source =
        target.kind === "file"
          ? await gatherHtmlFromFile(target, ctx.cwd)
          : await gatherHtmlFromUrl(target, ctx.signal);
    } catch (err) {
      ctx.ui.setStatus("annotate-review", undefined);
      ctx.ui.notify(
        `Failed to load artifact: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
      return;
    }
    ctx.ui.setStatus("annotate-review", undefined);

    const result = await runHtmlReview(ctx, source);
    if (!result) {
      ctx.ui.notify("Annotation cancelled — no feedback sent.", "info");
      return;
    }

    const message = formatHtmlFeedback(source, result);
    if (!message) {
      ctx.ui.notify("No annotations were added — nothing sent.", "info");
      return;
    }

    pi.sendUserMessage(message, { deliverAs: "followUp" });
    const n = result.comments.length;
    ctx.ui.notify(
      `Sent HTML annotations (${n} element comment${n === 1 ? "" : "s"}) to the agent.`,
      "info",
    );
  }

  async function runFolderReview(
    ctx: ExtensionCommandContext,
    index: FileIndex,
    options: { convertHtml?: boolean },
    labels: AnnotateLoaderLabels = FOLDER_LOADER_LABELS,
  ): Promise<FolderReviewResult | null> {
    const server = await startFolderReviewServer(index, ctx.cwd, options, ctx.signal);
    try {
      const opened = await openBrowser(server.url, exec);
      ctx.ui.notify(
        opened ? labels.opened : `${labels.notOpened}\n${server.url}`,
        "info",
      );
      ctx.ui.setStatus("annotate-review", labels.status);

      if (ctx.mode === "tui") {
        return await ctx.ui.custom((tui, theme, _kb, done) => {
          const loader = new BorderedLoader(
            tui,
            theme,
            `${labels.loaderText}\n${server.url}`,
          );
          loader.onAbort = () => done(null);
          void server.result.then((r) => done(r));
          return loader;
        });
      }
      return await server.result;
    } finally {
      ctx.ui.setStatus("annotate-review", undefined);
      server.close();
    }
  }

  async function runFolderAnnotation(
    ctx: ExtensionCommandContext,
    target: FolderTarget,
    options: { convertHtml?: boolean } = {},
  ): Promise<void> {
    if (!ctx.hasUI) {
      ctx.ui.notify(
        "Folder browsing requires a UI surface to open the browser annotator.",
        "error",
      );
      return;
    }

    const index = await buildFolderIndex(target.path, ctx.cwd);
    if (index.entries.length === 0) {
      ctx.ui.notify(
        `No annotatable files (.md, .mdx, .html, .htm) found in ${target.path}.`,
        "error",
      );
      return;
    }

    const result = await runFolderReview(ctx, index, options);
    if (!result) {
      ctx.ui.notify("Annotation cancelled — no feedback sent.", "info");
      return;
    }

    const message = formatFolderFeedback(result);
    if (!message) {
      ctx.ui.notify("No annotations were added — nothing sent.", "info");
      return;
    }

    pi.sendUserMessage(message, { deliverAs: "followUp" });
    const fileCount = result.files.filter((f) => f.result.comments.length || f.result.summary.trim()).length;
    ctx.ui.notify(
      `Sent folder annotations for ${fileCount} file${fileCount === 1 ? "" : "s"} to the agent.`,
      "info",
    );
  }

  async function runMarkdownAnnotation(
    ctx: ExtensionCommandContext,
    rest: string,
    options: { convertHtml?: boolean } = {},
  ): Promise<void> {
    const target = parseMarkdownTarget(rest);
    if ("error" in target) {
      ctx.ui.notify(target.error, "error");
      return;
    }
    if (!ctx.hasUI) {
      ctx.ui.notify(
        "Markdown annotation requires a UI surface to open the browser annotator.",
        "error",
      );
      return;
    }

    let source: MarkdownSource;
    try {
      ctx.ui.setStatus("annotate-review", "Loading markdown…");
      source =
        target.kind === "file"
          ? await gatherMarkdownFromFile(target, ctx.cwd, options)
          : await gatherMarkdownFromUrl(target, ctx.signal, options);
    } catch (err) {
      ctx.ui.setStatus("annotate-review", undefined);
      ctx.ui.notify(
        `Failed to load markdown: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
      return;
    }
    ctx.ui.setStatus("annotate-review", undefined);

    const result = await runHtmlReview(
      ctx,
      markdownSourceToHtmlSource(source),
      MARKDOWN_LOADER_LABELS,
    );
    if (!result) {
      ctx.ui.notify("Annotation cancelled — no feedback sent.", "info");
      return;
    }

    const message = formatMarkdownFeedback(source, result);
    if (!message) {
      ctx.ui.notify("No annotations were added — nothing sent.", "info");
      return;
    }

    pi.sendUserMessage(message, { deliverAs: "followUp" });
    const n = result.comments.length;
    ctx.ui.notify(
      `Sent markdown annotations (${n} element comment${n === 1 ? "" : "s"}) to the agent.`,
      "info",
    );
  }

  pi.registerCommand("annotate-review", {
    description:
      "Review local git changes (--diff uncommitted|staged|unstaged|last-commit|branch, --base <ref>), or a GitHub PR / GitLab MR URL, by annotating the diff and sending feedback to the agent (--web for the browser UI; --nvim to review in Neovim; --tui for the built-in annotator; --render-html <file|url> to annotate a rendered HTML artifact; --markdown <file|url> to convert HTML to markdown and annotate that)",
    handler: async (args, ctx) => {
      const { web, tui, nvim, nvimCmd, renderHtml, markdown, diffType, base, rest, error } =
        parseArgs(args ?? "");

      if (error) {
        ctx.ui.notify(error, "error");
        return;
      }

      // All annotate/diff routing is decided in one place (DECISIONS §0.1).
      const cls = await classifyTarget(rest, { renderHtml, markdown }, ctx.cwd);
      if (cls.mode === "html") {
        await runHtmlAnnotation(ctx, rest);
        return;
      }
      if (cls.mode === "folder") {
        await runFolderAnnotation(ctx, cls.target, { convertHtml: markdown });
        return;
      }
      if (cls.mode === "markdown") {
        await runMarkdownAnnotation(ctx, rest, cls.convertHtml ? { convertHtml: true } : {});
        return;
      }

      const target = parseTarget(rest);
      if ("error" in target) {
        ctx.ui.notify(target.error, "error");
        return;
      }

      const surface = decideSurface({ web, tui, nvim, nvimCmd });

      if (surface !== "web" && ctx.mode !== "tui") {
        ctx.ui.notify(
          "Interactive review requires the TUI. Use --web to review in a browser instead.",
          "error",
        );
        return;
      }
      if (surface === "web" && !ctx.hasUI) {
        ctx.ui.notify("Web review is unavailable in this mode.", "error");
        return;
      }

      let source: ReviewSource;
      const repoRoot = target.kind === "local" ? await resolveRepoRoot(exec, ctx.cwd) : ctx.cwd;
      try {
        ctx.ui.setStatus("annotate-review", "Fetching diff…");
        if (target.kind === "local") {
          source = await gatherLocalDiff(exec, repoRoot, { diffType, base });
        } else if (target.kind === "github") {
          source = await gatherGitHubDiff(exec, target);
        } else {
          source = await gatherGitLabDiff(target, ctx.signal);
        }
      } catch (err) {
        ctx.ui.setStatus("annotate-review", undefined);
        ctx.ui.notify(
          `Failed to fetch diff: ${err instanceof Error ? err.message : String(err)}`,
          "error",
        );
        return;
      }
      ctx.ui.setStatus("annotate-review", undefined);

      const omitted = source.git?.omittedUntracked ?? 0;
      if (omitted > 0) {
        ctx.ui.notify(
          `Skipped ${omitted} untracked file${omitted === 1 ? "" : "s"} (too many to diff). Add build output to .gitignore to review the rest.`,
          "warning",
        );
      }

      const parsed: ParsedDiff = parseUnifiedDiff(source.diffText);
      if (parsed.files.length === 0) {
        const what =
          target.kind === "local" ? `No changes to review (${source.title}).` : "This change set is empty.";
        ctx.ui.notify(what, "info");
        return;
      }

      // Stacked PR/MR: offer Layer (platform diff) vs Full stack (default→HEAD,
      // local checkout only). Comprehension-only; comments post against Layer.
      // Recomputed on each in-place pr-switch, so it mutates the live provider.
      const applyPrScope = async (s: ReviewSource, p: ParsedDiff): Promise<void> => {
        if (!s.pr) {
          provider.prScopeOptions = undefined;
          provider.prScope = undefined;
          return;
        }
        const hasLocalCheckout = await prHasLocalCheckout(exec, ctx.cwd, s.pr.headRefName);
        provider.prScopeOptions = getPRDiffScopeOptions(s.pr, hasLocalCheckout);
        if (s.pr.stacked && hasLocalCheckout) {
          const layerSource = s;
          const layerParsed = p;
          provider.prScope = async (scope) => {
            if (scope === "layer") return { source: layerSource, parsed: layerParsed };
            const full = await gatherPRFullStackDiff(exec, ctx.cwd, layerSource.pr!);
            return {
              source: { ...full, kind: layerSource.kind, pr: layerSource.pr },
              parsed: parseUnifiedDiff(full.diffText),
            };
          };
        } else {
          provider.prScope = undefined;
        }
      };

      let prSwitch: DiffProvider["prSwitch"];
      if (target.kind === "github" || target.kind === "gitlab") {
        const prTarget = target;
        prSwitch = async (ref) => {
          const next = resolvePrSwitchTarget(prTarget, ref);
          if ("error" in next) throw new Error(next.error);
          const newSource =
            next.kind === "github"
              ? await gatherGitHubDiff(exec, next)
              : await gatherGitLabDiff(next, ctx.signal);
          const newParsed = parseUnifiedDiff(newSource.diffText);
          if (newParsed.files.length === 0) {
            throw new Error("That PR/MR has no reviewable changes.");
          }
          await applyPrScope(newSource, newParsed);
          return { source: newSource, parsed: newParsed };
        };
      }

      const provider: DiffProvider = {
        kind: source.kind,
        source,
        current: parsed,
        prSwitch,
        rediff:
          target.kind === "local"
            ? async (opts) => {
                const next = await gatherLocalDiff(exec, repoRoot, opts);
                return { source: next, parsed: parseUnifiedDiff(next.diffText) };
              }
            : undefined,
        gitInfo:
          target.kind === "local"
            ? () => listGitCommitsAndBranches(exec, repoRoot)
            : undefined,
        fileContent:
          target.kind === "local"
            ? (opts, p, side) => readFileContent(exec, repoRoot, opts, p, side)
            : undefined,
        fileImage:
          target.kind === "local"
            ? (opts, p, side) => readFileImage(repoRoot, opts, p, side)
            : undefined,
        stage:
          target.kind === "local"
            ? (p, staged) => stageFile(exec, repoRoot, p, staged)
            : undefined,
        prList:
          target.kind === "github"
            ? () => listGitHubPRs(exec, target)
            : target.kind === "gitlab"
              ? () => listGitLabMRs(target, ctx.signal)
              : undefined,
      };

      if (target.kind !== "local") {
        await applyPrScope(source, parsed);
      }

      let result: ReviewResult | null;
      if (surface === "web") {
        result = await runWebReview(ctx, provider);
      } else if (surface === "nvim") {
        const outcome = await runNvimReview(ctx, source, parsed, {
          nvimCmd,
          mode: target.kind === "local" ? "edit" : "unified",
          cwd: repoRoot,
          oldContent:
            target.kind === "local"
              ? async (p) => {
                  const r = await readFileContent(exec, repoRoot, { diffType, base }, p, "old");
                  return r.content;
                }
              : undefined,
        });
        if (outcome.ok) {
          result = outcome.result;
        } else {
          ctx.ui.notify(`${outcome.reason} Falling back to the built-in review.`, "info");
          result = await runTuiReview(ctx, source, parsed);
        }
      } else {
        result = await runTuiReview(ctx, source, parsed);
      }

      if (!result) {
        ctx.ui.notify("Review cancelled — no feedback sent.", "info");
        return;
      }

      const message = formatFeedback(source, result);
      if (!message) {
        ctx.ui.notify("Review submitted with no comments — nothing sent.", "info");
        return;
      }

      pi.sendUserMessage(message, { deliverAs: "followUp" });
      const n = result.comments.length;
      if (result.approved) {
        ctx.ui.notify(
          n > 0
            ? `Approved with ${n} note${n === 1 ? "" : "s"} — sent to the agent.`
            : "Approved — sent to the agent.",
          "info",
        );
      } else {
        ctx.ui.notify(
          `Sent review feedback (${n} inline comment${n === 1 ? "" : "s"}) to the agent.`,
          "info",
        );
      }
    },
  });
}
