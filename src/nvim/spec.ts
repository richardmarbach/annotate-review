import {
  COMMENT_LABELS,
  type CommentLabel,
  type DiffFile,
  type ImageAttachment,
  type LineComment,
  type ParsedDiff,
  type ReviewResult,
  type ReviewSource,
} from "../types.ts";

const LABEL_SET = new Set<string>(COMMENT_LABELS);

/** How the Neovim surface renders a review (see docs/nvim-quickfix-edit-plan.md). */
export type ReviewMode = "edit" | "unified";

/**
 * A diff file plus, in edit mode, the full old-side content the plugin needs to
 * build the read-only left pane of a native vim diff. `oldContent` is null for
 * binary/unreadable files (they degrade to a quickfix entry with no diff pane)
 * and for added files (no old side).
 */
export interface SpecFile extends DiffFile {
  /** Full old-side file text (edit mode only); null when unavailable. */
  oldContent?: string | null;
}

/**
 * The payload handed to the Neovim plugin via `spec.json`. It carries just
 * enough to render the diff and title it — a JSON dump of {@link ParsedDiff}
 * plus a small header from {@link ReviewSource}, the render {@link ReviewMode},
 * and (edit mode) the repo root so the plugin can `:edit` real paths. No
 * secrets, no git handles.
 */
export interface ReviewSpec {
  source: {
    title: string;
    url?: string;
    description?: string;
    kind: ReviewSource["kind"];
  };
  /** "edit" = native editable diff over real files; "unified" = read-only scratch. */
  mode: ReviewMode;
  /** Repo root, so edit mode can open working-tree files by real path. */
  cwd: string;
  files: SpecFile[];
}

export interface BuildSpecOptions {
  /** Render mode; defaults to "unified" (the PR/MR path, no working tree). */
  mode?: ReviewMode;
  /** Repo root for edit mode's real-file opens. Defaults to "". */
  cwd?: string;
  /** Fetch the full old-side text of a file (edit mode); null = unavailable. */
  oldContent?: (path: string) => Promise<string | null>;
}

export async function buildReviewSpec(
  source: ReviewSource,
  parsed: ParsedDiff,
  opts: BuildSpecOptions = {},
): Promise<ReviewSpec> {
  const mode: ReviewMode = opts.mode ?? "unified";
  const files: SpecFile[] = [];
  for (const file of parsed.files) {
    let oldContent: string | null | undefined;
    // Only fetch old-side content in edit mode, and never for added/binary
    // files (nothing to show, keeps spec.json small).
    if (mode === "edit" && opts.oldContent && !file.binary && file.status !== "added") {
      try {
        oldContent = await opts.oldContent(file.oldPath || file.path);
      } catch {
        oldContent = null;
      }
    }
    files.push({ ...file, oldContent });
  }
  return {
    source: {
      title: source.title,
      url: source.url,
      description: source.description,
      kind: source.kind,
    },
    mode,
    cwd: opts.cwd ?? "",
    files,
  };
}

function sanitizeImages(input: unknown): ImageAttachment[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const out: ImageAttachment[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;
    const im = item as Record<string, unknown>;
    if (typeof im.path !== "string" || !im.path) continue;
    out.push({ path: im.path, name: typeof im.name === "string" ? im.name : im.path });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Normalize the plugin's raw comment list into {@link LineComment}s, mirroring
 * the web server's `/api/submit` sanitization (label whitelist, numeric
 * coercion, `endLine >= line` clamping) so every surface produces identical
 * feedback.
 */
function sanitizeComments(input: unknown): LineComment[] {
  if (!Array.isArray(input)) return [];
  const out: LineComment[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    if (typeof c.file !== "string" || typeof c.body !== "string") continue;
    const body = c.body.trim();
    if (!body) continue;
    const line = Number.isFinite(c.line) ? Number(c.line) : 0;
    const endLine = Number.isFinite(c.endLine) ? Math.max(Number(c.endLine), line) : line;
    const label =
      typeof c.label === "string" && LABEL_SET.has(c.label) ? (c.label as CommentLabel) : undefined;
    const suggestion =
      typeof c.suggestion === "string" && c.suggestion.trim() ? c.suggestion : undefined;
    const images = sanitizeImages(c.images);
    out.push({
      file: c.file,
      side: c.side === "old" ? "old" : "new",
      line,
      endLine,
      lineContent: typeof c.lineContent === "string" ? c.lineContent : "",
      body,
      label,
      suggestion,
      images,
    });
  }
  return out;
}

/**
 * Parse and normalize the plugin's `result.json`. Returns null on empty/invalid
 * JSON (treated by the launcher as a cancel), otherwise a validated
 * {@link ReviewResult} ready for {@link formatFeedback}.
 */
export function parseReviewResult(json: string): ReviewResult | null {
  const text = json.trim();
  if (!text) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const summary = typeof b.summary === "string" ? b.summary : "";
  const comments = sanitizeComments(b.comments);
  const approved = b.approved === true;
  const viewed = Array.isArray(b.viewed)
    ? b.viewed.filter((p): p is string => typeof p === "string" && p.length > 0)
    : [];
  return { summary, comments, approved, viewed };
}
