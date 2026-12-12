/* ---------------------------------------------------------------------------
   THE API CLIENT: the only way this package reaches Khipu (ADR-0012).

   TYPES COME FROM `api/openapi.yaml`, through `openapi-typescript`, into
   `generated/openapi.ts` (`npm run api:types` writes it, the unit suite fails on
   drift). `openapi-fetch` is the runtime because it is ~2 kB, adds nothing but a typed
   `GET("/net-worth")` over the generated `paths`, and takes the `fetch` it is handed:
   the in-process tests pass the catch-all route's handler there, which is what makes a
   tool test exercise the real dispatcher with no server. Hand-written request code
   would be a second copy of the contract; a full SDK generator would be a build step
   and a runtime for a client this thin.

   `request` NEVER THROWS. A tool's failure is a result the model can read, not a
   protocol fault, so a refused call, a network failure and a missing token all arrive
   as `{ ok: false, result }` with `isError: true`. A missing token is refused HERE,
   before any request, so a half-configured server reports itself instead of sending
   an unauthenticated call and relaying a 401 the owner cannot trace.
--------------------------------------------------------------------------- */
import createClient, { type Client } from "openapi-fetch";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { components, paths } from "./generated/openapi.js";
import { failure, problemResult } from "./errors.js";

export type ApiClient = Client<paths>;
export type Problem = components["schemas"]["Problem"];

/** What `openapi-fetch` calls: a `Request` in, a `Response` out. `globalThis.fetch` fits. */
export type FetchLike = (request: Request) => Promise<Response>;

export type ApiOptions = {
  /** Where Khipu answers, without `/api`: `http://localhost:3000`. */
  url: string | undefined;
  token: string | undefined;
  fetch?: FetchLike;
  /** How long the answer to `GET /token` is kept, in ms. Default 60 s; 0 asks every time. */
  callerTtlMs?: number;
  /** The clock, in epoch milliseconds. Tests inject one to expire a confirmation handle. */
  now?: () => number;
  /** Wait this many ms. Tests inject one that advances their clock instead of waiting. */
  sleep?: (ms: number) => Promise<void>;
};

/** `status` is the API's HTTP status when it answered at all; absent when it could not be reached. */
export type Outcome<T> = { ok: true; data: T } | { ok: false; result: CallToolResult; status?: number };

/** `GET /token`: the calling token, as the API describes it (khipu-private#270). */
export type Caller = components["schemas"]["Token"];

/**
 * HOW LONG A TOKEN'S DESCRIPTION IS TRUSTED. The tool list is rebuilt for every
 * connection or request, and `GET /token` is one call, but an agent run is a burst of
 * them. A minute keeps a burst at one call, and bounds how long a revoked or narrowed
 * token goes on listing tools it can no longer run, which the API refuses anyway.
 */
export const CALLER_TTL_MS = 60_000;

export type Api = {
  /**
   * The calling token's own description, cached per client (one client is one token).
   * A failure is not cached, so a Khipu that was down is asked again next time.
   */
  caller(): Promise<Outcome<Caller>>;
  /** The caller's token. A write tool signs its confirmation handle with it (write.ts). */
  token: string | undefined;
  now(): number;
  /** Wait; `wait_for_job` polls with it, so tests move the clock rather than the wall. */
  sleep(ms: number): Promise<void>;
  /** Set when the server is not configured: what every call would answer. */
  unconfigured?: CallToolResult;
  /** Run one call against the API. Never throws; every failure is an `isError` result. */
  request<T>(run: (client: ApiClient) => Promise<{ data?: unknown; error?: unknown; response: Response }>): Promise<Outcome<T>>;
};

export function createApiClient(options: ApiOptions): Api {
  const { url, token } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const unset = !url ? "KHIPU_URL is not set" : !token ? "KHIPU_TOKEN is not set" : null;
  if (unset || !url || !token) {
    const result = failure(
      `${unset}. Create a Personal Access Token in Khipu (Account, Tokens) and pass it to the MCP server as KHIPU_TOKEN, with KHIPU_URL pointing at your Khipu instance.`,
    );
    return {
      token: undefined, now, sleep, unconfigured: result,
      request: async () => ({ ok: false, result }), caller: async () => ({ ok: false, result }),
    };
  }

  const client = createClient<paths>({
    baseUrl: `${url.replace(/\/+$/, "")}/api`,
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    fetch: options.fetch ?? ((request) => globalThis.fetch(request)),
  });

  let cached: { at: number; caller: Caller } | undefined;
  const ttl = options.callerTtlMs ?? CALLER_TTL_MS;

  const api: Api = {
    token,
    now,
    sleep,
    async caller() {
      if (cached && now() - cached.at < ttl) return { ok: true as const, data: cached.caller };
      const r = await api.request<Caller>((c) => c.GET("/token"));
      if (r.ok) cached = { at: now(), caller: r.data };
      return r;
    },
    async request<T>(run: (client: ApiClient) => Promise<{ data?: unknown; error?: unknown; response: Response }>) {
      try {
        const { data, error, response } = await run(client);
        if (response.ok && data !== undefined) return { ok: true as const, data: data as T };
        return { ok: false as const, result: problemResult(response.status, error), status: response.status };
      } catch (e) {
        /* THE DETAIL GOES TO THE OPERATOR'S STDERR, NOT INTO THE RESULT. Over HTTP the
           result goes to a remote caller who holds only a token, and the address and the
           connection error ("connect ECONNREFUSED 10.1.2.3:3000") map the network behind
           it. stdout carries the stdio protocol, so only stderr is safe (F-018af2b30f). */
        console.error(`khipu-mcp: could not reach Khipu at ${url}: ${e instanceof Error ? e.message : String(e)}`);
        return {
          ok: false as const,
          result: failure("Could not reach Khipu. Check that KHIPU_URL is right and Khipu is running."),
        };
      }
    },
  };
  return api;
}
