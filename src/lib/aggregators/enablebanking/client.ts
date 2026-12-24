import { bounded } from "@/lib/sources/timeout";
import { EnableBankingError } from "./errors";
import type { PsuHeaders } from "../types";
import { applicationToken, type ApplicationSigner } from "./signing";
import type {
  EbAccountResource,
  EbApplication,
  EbAspsp,
  EbAuthorizeSessionResponse,
  EbBalance,
  EbErrorResponse,
  EbGetSessionResponse,
  EbHalTransactions,
  EbStartAuthorizationRequest,
  EbStartAuthorizationResponse,
  EbTransaction,
  EbTransactionStatus,
} from "./wire";

/* ---------------------------------------------------------------------------
   THE ENABLE BANKING CLIENT: the account-information calls, nothing else.

   It speaks the vendor's shapes and interprets none of them; `map.ts` decides
   what a row means. Endpoints, headers and query parameters are the API
   reference's (enablebanking.com/docs/api/reference/, read 2026-12-09).

   THE TRANSPORT IS INJECTED. The default is `fetch` under the per-request
   deadline every other API adapter uses (`sources/timeout.ts`); a test hands in
   a scripted one, so `test:unit` never opens a socket, and the probe script
   hands in one that also writes each raw body to a scratch directory. That is
   the whole reason it is a parameter and not an import.

   PAGINATION IS WALKED HERE, TO THE END. "You may receive an empty list of
   transactions and a continuation key ... you must keep calling the API until no
   continuation key is returned" (FAQ). A walk that stopped at the first empty
   page would read as a quiet account and lose everything after it. A key that
   comes back twice is refused rather than followed, since following it is a
   loop that never ends and never fails.

   PSU HEADERS ARE PASSED, NEVER INVENTED. Their presence tells the bank the
   reader is present, which lifts the four-a-day background limit (FAQ). Only a
   reader-initiated sync may send them (ADR-0017), so the caller supplies them
   from the reader's own request; this file forwards what it is given and adds
   nothing. `selectPsuHeaders` enforces the vendor's all-or-none rule.
--------------------------------------------------------------------------- */

export const ENABLE_BANKING_API = "https://api.enablebanking.com";

/** The message an inactive application's refusal carries, with no code (spike #76). */
const INACTIVE_APPLICATION = /^application is not active\b/i;

export type TransportRequest = {
  method: "GET" | "POST" | "DELETE";
  url: string;
  /** Lower-case names. */
  headers: Record<string, string>;
  body?: string;
};

export type TransportResponse = { status: number; body: string };

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

/** `fetch`, bounded per request with the body read inside the deadline. */
export const fetchTransport: Transport = (req) =>
  bounded("Enable Banking", async (signal) => {
    const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal });
    return { status: res.status, body: await res.text() };
  });

/* The PSU header names the reference lists, a bank's `required_psu_headers` naming a
   subset. They are the Berlin Group's and not this vendor's, so the port owns them. */
export { PSU_HEADER_NAMES } from "../types";
export type { PsuHeaders } from "../types";

/**
 * The reader's headers for a bank, or the names that are missing. "Either all
 * required PSU headers or none of PSU headers are to be provided, otherwise
 * PSU_HEADER_NOT_PROVIDED error will be returned" (reference § ASPSPData). When
 * the set is complete, every header offered is sent, as the FAQ recommends.
 * Names are compared without case: the reference writes `Psu-User-Agent`, a
 * bank's entry has been seen to write `psu-user-agent`.
 */
export function selectPsuHeaders(
  required: readonly string[] | undefined,
  offered: PsuHeaders,
): { ok: true; headers: PsuHeaders } | { ok: false; missing: string[] } {
  const have = new Set(
    Object.entries(offered).filter(([, v]) => typeof v === "string" && v.length > 0).map(([k]) => k.toLowerCase()),
  );
  const missing = (required ?? []).filter((name) => !have.has(name.toLowerCase()));
  return missing.length ? { ok: false, missing } : { ok: true, headers: offered };
}

export type TransactionQuery = {
  /** YYYY-MM-DD, inclusive, UTC. Whole days: ADR-0016 § Only booked rows. */
  dateFrom?: string;
  dateTo?: string;
  /** `longest` right after consent, for the history the bank gives in its first hour. */
  strategy?: "default" | "longest";
  status?: EbTransactionStatus;
};

export type TransactionWalk = {
  transactions: EbTransaction[];
  pages: number;
  /** Pages that held no rows but still carried a key. Counted so the probe can say how often it happens. */
  emptyPagesWithKey: number;
};

/** A walk that needs more pages than this is broken, not long. */
export const MAX_TRANSACTION_PAGES = 5_000;

export type EnableBankingClient = ReturnType<typeof createEnableBankingClient>;

