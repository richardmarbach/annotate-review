import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { renderPage } from "./page.ts";
import { contentHash, deleteDraft, loadDraft, saveDraft } from "./draft.ts";
import { mimeForPath, saveUpload, validateImagePath, validateUploadExtension } from "./image.ts";
import type { Exec, FileContentResult, FileImageResult, GitCommitsInfo, LocalDiffOptions, PrListItem } from "../sources.ts";
import {
  COMMENT_LABELS,
  LOCAL_DIFF_TYPES,
  type CommentLabel,
  type ImageAttachment,
  type LineComment,
  type LocalDiffType,
  type ParsedDiff,
  type PrDiffScope,
  type PrDiffScopeOption,
  type ReviewResult,
  type ReviewSource,
} from "../types.ts";

const LABEL_SET = new Set<string>(COMMENT_LABELS);

export interface ReviewServer {
  url: string;
  port: number;
  /** Resolves with the review when the user submits, or null when cancelled/closed. */
  result: Promise<ReviewResult | null>;
  close(): void;
}

/**
 * Supplies the diff under review and, for local git sources, a way to recompute
 * it on demand. `rediff` is present only for local repos (diff-type switching,
 * whitespace toggling, staging, etc.); it is `undefined` for PR/MR sources,
 * which are fetched once and are read-only.
 */
export interface DiffProvider {
  kind: ReviewSource["kind"];
  source: ReviewSource;
  current: ParsedDiff;
  rediff?(opts: LocalDiffOptions): Promise<{ source: ReviewSource; parsed: ParsedDiff }>;
  /** Recent commits + branch names for the base picker (local repos only). */
  gitInfo?(): Promise<GitCommitsInfo>;
  /** Full file text for a side, resolved against the given diff options. */
  fileContent?(opts: LocalDiffOptions, path: string, side: "old" | "new"): Promise<FileContentResult>;
  /** Raw image bytes for a side (image diffing), resolved against the given diff options. */
  fileImage?(opts: LocalDiffOptions, path: string, side: "old" | "new"): Promise<FileImageResult>;
  /** Stage (`git add`) or unstage (`git reset HEAD`) a single file (local repos only). */
  stage?(path: string, staged: boolean): Promise<void>;
  /** Diff-scope options for a stacked PR/MR (Layer / Full stack); absent otherwise. */
  prScopeOptions?: PrDiffScopeOption[];
  /** Recompute the diff for a PR/MR scope (Layer = platform diff, Full stack = default→HEAD). */
  prScope?(scope: PrDiffScope): Promise<{ source: ReviewSource; parsed: ParsedDiff }>;
  /** List the repo's open PRs/MRs for the in-place switcher (PR/MR sources only). */
  prList?(): Promise<PrListItem[]>;
  /** Re-fetch a different PR/MR in the same repo and return its review payload. */
  prSwitch?(ref: { url?: string; number?: number }): Promise<{ source: ReviewSource; parsed: ParsedDiff }>;
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 10 * 1024 * 1024) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function readBodyBuffer(req: import("node:http").IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 10 * 1024 * 1024) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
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
 * Start a local review server bound to 127.0.0.1 on a random port. The returned
 * `result` promise settles once the browser submits or cancels.
 */
