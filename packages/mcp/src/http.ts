/* ---------------------------------------------------------------------------
   STREAMABLE HTTP (khipu-private#277, ADR-0012): one endpoint, `POST /mcp`, stateless.

   `GET /live` IS THE ONE EXCEPTION, answered before everything below. A kubelet probe
   sends the pod IP as Host and carries no token, so the Host gate would 403 it and the
   token gate would 401 it, and the pod would be restarted for being correctly locked
   down. It reads no header and no body, touches no state and never calls the API, so it
   says only that this process is up: not that Khipu is reachable (that is a readiness
   question, and a pod that restarts whenever Khipu does is worse than one that waits).
   It exposes nothing a stranger could not already learn from a refused connection.

   THE SDK'S HANDLER VALIDATES NOTHING: no Host, no Origin, no token. Everything that
   makes it safe to bind a port is in `fetch` below, and it runs BEFORE the handler, in
   this order, so the cheapest refusal wins and nothing parses a body for a stranger:

     1. path       not `/mcp`                          -> 404
     2. Host       not in the allowlist                -> 403   (DNS rebinding: a page on
                   evil.example resolved to 127.0.0.1 still sends `Host: evil.example`)
     3. Origin     present and not in the allowlist    -> 403   (a browser tab posting to
                   localhost; an absent Origin is a non-browser client and is allowed)
     4. method     anything but POST                   -> 405   (stateless: no session to
                   close, no server-to-client stream to open)
     5. token      no well-formed `Authorization: Bearer <token>` -> 401 + WWW-Authenticate
     6. verify     `GET /token` with it: API 401 -> 401 + WWW-Authenticate; Khipu
                   unreachable or failing -> 503. A bogus token never reaches a tool.
     7. body       only now is the body read, through a streaming cap -> 413

   NOTHING IS READ UNTIL THE CALLER IS KNOWN. `listen` hands the app a lazy stream, not a
   buffer, so a stranger posting a gigabyte is refused at steps 1-6 without one byte of it
   being accepted, and the connection is closed after the refusal.

   THE TOKEN IS THE CALLER'S, FORWARDED. Each request builds its OWN `Api` from that
   request's bearer token and `KHIPU_URL`, and a fresh server from it, so two clients
   with two tokens share nothing: not a tool list, not a cache, not a confirmation
   handle (which is signed with the token). The verification at step 6 IS the call
   `createServer` makes to filter the tool list: the same `Api` is handed on and its
   per-request cache answers the second ask, so it is one request, not two. A cache
   keyed by token across requests would be a map an unauthenticated caller could grow
   without bound. The token is read from the header only, never the query string
   (spec), and is never logged.

   `import_statement` IS NEVER SERVED HERE (`mode: "http"`): it reads files from the
   machine the server runs on.

   The Node `http` bridge at the bottom is a few lines, not `@modelcontextprotocol/node`,
   because the handler is web-standard (`Request` -> `Response`) and that package would
   be a dependency for the same dozen lines; the tests drive `fetch` directly and one
   test goes through a real socket.
--------------------------------------------------------------------------- */
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createApiClient, type Api, type FetchLike } from "./api.js";
import { createServer } from "./server.js";
import type { ToolDefinition } from "./tool.js";

export const MCP_PATH = "/mcp";
export const LIVE_PATH = "/live";
export const DEFAULT_HTTP_HOST = "127.0.0.1";
export const DEFAULT_HTTP_PORT = 3333;
/** A request is a JSON-RPC message; 1 MiB is far beyond any tool call here. */
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

export type HttpOptions = {
  /** Where Khipu answers, without `/api`. */
  url: string | undefined;
  /** Hostnames (`khipu.example`) or `host:port` the Host header may carry. Default: localhost names, any port. */
  allowedHosts?: readonly string[];
  /** Exact origins (`https://app.example`) a browser may send. Default: localhost origins, any port. */
  allowedOrigins?: readonly string[];
  maxBodyBytes?: number;
  fetch?: FetchLike;
  tools?: readonly ToolDefinition[];
  onerror?: (error: Error) => void;
};

export type HttpApp = { fetch(request: Request): Promise<Response>; close(): Promise<void> };

const json = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: message }), { status, headers: { "content-type": "application/json", ...headers } });

const json200 = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/** `Bearer <token>` and nothing else. The token is whatever non-space run follows. */
export function bearerOf(header: string | null): string | undefined {
  return /^Bearer +(\S+)$/i.exec(header ?? "")?.[1];
}

/** Hostname and explicit port of a `host[:port]` string, or undefined if it is anything else
   (userinfo, a path, a query, a malformed port). Parsed by the URL parser, never by splitting
   on `:`: `localhost:x@evil.com` has the hostname `evil.com`, where a split would read `localhost`. */
const hostParts = (value: string): { hostname: string; port: string | undefined } | undefined => {
  try {
    const u = new URL(`http://${value}`);
    if (u.username || u.password || u.pathname !== "/" || u.search || u.hash || value.includes("/")) return undefined;
    return { hostname: u.hostname.toLowerCase(), port: /:(\d+)$/.exec(value)?.[1] };
  } catch { return undefined; }
};

