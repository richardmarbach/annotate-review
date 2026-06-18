import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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

export default function (pi: ExtensionAPI) {
  const exec: Exec = async (command, args, options) => {
    const r = await pi.exec(command, args, options);
    return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.code ?? 0 };
  };

  pi.registerCommand("annotate-review", {
    description:
      "Review uncommitted changes, or a GitHub PR / GitLab MR URL, by annotating the diff and sending feedback to the agent",
    handler: async (args, ctx) => {
      const target = parseTarget(args ?? "");
      if ("error" in target) {
        ctx.ui.notify(target.error, "error");
        return;
      }

      if (ctx.mode !== "tui") {
        ctx.ui.notify(
          "Interactive review requires the TUI (this session has no terminal UI).",
          "error",
        );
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

      const result = await ctx.ui.custom<ReviewResult | null>(
        (tui, theme, _keybindings, done) =>
          new ReviewComponent(tui, theme, source, parsed, done),
      );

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
