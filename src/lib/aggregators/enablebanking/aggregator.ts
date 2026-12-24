import { bankIdentity } from "../identity";
import {
  AggregatorError,
  type Aggregator,
  type AggregatorFetch,
  type ConsentEnding,
  type ConsentRef,
  type PsuHeaders,
} from "../types";
import { assembleFetch, type FetchedAccount } from "./assemble";
import { createEnableBankingClient, selectPsuHeaders, type Transport } from "./client";
import { EnableBankingError } from "./errors";
import { guaranteedSince } from "../window";
import { accountKey } from "./map";
import type { ApplicationSigner } from "./signing";

/* ---------------------------------------------------------------------------
   ENABLE BANKING, BEHIND THE AGGREGATOR PORT.

   The client (`client.ts`) speaks the vendor; the mapper (`map.ts`) decides what
   a row means; this file is the seam between them and the port, and adds three
   things neither has.

   ERRORS BECOME PORT KINDS AT THIS BOUNDARY, by the vendor's code (`errors.ts`),
   so nothing above it ever sees an `EnableBankingError` or a status. A transport
   failure (a timeout, a refused socket) is NOT translated: it is not the vendor
   refusing anything, and calling it `unknown` would make it look like one.

   A CONSENT THAT HAS ENDED IS SAID SO THREE WAYS, all as `consent-ended`: its
   date has passed (refused here, without a call that can only fail), the session
   reports a non-authorised status, or a call answers EXPIRED/REVOKED/CLOSED_SESSION.
   `ended` names which, because the store keeps `expired` and `revoked` apart.

   PSU HEADERS ARE ALL OR NONE. A bank's `required_psu_headers` is on its listing,
   not on the session, so when the reader's headers are offered the listing is
   read once to check they cover it; when they do not, NONE are sent and the
   fetch runs as a background one, which the vendor accepts (four a day) where a
   partial set is refused outright. With no headers offered the listing is not
   read at all.

   ONE ACCOUNT THE BANK WILL NOT SERVE does not sink the others: an `account`
   error skips it, names it in the warnings, and it appears in `missingAccounts`
   because the Consent still covers it. Every other error ends the fetch.

   NOTHING HERE PERSISTS. The Service hands the result to the importer.
--------------------------------------------------------------------------- */

export const ENABLE_BANKING_ID = "enablebanking";

/** A personal reader's own accounts. The free restricted mode is for exactly this (ADR-0016). */
const PSU_TYPE = "personal" as const;

const ENDED_BY_CODE: Partial<Record<string, ConsentEnding>> = {
  EXPIRED_SESSION: "expired",
  REVOKED_SESSION: "revoked",
  CLOSED_SESSION: "closed",
};

/* A session that is not AUTHORIZED cannot be read. The terminal statuses end the
   Consent; one still pending was never completed, which is Khipu calling fetch on
   something it should not have stored, so it is a `request` error. */
const ENDED_BY_STATUS: Partial<Record<string, ConsentEnding>> = {
  EXPIRED: "expired",
  REVOKED: "revoked",
  CLOSED: "closed",
  CANCELLED: "closed",
  INVALID: "closed",
};

function translate(e: unknown): unknown {
  if (!(e instanceof EnableBankingError)) return e;
  const ended = e.kind === "consent-ended" ? ENDED_BY_CODE[e.code ?? ""] : undefined;
  return new AggregatorError(e.kind, e.message, { code: e.code, ended, cause: e });
}

async function vendor<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    throw translate(e);
  }
}

/** RFC 3339 to epoch seconds. The vendor writes microseconds and an offset; both parse. */
function epochSeconds(s: string): number {
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) throw new AggregatorError("unknown", `The vendor sent a date that could not be read: ${s}.`);
  return Math.floor(ms / 1000);
}