/** An entry names a hostname (any port) or `host:port` (exactly that port). */
const hostAllowed = (host: string, allowed: readonly string[]) => {
  const h = hostParts(host);
  if (!h) return false;
  return allowed.some((entry) => {
    const a = hostParts(entry);
    return a !== undefined && a.hostname === h.hostname && (a.port === undefined || a.port === h.port);
  });
};

/** An explicit list is exact; with none, any http(s) origin on a localhost name. */
const originAllowed = (origin: string, allowed: readonly string[] | undefined) => {
  if (allowed) return allowed.includes(origin);
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && LOCAL_HOSTNAMES.includes(u.hostname.toLowerCase());
  } catch { return false; }
};

/** Read a web request's body, refusing past `max` bytes: by the declared length, then as it streams. */
async function readCapped(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | "too-large"> {
  if (Number(request.headers.get("content-length")) > max) return "too-large";
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    // Not `cancel()`: that destroys the socket under the 413 and the client sees a reset.
    if (size > max) { reader.releaseLock(); return "too-large"; }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export function createHttpApp(options: HttpOptions): HttpApp {
  const allowedHosts = options.allowedHosts?.length ? options.allowedHosts : LOCAL_HOSTNAMES;
  const allowedOrigins = options.allowedOrigins?.length ? options.allowedOrigins : undefined;
  const maxBody = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const handler = createMcpHandler(
    async ({ authInfo }) => {
      // The gate built this request's Api and already asked it who the token is; the server
      // factory asks again and is answered from that Api's cache.
      const api = (authInfo?.extra?.api as Api | undefined)
        ?? createApiClient({ url: options.url, token: authInfo?.token, fetch: options.fetch });
      return createServer({ api, mode: "http", tools: options.tools });
    },
    { maxRequestBodySize: maxBody, onerror: options.onerror },
  );

  return {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === LIVE_PATH && request.method === "GET") return json200({ status: "live" });
      if (url.pathname !== MCP_PATH) return json(404, "Not found");
      if (!hostAllowed(request.headers.get("host") ?? url.host, allowedHosts)) return json(403, "Host not allowed");
      const origin = request.headers.get("origin");
      if (origin !== null && !originAllowed(origin, allowedOrigins)) return json(403, "Origin not allowed");
      if (request.method !== "POST") return json(405, "Method not allowed", { allow: "POST" });
      const token = bearerOf(request.headers.get("authorization"));
      if (!token) return json(401, "Send Authorization: Bearer <Personal Access Token>", { "www-authenticate": "Bearer" });

      // Ask the API who this is BEFORE reading a byte of the body.
      const api = createApiClient({ url: options.url, token, fetch: options.fetch });
      const caller = await api.caller();
      if (!caller.ok) {
        return caller.status === 401
          ? json(401, "Khipu does not accept this token", { "www-authenticate": "Bearer" })
          : json(503, "Khipu could not verify the token");
      }

      const body = await readCapped(request, maxBody);
      if (body === "too-large") return json(413, "Body too large");
      const verified = new Request(request.url, {
        method: "POST", headers: request.headers, signal: request.signal, ...(body.length ? { body } : {}),
      });
      return handler.fetch(verified, { authInfo: { token, clientId: "khipu-mcp-bearer", scopes: [], extra: { api } } });
    },
    close: () => handler.close(),
  };
}

/** Serve `app` on a socket. Resolves once listening; `port: 0` picks an ephemeral one. */
export async function listen(
  app: HttpApp, { host, port }: { host: string; port: number },
): Promise<{ server: Server; port: number; close(): Promise<void> }> {
  const server = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    // A body the app never read is a refusal to a stranger: drop the connection once the
    // answer is out. An over-size body from a VERIFIED caller is drained instead (bounded by
    // `requestTimeout`) so the 413 is not raced by a client still sending, and reads as a 413.
    res.on("finish", () => { if (!req.complete) { if (res.statusCode === 413) req.resume(); else req.destroy(); } });
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      const request = new Request(`http://${req.headers.host ?? host}${req.url ?? "/"}`, {
        method: req.method, headers, signal: abort.signal,
        // A LAZY stream: the app reads it only after the caller is verified.
        ...(req.method === "POST" ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
      } as RequestInit);
      const response = await app.fetch(request);
      const out = Object.fromEntries(response.headers);
      if (!req.complete && response.status !== 413) out.connection = "close";
      res.writeHead(response.status, out);
      if (response.body) for await (const chunk of response.body) res.write(chunk);
      res.end();
    } catch {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end('{"error":"Internal error"}');
    }
  });
  // Bounds on how long a stranger may dribble a request; a response is not limited by these.
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); });
  return {
    server, port: (server.address() as AddressInfo).port,
    close: async () => { await app.close(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); },
  };
}
