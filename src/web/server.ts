import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { renderPage } from "./page.ts";
import {
  COMMENT_LABELS,
  type CommentLabel,
  type LineComment,
  type ParsedDiff,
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
    out.push({
      file: c.file,
      side: c.side === "old" ? "old" : "new",
      line,
      endLine,
      lineContent: typeof c.lineContent === "string" ? c.lineContent : "",
      body,
      label,
      suggestion,
    });
  }
  return out;
}

/**
 * Start a local review server bound to 127.0.0.1 on a random port. The returned
 * `result` promise settles once the browser submits or cancels.
 */
export function startReviewServer(
  source: ReviewSource,
  parsed: ParsedDiff,
  signal?: AbortSignal,
): Promise<ReviewServer> {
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

  const payload = JSON.stringify({
    source: {
      title: source.title,
      url: source.url ?? null,
      description: source.description ?? null,
      kind: source.kind,
    },
    files: parsed.files,
  });

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;

    const json = (code: number, obj: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };

    if (path.startsWith("/api/")) {
      if (req.headers["x-review-token"] !== token) {
        json(403, { error: "forbidden" });
        return;
      }
      if (path === "/api/review" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(payload);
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
          json(200, { ok: true });
          finish({ summary, comments, approved });
        } catch {
          json(400, { error: "bad request" });
        }
        return;
      }
      if (path === "/api/cancel" && req.method === "POST") {
        json(200, { ok: true });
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
