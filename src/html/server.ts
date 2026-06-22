import { createServer, type Server } from "node:http";
import { listenLoopback, makeReviewToken, readBody } from "../annotate/http.ts";
import { renderHtmlAnnotatePage } from "./page.ts";
import type { HtmlComment, HtmlReviewResult, HtmlSource } from "./types.ts";

export interface HtmlReviewServer {
  url: string;
  port: number;
  /** Resolves with the annotations when submitted, or null when cancelled/closed. */
  result: Promise<HtmlReviewResult | null>;
  close(): void;
}

export function sanitizeHtmlComments(input: unknown): HtmlComment[] {
  if (!Array.isArray(input)) return [];
  const out: HtmlComment[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    if (typeof c.selector !== "string" || typeof c.body !== "string") continue;
    const body = c.body.trim();
    if (!body) continue;
    out.push({
      selector: c.selector,
      tag: typeof c.tag === "string" ? c.tag : "element",
      text: typeof c.text === "string" ? c.text : "",
      body,
    });
  }
  return out;
}

/**
 * Start a local HTML-annotation server bound to 127.0.0.1 on a random port. The
 * returned `result` promise settles once the browser submits or cancels.
 */
export function startHtmlReviewServer(
  source: HtmlSource,
  signal?: AbortSignal,
): Promise<HtmlReviewServer> {
  const token = makeReviewToken();
  let settled = false;
  let resolveResult!: (r: HtmlReviewResult | null) => void;
  const result = new Promise<HtmlReviewResult | null>((resolve) => {
    resolveResult = resolve;
  });

  const finish = (r: HtmlReviewResult | null) => {
    if (settled) return;
    settled = true;
    resolveResult(r);
  };

  const payload = JSON.stringify({
    source: {
      title: source.title,
      origin: source.origin,
      originKind: source.originKind,
    },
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
          const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
          const summary = typeof body.summary === "string" ? body.summary : "";
          const comments = sanitizeHtmlComments(body.comments);
          json(200, { ok: true });
          finish({ summary, comments });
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

    // The artifact under review, served same-origin so the annotation frame can
    // inspect it. It is loaded in a script-disabled sandbox by the SPA.
    if (path === "/artifact") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "script-src 'none'; object-src 'none'",
      });
      res.end(source.html);
      return;
    }

    // Any other path serves the single-page annotation app.
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(renderHtmlAnnotatePage(token));
  });

  const onAbort = () => finish(null);
  signal?.addEventListener("abort", onAbort, { once: true });

  const close = () => {
    signal?.removeEventListener("abort", onAbort);
    finish(null);
    server.close();
  };

  return listenLoopback(server, token, "html review server").then(({ url, port }) => ({
    url,
    port,
    result,
    close,
  }));
}
