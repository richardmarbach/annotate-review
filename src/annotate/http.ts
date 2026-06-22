import { randomBytes } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";

/** Default request-body cap shared by every annotation server (10 MB). */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

/** Mint a one-time session token gating every `/api/*` route. */
export function makeReviewToken(): string {
  return randomBytes(16).toString("hex");
}

/**
 * Read a request body to a UTF-8 string, refusing payloads over `maxBytes`.
 * Shared by the html and folder annotation servers so the cap stays uniform.
 */
export function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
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

/** The bound address of an annotation server, with the token-bearing open URL. */
export interface BoundServer {
  /** `http://127.0.0.1:<port>/?t=<token>` — the URL handed to the browser. */
  url: string;
  /** The OS-assigned ephemeral port. */
  port: number;
}

/**
 * Bind `server` to a random ephemeral port on 127.0.0.1 (loopback only) and
 * resolve with the token-bearing open URL. Rejects (via the `error` event or a
 * bad address) with a `failed to bind <label>` message. Shared by every
 * annotation server so the loopback/random-port invariants stay uniform.
 */
export function listenLoopback(
  server: Server,
  token: string,
  label: string,
): Promise<BoundServer> {
  return new Promise<BoundServer>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error(`failed to bind ${label}`));
        return;
      }
      resolve({ url: `http://127.0.0.1:${addr.port}/?t=${token}`, port: addr.port });
    });
  });
}