export function enableBankingAggregator(opts: {
  applicationId: string;
  signer: ApplicationSigner;
  transport?: Transport;
  baseUrl?: string;
  /** Milliseconds, like `Date.now`. */
  now?: () => number;
}): Aggregator {
  const now = opts.now ?? Date.now;
  const client = createEnableBankingClient({
    signer: opts.signer, applicationId: opts.applicationId, transport: opts.transport, baseUrl: opts.baseUrl, now,
  });

  async function headersFor(bank: { name: string; country: string }, psu: PsuHeaders | undefined) {
    if (!psu || !Object.values(psu).some((v) => v)) return undefined;
    const listing = await vendor(client.aspsps({ country: bank.country, psuType: PSU_TYPE }));
    const entry = listing.find((a) => a.name === bank.name && a.country === bank.country);
    const chosen = selectPsuHeaders(entry?.required_psu_headers, psu);
    return chosen.ok ? chosen.headers : undefined;
  }

  /* ONE ACCOUNT'S ROWS FROM A DAY, or its whole history when no day is named.
     A bank that keeps fewer than the ninety guaranteed days, or counts them in its
     own timezone an hour ahead of UTC, still refuses a capped window as
     WRONG_TRANSACTIONS_PERIOD. The vendor's answer to that is `longest`, which
     starts from the earliest row the bank has and never refuses for the window, so
     the request is asked once more that way rather than failing the sync. Rows
     from before `since` can come back with it; the importer is idempotent on
     their ids, so a repeat is a no-op, never a double count. */
  async function transactionsSince(uid: string, since: string | undefined, psu: PsuHeaders | undefined) {
    if (since === undefined) return vendor(client.transactions(uid, { strategy: "longest" }, psu));
    try {
      return await client.transactions(uid, { dateFrom: since, strategy: "default" }, psu);
    } catch (e) {
      if (!(e instanceof EnableBankingError && e.code === "WRONG_TRANSACTIONS_PERIOD")) throw translate(e);
      return vendor(client.transactions(uid, { strategy: "longest" }, psu));
    }
  }

  return {
    id: ENABLE_BANKING_ID,

    async banks(country) {
      const listing = await vendor(client.aspsps({ country, psuType: PSU_TYPE }));
      return listing.flatMap((a) => {
        const id = bankIdentity(ENABLE_BANKING_ID, { name: a.name, country: a.country });
        if (!id.offered) return [];
        return [{
          name: a.name,
          country: a.country,
          sourceId: id.sourceId,
          known: id.known,
          beta: a.beta === true,
          maxConsentSeconds: a.maximum_consent_validity,
          ...(a.logo ? { logo: a.logo } : {}),
        }];
      });
    },

    async startConsent(req) {
      const id = bankIdentity(ENABLE_BANKING_ID, req.bank);
      if (!id.offered) throw new AggregatorError("request", id.reason);
      const res = await vendor(client.startAuthorization({
        access: { valid_until: new Date(req.validUntil * 1000).toISOString() },
        aspsp: { name: req.bank.name, country: req.bank.country },
        state: req.state,
        redirect_url: req.redirectUrl,
        psu_type: PSU_TYPE,
        ...(req.language ? { language: req.language } : {}),
      }));
      return { url: res.url };
    },

    async completeConsent(code) {
      const s = await vendor(client.authorizeSession(code));
      const bank = { name: s.aspsp.name, country: s.aspsp.country };
      const id = bankIdentity(ENABLE_BANKING_ID, bank);
      if (!id.offered) {
        // Not reachable through `startConsent`; a Consent for a bank Khipu does not offer is ended, not kept.
        await vendor(client.deleteSession(s.session_id)).catch(() => undefined);
        throw new AggregatorError("request", id.reason);
      }
      return {
        sessionId: s.session_id,
        validUntil: epochSeconds(s.access.valid_until),
        bank,
        sourceId: id.sourceId,
        accounts: [...new Set((s.accounts ?? []).map((a) => accountKey(a).externalId))],
      };
    },

    async fetch(consent: ConsentRef, o = {}): Promise<AggregatorFetch> {
      if (consent.validUntil <= Math.floor(now() / 1000)) {
        throw new AggregatorError("consent-ended", "The consent has passed its end date; renew it at the bank.", { ended: "expired" });
      }
      const s = await vendor(client.session(consent.sessionId));
      if (s.status !== "AUTHORIZED") {
        const ended = ENDED_BY_STATUS[s.status];
        if (ended) throw new AggregatorError("consent-ended", `The consent is ${s.status.toLowerCase()} at the bank.`, { ended });
        throw new AggregatorError("request", `The consent was never completed (it is ${s.status}).`);
      }
      const psu = await headersFor(s.aspsp, o.psu);
      /* NEVER MORE THAN THE BANK GUARANTEES (`../window.ts`): one day past ninety is
         not answered with ninety, it is refused outright as WRONG_TRANSACTIONS_PERIOD. */
      const since = guaranteedSince(new Date(now()).toISOString().slice(0, 10), o.since);

      const fetched: FetchedAccount[] = [];
      const unreadable: Array<{ label: string; why: string }> = [];
      for (const uid of s.accounts ?? []) {
        try {
          const resource = await vendor(client.accountDetails(uid, psu));
          const balances = await vendor(client.balances(uid, psu));
          const walk = await transactionsSince(uid, since, psu);
          fetched.push({ resource, balances, rows: walk.transactions });
        } catch (e) {
          if (e instanceof AggregatorError && e.kind === "account") {
            unreadable.push({ label: "An account under this consent", why: e.message });
            continue;
          }
          throw e;
        }
      }
      return assembleFetch(consent.accounts, fetched, unreadable, { name: s.aspsp.name, country: s.aspsp.country });
    },

    async endConsent(sessionId, psu) {
      try {
        await vendor(client.deleteSession(sessionId, psu));
      } catch (e) {
        if (e instanceof AggregatorError && e.kind === "consent-ended") return;
        throw e;
      }
    },

    async checkApplication() {
      const a = await vendor(client.application());
      return {
        name: a.name,
        production: a.environment === "PRODUCTION",
        active: a.active === true,
        redirectUrls: a.redirect_urls ?? [],
      };
    },
  };
}
