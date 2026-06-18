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
  parseTarget,
} from "./src/sources.ts";
import type { ParsedDiff, ReviewResult, ReviewSource } from "./src/types.ts";
import { formatHtmlFeedback } from "./src/html/feedback.ts";
import {
  gatherHtmlFromFile,
  gatherHtmlFromUrl,
  parseHtmlTarget,
} from "./src/html/source.ts";
import { startHtmlReviewServer } from "./src/html/server.ts";
import type { HtmlReviewResult, HtmlSource } from "./src/html/types.ts";
import { openBrowser } from "./src/web/browser.ts";
import { startReviewServer } from "./src/web/server.ts";

interface ParsedArgs {
  web: boolean;
  renderHtml: boolean;
  rest: string;
}

export function parseArgs(raw: string): ParsedArgs {
  let web = false;
  let renderHtml = false;
  const kept: string[] = [];
  for (const token of raw.split(/\s+/).filter(Boolean)) {
    if (token === "--web" || token === "-w") web = true;
    else if (token === "--tui") web = false;
    else if (token === "--render-html") renderHtml = true;
    else kept.push(token);
  }
  return { web, renderHtml, rest: kept.join(" ") };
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
    source: ReviewSource,
    parsed: ParsedDiff,
  ): Promise<ReviewResult | null> {
    const server = await startReviewServer(source, parsed, ctx.signal);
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
      "Review uncommitted changes, or a GitHub PR / GitLab MR URL, by annotating the diff and sending feedback to the agent (--web for the browser UI; --render-html <file|url> to annotate a rendered HTML artifact)",
    handler: async (args, ctx) => {
      const { web, renderHtml, rest } = parseArgs(args ?? "");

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
          source = await gatherLocalDiff(exec, ctx.cwd);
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
          target.kind === "local" ? "No uncommitted changes to review." : "This change set is empty.";
        ctx.ui.notify(what, "info");
        return;
      }

      const result = web
        ? await runWebReview(ctx, source, parsed)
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
      ctx.ui.notify(
        `Sent review feedback (${n} inline comment${n === 1 ? "" : "s"}) to the agent.`,
        "info",
      );
    },
  });
}
