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
  resolvePrSwitchTarget,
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
import { openBrowser } from "./src/web/browser.ts";
import { startReviewServer, type DiffProvider } from "./src/web/server.ts";

interface ParsedArgs {
  web: boolean;
  renderHtml: boolean;
  diffType?: LocalDiffType;
  base?: string;
  rest: string;
  error?: string;
}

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
  let renderHtml = false;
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
    else if (token === "--tui") web = false;
    else if (token === "--render-html") renderHtml = true;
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

  return { web, renderHtml, diffType, base, rest: kept.join(" "), error };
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
  ): Promise<HtmlReviewResult | null> {
    const server = await startHtmlReviewServer(source, ctx.signal);
    try {
      const opened = await openBrowser(server.url, exec);
      ctx.ui.notify(
        opened
          ? "HTML artifact opened in your browser."
          : `Could not open a browser. Open this URL to annotate:\n${server.url}`,
        "info",
      );
      ctx.ui.setStatus("annotate-review", "Annotating in browser…");

      if (ctx.mode === "tui") {
        return await ctx.ui.custom((tui, theme, _kb, done) => {
          const loader = new BorderedLoader(
            tui,
            theme,
            `Artifact open in browser — submit there, or press esc to cancel\n${server.url}`,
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

    pi.sendUserMessage(message);
    const n = result.comments.length;
    ctx.ui.notify(
      `Sent HTML annotations (${n} element comment${n === 1 ? "" : "s"}) to the agent.`,
      "info",
    );
  }

  pi.registerCommand("annotate-review", {
    description:
      "Review local git changes (--diff uncommitted|staged|unstaged|last-commit|branch, --base <ref>), or a GitHub PR / GitLab MR URL, by annotating the diff and sending feedback to the agent (--web for the browser UI; --render-html <file|url> to annotate a rendered HTML artifact)",
    handler: async (args, ctx) => {
      const { web, renderHtml, diffType, base, rest, error } = parseArgs(args ?? "");

      if (error) {
        ctx.ui.notify(error, "error");
        return;
      }

      if (renderHtml) {
        await runHtmlAnnotation(ctx, rest);
        return;
      }

      const target = parseTarget(rest);
      if ("error" in target) {
        ctx.ui.notify(target.error, "error");
        return;
      }

      if (!web && ctx.mode !== "tui") {
        ctx.ui.notify(
          "Interactive review requires the TUI. Use --web to review in a browser instead.",
          "error",
        );
        return;
      }
      if (web && !ctx.hasUI) {
        ctx.ui.notify("Web review is unavailable in this mode.", "error");
        return;
      }

      let source: ReviewSource;
      try {
        ctx.ui.setStatus("annotate-review", "Fetching diff…");
        if (target.kind === "local") {
          source = await gatherLocalDiff(exec, ctx.cwd, { diffType, base });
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
                const next = await gatherLocalDiff(exec, ctx.cwd, opts);
                return { source: next, parsed: parseUnifiedDiff(next.diffText) };
              }
            : undefined,
        gitInfo:
          target.kind === "local"
            ? () => listGitCommitsAndBranches(exec, ctx.cwd)
            : undefined,
        fileContent:
          target.kind === "local"
            ? (opts, p, side) => readFileContent(exec, ctx.cwd, opts, p, side)
            : undefined,
        stage:
          target.kind === "local"
            ? (p, staged) => stageFile(exec, ctx.cwd, p, staged)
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

      const result = web
        ? await runWebReview(ctx, provider)
        : await runTuiReview(ctx, source, parsed);

      if (!result) {
        ctx.ui.notify("Review cancelled — no feedback sent.", "info");
        return;
      }

      const message = formatFeedback(source, result);
      if (!message) {
        ctx.ui.notify("Review submitted with no comments — nothing sent.", "info");
        return;
      }

      pi.sendUserMessage(message);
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