export function startReviewServer(
  provider: DiffProvider,
  signal?: AbortSignal,
): Promise<ReviewServer> {
  let source = provider.source;
  let parsed = provider.current;
  // PR list is cached briefly (mirrors plannotator's 30s cache) to avoid
  // re-shelling `gh`/refetching on every picker open.
  let prListCache: PrListItem[] | null = null;
  let prListCacheTime = 0;
  // Local git sources can recompute diffs on demand; PR/MR sources cannot. The
  // page uses this to hide local-only controls (diff switch, whitespace, stage).
  const canRediff = typeof provider.rediff === "function";
  const token = randomBytes(16).toString("hex");
  let settled = false;
  let resolveResult!: (r: ReviewResult | null) => void;
  const result = new Promise<ReviewResult | null>((resolve) => {
    resolveResult = resolve;
  });

  const finish = (r: ReviewResult | null) => {
    if (settled) return;
    settled = true;
    resolveResult(r);
  };

  // Local git context for the UI's diff-type / base controls. Null for read-only
  // PR/MR sources, which have no live repository to interrogate.
  const buildGitContext = () => {
    const git = source.git;
    if (!git || !canRediff) return null;
    // `branch` only makes sense off the default branch with a resolvable base
    // (mirror plannotator's "vs main" appearing only off-default). Always keep
    // it when it's the active diff type, so the select stays consistent.
    const showBranch =
      git.diffType === "branch" ||
      !!git.base ||
      (!!git.defaultBranch && git.branchName !== git.defaultBranch);
    const availableDiffTypes = LOCAL_DIFF_TYPES.filter((t) => t !== "branch" || showBranch);
    return {
      branchName: git.branchName,
      defaultBranch: git.defaultBranch ?? null,
      isRepo: true,
      diffType: git.diffType,
      base: git.base ?? null,
      hideWhitespace: !!git.hideWhitespace,
      availableDiffTypes,
    };
  };

  // Stable draft key for the current review, scoped by repo + active diff type
  // (mirrors the page's localStorage draftKey scoping so server + client agree).
  const draftContentKey = () => {
    const git = source.git;
    const repo = source.url ?? git?.branchName ?? source.title ?? "review";
    const scope = git?.diffType ?? source.kind ?? "diff";
    return contentHash(`${repo}::${scope}`);
  };

  const reviewPayload = () => ({
    source: {
      title: source.title,
      url: source.url ?? null,
      description: source.description ?? null,
      kind: source.kind,
      pr: source.pr ?? null,
    },
    files: parsed.files,
    capabilities: {
      rediff: canRediff,
      stage: typeof provider.stage === "function",
      prSwitch: typeof provider.prSwitch === "function",
      fileImage: typeof provider.fileImage === "function",
    },
    gitContext: buildGitContext(),
    prScopeOptions: provider.prScopeOptions ?? null,
  });

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;

    const json = (code: number, obj: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };

    if (path.startsWith("/api/")) {
      // `<img src>` can't send a custom header, so the image endpoint (and any
      // other plain-GET resource) may also authenticate via the `t` query param
      // already present in the page URL.
      const tokenOk =
        req.headers["x-review-token"] === token || url.searchParams.get("t") === token;
      if (!tokenOk) {
        json(403, { error: "forbidden" });
        return;
      }
      if (path === "/api/upload" && req.method === "POST") {
        let buf: Buffer;
        try {
          buf = await readBodyBuffer(req);
        } catch {
          json(413, { error: "Image exceeds the 10 MB limit." });
          return;
        }
        if (!buf.length) {
          json(400, { error: "No file provided." });
          return;
        }
        const filename = url.searchParams.get("filename") || "upload.png";
        const extResult = validateUploadExtension(filename);
        if (!extResult.valid) {
          json(400, { error: extResult.error });
          return;
        }
        try {
          const saved = saveUpload(buf, filename);
          json(200, { path: saved.path, ext: saved.ext, originalName: filename });
        } catch (err) {
          json(500, { error: err instanceof Error ? err.message : "Upload failed." });
        }
        return;
      }
      if (path === "/api/image" && req.method === "GET") {
        const p = url.searchParams.get("path");
        if (!p) {
          json(400, { error: "Missing path." });
          return;
        }
        const v = validateImagePath(p);
        if (!v.valid) {
          json(403, { error: v.error });
          return;
        }
        try {
          const data = readFileSync(v.resolved);
          res.writeHead(200, {
            "content-type": mimeForPath(v.resolved),
            "cache-control": "private, max-age=3600",
          });
          res.end(data);
        } catch {
          json(404, { error: "File not found." });
        }
        return;
      }
      if (path === "/api/review" && req.method === "GET") {
        json(200, reviewPayload());
        return;
      }
      if (path === "/api/file-content" && req.method === "GET") {
        const fc = provider.fileContent;
        if (!fc) {
          json(409, { error: "File content is only available for local git reviews." });
          return;
        }
        const p = url.searchParams.get("path");
        if (!p) {
          json(400, { error: "Missing path." });
          return;
        }
        const side = url.searchParams.get("side") === "old" ? "old" : "new";
        const opts: LocalDiffOptions = {
          diffType: source.git?.diffType,
          base: source.git?.base ?? undefined,
        };
        try {
          const res = await fc(opts, p, side);
          if (res.binary) {
            json(415, { error: "Binary file; cannot expand context." });
            return;
          }
          if (res.content === null) {
            json(404, { error: "File not found at this revision." });
            return;
          }
          json(200, { path: p, side, content: res.content });
        } catch (err) {
          json(400, { error: err instanceof Error ? err.message : "read failed" });
        }
        return;
      }
      if (path === "/api/file-image" && req.method === "GET") {
        const fi = provider.fileImage;
        if (!fi) {
          json(409, { error: "Image diffing is only available for local git reviews." });
          return;
        }
        const p = url.searchParams.get("path");
        if (!p) {
          json(400, { error: "Missing path." });
          return;
        }
        const side = url.searchParams.get("side") === "old" ? "old" : "new";
        const opts: LocalDiffOptions = {
          diffType: source.git?.diffType,
          base: source.git?.base ?? undefined,
        };
        try {
          const img = await fi(opts, p, side);
          if (img.data === null) {
            json(404, { error: "File not found at this revision." });
            return;
          }
          res.writeHead(200, {
            "content-type": img.mime,
            "cache-control": "no-store",
          });
          res.end(img.data);
        } catch (err) {
          json(400, { error: err instanceof Error ? err.message : "read failed" });
        }
        return;
      }
      if (path === "/api/git/commits" && req.method === "GET") {
        const gitInfo = provider.gitInfo;
        if (!gitInfo) {
          json(409, { error: "Commit/branch listing is only available for local git reviews." });
          return;
        }
        try {
          json(200, await gitInfo());
        } catch (err) {
          json(500, { error: err instanceof Error ? err.message : "git failed" });
        }
        return;
      }
      if (path === "/api/diff/switch" && req.method === "POST") {
        const rediff = provider.rediff;
        if (!rediff) {
          json(409, { error: "Diff switching is only available for local git reviews." });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        } catch {
          json(400, { error: "bad request" });
          return;
        }
        const diffType = body.diffType;
        if (typeof diffType !== "string" || !LOCAL_DIFF_TYPES.includes(diffType as LocalDiffType)) {
          json(400, { error: `Unknown diffType. Use one of: ${LOCAL_DIFF_TYPES.join(", ")}.` });
          return;
        }
        const base =
          typeof body.base === "string" && body.base.trim() ? body.base.trim() : undefined;
        const hideWhitespace = body.hideWhitespace === true;
        try {
          const next = await rediff({ diffType: diffType as LocalDiffType, base, hideWhitespace });
          source = next.source;
          parsed = next.parsed;
          const p = reviewPayload();
          json(200, { source: p.source, files: p.files, gitContext: p.gitContext });
        } catch (err) {
          json(400, { error: err instanceof Error ? err.message : "diff failed" });
        }
        return;
      }
      if (path === "/api/git-add" && req.method === "POST") {
        const stage = provider.stage;
        if (!stage) {
          json(409, { error: "Staging is only available for local git reviews." });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        } catch {
          json(400, { error: "bad request" });
          return;
        }
        if (typeof body.path !== "string" || !body.path) {
          json(400, { error: "Missing path." });
          return;
        }
        const staged = body.staged === true;
        try {
          await stage(body.path, staged);
          // Re-run the current diff so staged/unstaged views reflect the change.
          const rediff = provider.rediff;
          if (rediff) {
            const next = await rediff({
              diffType: source.git?.diffType,
              base: source.git?.base ?? undefined,
              hideWhitespace: source.git?.hideWhitespace,
            });
            source = next.source;
            parsed = next.parsed;
            const p = reviewPayload();
            json(200, { ok: true, source: p.source, files: p.files, gitContext: p.gitContext });
          } else {
            json(200, { ok: true });
          }
        } catch (err) {
          json(400, { error: err instanceof Error ? err.message : "stage failed" });
        }
        return;
      }
      if (path === "/api/pr-list" && req.method === "GET") {
        const prList = provider.prList;
        if (!prList) {
          json(409, { error: "PR listing is only available for GitHub PR / GitLab MR reviews." });
          return;
        }
        const now = Date.now();
        if (prListCache && now - prListCacheTime < 30_000) {
          json(200, { prs: prListCache });
          return;
        }
        try {
          const prs = await prList();
          prListCache = prs;
          prListCacheTime = now;
          json(200, { prs });
        } catch (err) {
          json(500, { error: err instanceof Error ? err.message : "Failed to fetch PR list" });
        }
        return;
      }
      if (path === "/api/pr-switch" && req.method === "POST") {
        const prSwitch = provider.prSwitch;
        if (!prSwitch) {
          json(409, { error: "PR switching is only available for GitHub PR / GitLab MR reviews." });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        } catch {
          json(400, { error: "bad request" });
          return;
        }
        const ref: { url?: string; number?: number } = {};
        if (typeof body.url === "string") ref.url = body.url;
        if (typeof body.number === "number") ref.number = body.number;
        if (ref.url === undefined && ref.number === undefined) {
          json(400, { error: "Missing PR url or number." });
          return;
        }
        try {
          const next = await prSwitch(ref);
          source = next.source;
          parsed = next.parsed;
          // Drop the PR-list cache so the picker reflects the switched context.
          prListCache = null;
          prListCacheTime = 0;
          const p = reviewPayload();
          json(200, {
            ok: true,
            source: p.source,
            files: p.files,
            prScopeOptions: p.prScopeOptions,
          });
        } catch (err) {
          json(400, { error: err instanceof Error ? err.message : "PR switch failed" });
        }
        return;
      }
      if (path === "/api/pr-scope" && req.method === "POST") {
        const prScope = provider.prScope;
        if (!prScope) {
          json(409, { error: "Diff-scope switching is only available for stacked PR/MR reviews with a local checkout." });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        } catch {
          json(400, { error: "bad request" });
          return;
        }
        const scope = body.scope;
        if (scope !== "layer" && scope !== "full-stack") {
          json(400, { error: "Unknown scope. Use 'layer' or 'full-stack'." });
          return;
        }
        const opt = (provider.prScopeOptions ?? []).find((o) => o.id === scope);
        if (opt && !opt.enabled) {
          json(409, { error: `The '${scope}' diff is not available for this review.` });
          return;
        }
        try {
          const next = await prScope(scope as PrDiffScope);
          source = next.source;
          parsed = next.parsed;
          const p = reviewPayload();
          json(200, { ok: true, source: p.source, files: p.files, prScopeOptions: p.prScopeOptions });
        } catch (err) {
          json(400, { error: err instanceof Error ? err.message : "scope switch failed" });
        }
        return;
      }
      // API: server-side annotation draft persistence (optional companion to
      // the page's localStorage drafts — survives the page being closed and
      // server restarts). Keyed by a content hash of repo + active diff scope,
      // mirroring the page's draftKey() and plannotator's contentHash draftKey.
      if (path === "/api/draft") {
        const key = draftContentKey();
        if (req.method === "POST") {
          try {
            const body = JSON.parse((await readBody(req)) || "{}");
            saveDraft(key, body);
            json(200, { ok: true });
          } catch (err) {
            json(500, { error: err instanceof Error ? err.message : "Failed to save draft" });
          }
          return;
        }
        if (req.method === "DELETE") {
          deleteDraft(key);
          json(200, { ok: true });
          return;
        }
        const draft = loadDraft(key);
        if (!draft) {
          json(404, { found: false });
          return;
        }
        json(200, draft);
        return;
      }
      if (path === "/api/status" && req.method === "GET") {
        json(200, { open: !settled });
        return;
      }
      if (path === "/api/submit" && req.method === "POST") {
        try {
          const parsedBody = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
          const summary = typeof parsedBody.summary === "string" ? parsedBody.summary : "";
          const comments = sanitizeComments(parsedBody.comments);
          const approved = parsedBody.approved === true;
          const viewed = Array.isArray(parsedBody.viewed)
            ? parsedBody.viewed.filter((p): p is string => typeof p === "string" && p.length > 0)
            : [];
          json(200, { ok: true });
          deleteDraft(draftContentKey());
          finish({ summary, comments, approved, viewed });
        } catch {
          json(400, { error: "bad request" });
        }
        return;
      }
      if (path === "/api/cancel" && req.method === "POST") {
        json(200, { ok: true });
        deleteDraft(draftContentKey());
        finish(null);
        return;
      }
      json(404, { error: "not found" });
      return;
    }

    // Any non-API path serves the single-page app.
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(renderPage(token));
  });

  const onAbort = () => finish(null);
  signal?.addEventListener("abort", onAbort, { once: true });

  const close = () => {
    signal?.removeEventListener("abort", onAbort);
    finish(null);
    server.close();
  };

  return new Promise<ReviewServer>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to bind review server"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}/?t=${token}`,
        port: addr.port,
        result,
        close,
      });
    });
  });
}