export function createEnableBankingClient(opts: {
  signer: ApplicationSigner;
  applicationId: string;
  transport?: Transport;
  baseUrl?: string;
  now?: () => number;
}) {
  const transport = opts.transport ?? fetchTransport;
  const base = (opts.baseUrl ?? ENABLE_BANKING_API).replace(/\/$/, "");

  async function call<T>(
    method: TransportRequest["method"],
    path: string,
    o: { query?: Record<string, string | undefined>; body?: unknown; psu?: PsuHeaders } = {},
  ): Promise<T> {
    const url = new URL(`${base}${path}`);
    for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);

    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${applicationToken(opts.signer, opts.applicationId, { now: opts.now })}`,
    };
    for (const [k, v] of Object.entries(o.psu ?? {})) if (v) headers[k.toLowerCase()] = v;
    let body: string | undefined;
    if (o.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(o.body);
    }

    const res = await transport({ method, url: url.toString(), headers, body });
    let parsed: unknown;
    try {
      parsed = res.body ? JSON.parse(res.body) : undefined;
    } catch {
      parsed = undefined;
    }

    if (res.status < 200 || res.status >= 300) {
      const e = (parsed && typeof parsed === "object" ? parsed : {}) as EbErrorResponse;
      const code = typeof e.error === "string" ? e.error : null;
      const said = typeof e.message === "string" ? e.message : "no message";
      /* AN APPLICATION NOT YET ACTIVE IS REFUSED WITH NO CODE AT ALL, only a 403
         and this message (spike #76, 2026-12-09). A production application starts
         inactive until an account is linked to it, so this is the first thing a
         new reader meets; left to the code map it is `unknown`, and Settings'
         Test could not tell them what to do. The message is matched only when
         the vendor sends no code, so a code always wins. */
      if (!code && INACTIVE_APPLICATION.test(said)) {
        throw new EnableBankingError(
          null,
          res.status,
          "The Enable Banking application is not active yet. Link an account to it in the Enable Banking " +
            "Control Panel (a production application starts inactive), or request activation there.",
          e.detail,
          "application",
        );
      }
      throw new EnableBankingError(
        code,
        res.status,
        `Enable Banking refused ${method} ${path}: ${code ?? "no error code"} (${said}).`,
        e.detail,
      );
    }
    if (parsed === undefined) {
      throw new EnableBankingError(null, res.status, `Enable Banking answered ${method} ${path} with a body that is not JSON.`);
    }
    return parsed as T;
  }

  return {
    /** The application the token names. What Settings' Test calls first. */
    application: () => call<EbApplication>("GET", "/application"),

    aspsps: async (q: { country?: string; psuType?: "personal" | "business" } = {}) =>
      (await call<{ aspsps: EbAspsp[] }>("GET", "/aspsps", {
        query: { country: q.country, psu_type: q.psuType, service: "AIS" },
      })).aspsps,

    /* A production application accepts only an HTTPS `redirect_url`: confirmed
       by spike #76, where the Control Panel refused an http:// URL on a
       production application and accepted it on a sandbox one. A redirect not
       whitelisted is `REDIRECT_URI_NOT_ALLOWED`, kind `redirect`. */
    startAuthorization: (req: EbStartAuthorizationRequest) =>
      call<EbStartAuthorizationResponse>("POST", "/auth", { body: req }),

    authorizeSession: (code: string) => call<EbAuthorizeSessionResponse>("POST", "/sessions", { body: { code } }),

    session: (sessionId: string) => call<EbGetSessionResponse>("GET", `/sessions/${encodeURIComponent(sessionId)}`),

    deleteSession: (sessionId: string, psu?: PsuHeaders) =>
      call<{ message: string }>("DELETE", `/sessions/${encodeURIComponent(sessionId)}`, { psu }),

    accountDetails: (uid: string, psu?: PsuHeaders) =>
      call<EbAccountResource>("GET", `/accounts/${encodeURIComponent(uid)}/details`, { psu }),

    balances: async (uid: string, psu?: PsuHeaders): Promise<EbBalance[]> =>
      (await call<{ balances: EbBalance[] }>("GET", `/accounts/${encodeURIComponent(uid)}/balances`, { psu })).balances ?? [],

    async transactions(uid: string, q: TransactionQuery, psu?: PsuHeaders): Promise<TransactionWalk> {
      const out: EbTransaction[] = [];
      const seen = new Set<string>();
      let key: string | undefined;
      let pages = 0;
      let emptyPagesWithKey = 0;
      do {
        if (pages >= MAX_TRANSACTION_PAGES) {
          throw new Error(`Enable Banking returned more than ${MAX_TRANSACTION_PAGES} pages of transactions; stopped.`);
        }
        const page = await call<EbHalTransactions>("GET", `/accounts/${encodeURIComponent(uid)}/transactions`, {
          query: {
            date_from: q.dateFrom,
            date_to: q.dateTo,
            strategy: q.strategy,
            transaction_status: q.status,
            continuation_key: key,
          },
          psu,
        });
        pages++;
        const rows = page.transactions ?? [];
        out.push(...rows);
        key = page.continuation_key ?? undefined;
        if (key !== undefined) {
          if (rows.length === 0) emptyPagesWithKey++;
          if (seen.has(key)) throw new Error("Enable Banking repeated a continuation key; the walk was stopped.");
          seen.add(key);
        }
      } while (key !== undefined);
      return { transactions: out, pages, emptyPagesWithKey };
    },
  };
}
