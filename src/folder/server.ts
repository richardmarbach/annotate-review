import { createServer, type Server } from "node:http";
import { isAbsolute, relative } from "node:path";
import { listenLoopback, makeReviewToken, readBody } from "../annotate/http.ts";
import { gatherHtmlFromFile } from "../html/source.ts";
import { sanitizeHtmlComments } from "../html/server.ts";
import { renderHtmlAnnotatePage } from "../html/page.ts";
import type { HtmlSource } from "../html/types.ts";
import { gatherMarkdownFromFile } from "../markdown/source.ts";
import { markdownSourceToHtmlSource } from "../markdown/render.ts";
import { renderFolderBrowserPage } from "./page.ts";
import type { FileEntry, FileIndex, FolderFileFeedback, FolderReviewResult } from "./types.ts";

export interface FolderReviewServer {
  url: string;
  port: number;
  /** Resolves with every annotated file once the session is closed/cancelled. */
  result: Promise<FolderReviewResult | null>;
  close(): void;
}

export interface FolderReviewServerOptions {
  /** When set, `.html`/`.htm` files open as converted markdown (the `--markdown` flag). */
  convertHtml?: boolean;
}

/** Strip the absolute path before sending the index to the browser client. */
function toClientIndex(index: FileIndex) {
  const project = (entry: FileEntry) => ({
    relPath: entry.relPath,
    kind: entry.kind,
    dir: entry.dir,
    name: entry.name,
    size: entry.size,
  });
  return {
    root: index.root,
    entries: index.entries.map(project),
    groups: index.groups.map((g) => ({ dir: g.dir, files: g.files.map(project) })),
  };
}

/**
 * Render a folder file entry to an {@link HtmlSource} the annotation pipeline
 * can serve. Markdown files render via the markdown pipeline; `.html`/`.htm`
 * files render raw unless `convertHtml` is set (the `--markdown` flag), in which
 * case they are converted to clean reader markdown first (plannotator parity).
 */
async function renderEntry(
  entry: FileEntry,
  cwd: string,
  convertHtml: boolean,
): Promise<HtmlSource> {
  if (entry.kind === "markdown" || convertHtml) {
    const md = await gatherMarkdownFromFile(
      { kind: "file", path: entry.absPath },
      cwd,
      { convertHtml },
    );
    return markdownSourceToHtmlSource(md);
  }
  return gatherHtmlFromFile({ kind: "file", path: entry.absPath }, cwd);
}

/**
 * Start a folder browsing + annotation server bound to 127.0.0.1 on a random
 * port behind a one-time token. A single server/token hosts both the file
 * browser and the annotation view: selecting a file renders it server-side and
 * swaps the browser to the annotation page without minting a new server. Every
 * served file is re-validated against the pre-built index (which already lives
 * inside `cwd`), so the client-sent path is never trusted directly.
 */
export function startFolderReviewServer(
  index: FileIndex,
  cwd: string,
  options: FolderReviewServerOptions = {},
  signal?: AbortSignal,
): Promise<FolderReviewServer> {
  const token = makeReviewToken();
  const convertHtml = options.convertHtml ?? false;
  const clientIndex = JSON.stringify(toClientIndex(index));
  const byRelPath = new Map(index.entries.map((e) => [e.relPath, e]));

  let settled = false;
  let resolveResult!: (r: FolderReviewResult | null) => void;
  const result = new Promise<FolderReviewResult | null>((resolve) => {
    resolveResult = resolve;
  });
  const files: FolderFileFeedback[] = [];

  let current: { entry: FileEntry; source: HtmlSource } | null = null;

  const finish = () => {
    if (settled) return;
    settled = true;
    resolveResult({ files });
  };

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

      if (path === "/api/index" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(clientIndex);
        return;
      }

      if (path === "/api/select" && req.method === "POST") {
        try {
          const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
          const rel = typeof body.path === "string" ? body.path : "";
          const entry = byRelPath.get(rel);
          if (!entry) {
            json(400, { error: "unknown file" });
            return;
          }
          // Defense in depth: the entry came from the trusted index, but confirm
          // its absolute path still resolves inside cwd before reading it.
          const fromCwd = relative(cwd, entry.absPath);
          if (fromCwd.startsWith("..") || isAbsolute(fromCwd)) {
            json(400, { error: "outside working directory" });
            return;
          }
          const source = await renderEntry(entry, cwd, convertHtml);
          current = { entry, source };
          res.writeHead(302, { location: "/annotate" });
          res.end();
        } catch {
          json(400, { error: "bad request" });
        }
        return;
      }

      if (path === "/api/review" && req.method === "GET") {
        if (!current) {
          json(409, { error: "no file selected" });
          return;
        }
        json(200, {
          source: {
            title: current.source.title,
            origin: current.source.origin,
            originKind: current.source.originKind,
          },
        });
        return;
      }

      if (path === "/api/status" && req.method === "GET") {
        json(200, { open: !settled });
        return;
      }

      if (path === "/api/submit" && req.method === "POST") {
        try {
          const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
          if (current) {
            const summary = typeof body.summary === "string" ? body.summary : "";
            const comments = sanitizeHtmlComments(body.comments);
            files.push({
              relPath: current.entry.relPath,
              kind: current.entry.kind,
              result: { summary, comments },
            });
          }
          json(200, { ok: true });
        } catch {
          json(400, { error: "bad request" });
        }
        return;
      }

      if (path === "/api/cancel" && req.method === "POST") {
        // Cancel abandons the current file but keeps the folder session open so
        // the user can return to the browser and pick another file (§2.3).
        current = null;
        json(200, { ok: true });
        return;
      }

      json(404, { error: "not found" });
      return;
    }

    if (path === "/artifact") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "script-src 'none'; object-src 'none'",
      });
      res.end(current?.source.html ?? "");
      return;
    }

    if (path === "/annotate") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(renderHtmlAnnotatePage(token));
      return;
    }

    // Any other path serves the file-browser single-page app.
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(renderFolderBrowserPage(token));
  });

  const onAbort = () => finish();
  signal?.addEventListener("abort", onAbort, { once: true });

  const close = () => {
    signal?.removeEventListener("abort", onAbort);
    finish();
    server.close();
  };

  return listenLoopback(server, token, "folder review server").then(({ url, port }) => ({
    url,
    port,
    result,
    close,
  }));
}
