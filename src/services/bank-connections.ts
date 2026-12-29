/* ---------------------------------------------------------------------------
   CONNECTING A BANK THROUGH THE AGGREGATOR, AS A SERVICE (spec #73, #82;
   ADR-0016, ADR-0017, ADR-0009).

   THE LIFE OF A CONSENT, IN THE ORDER A READER MEETS IT:

     listBanks             the banks for a country, defaulting to the residence
     startBankConsent      a single-use state, the validity clamped to the bank's
                           maximum, and the URL to send the reader to
     completeBankConsent   the callback: spend the state, complete the Consent,
                           store it beside the bank's Connection, and start the
                           full-history pull as a job
     (requestSync)         a sync on the `aggregator` route: `./sources.ts`
     listBankConnections   a row per bank: state, renew-by, last sync, what the
                           bank sends, and the notice fourteen days before the end
     disconnectBank        end the session at the vendor, keep every row

   A BANK READ THIS WAY IS STILL THAT BANK (GLOSSARY § Aggregator). Its Connection
   is on the `aggregator` route under the Source `identity.ts` names, and the
   bank's own name is stored on it (`label`), so a minted key such as
   `enablebanking:DE:…` never reaches a screen. The vendor is named nowhere here.

   THE STATE IS SPENT BEFORE THE BANK IS ASKED. It is a random value, stored only
   as its SHA-256 and good for thirty minutes, bound to the reader and to the bank
   they chose; `consumeConsentState` is one `DELETE … RETURNING`, so two callbacks
   carrying one state cannot both win, and an expired or replayed one is refused
   in the same words as one never issued (a stranger learns nothing from the
   difference). The Consent that comes back must be for the bank the state names.

   NETWORK CALLS STAY OUT OF TRANSACTIONS, as in `./bank-application.ts`: each
   flow is a plain function that checks the Permission, talks to the vendor, and
   records through a write Operation (`issueBankConsentState`,
   `spendBankConsentState`, `recordBankConsent`, `recordBankDisconnect`) that
   carries the audit row and `dry_run`.

   A CONSENT WITH NO ACCOUNTS IS AN OUTCOME (ADR-0016 § What the reader is told):
   in the vendor's restricted mode an account not linked in its console is left
   out. The Connection stays `configured`, with the instruction, and nothing is
   pulled. The vendor answering `no-accounts` instead is read the same way.

   RENEWAL IS CONNECTING AGAIN. The new Consent replaces the old one on the same
   Connection, and the accounts arrive under the same keys (IBAN, else the
   vendor's hash), so the importer reattaches them: renewal never makes an account.

   STARTING AND COMPLETING ARE `sessionOnly` (#192, ADR-0045): the web, or the reader's
   native app, and no other bearer. One an app started comes back to the same callback and
   is forwarded to the app (`./bank-consent-return.ts`), which completes it here.

   HTTPS. Starting a Consent is refused without an `https:` base URL
   (`lib/aggregators/redirect.ts`, confirmed by spike #76), and
   `listBankConnections` says so up front, so a reader does not find out at
   their bank.
--------------------------------------------------------------------------- */
import { randomBytes } from "node:crypto";
import { aggregatorFor } from "@/lib/aggregators/registry";
import { bankIdentity, mintedSourceCountry } from "@/lib/aggregators/identity";
import { consentRedirect, type ConsentRedirect } from "@/lib/aggregators/redirect";
import type { ComparisonVerdict } from "@/lib/aggregators/comparison";
import { CONNECTED_REASONS, type BankConsentReason } from "@/lib/aggregators/consent-reason";
import { readSwitch, type SwitchView } from "@/lib/sources/bank-switch";
import { describeFeed, parseFeed, type FeedSummary } from "@/lib/aggregators/feed-report";
import {
  AggregatorError, PSU_HEADER_NAMES, type Aggregator, type Bank, type BankEntry, type PsuHeaders,
} from "@/lib/aggregators/types";
import { institutionLabel } from "@/lib/sources/registry";
import { SourceUnreachable } from "@/lib/sources/timeout";
import { getProfile as readProfile } from "@/lib/profile";
import type { Scope } from "@/lib/scope";
import { consentInForce, type ConsentStatus } from "@/domain/aggregator";
import { AGGREGATOR_ROUTE, CONNECTION_STATES, type ConnectionState } from "@/domain/connections";
import {
  assertMay, assertSession, defineOperation, OperationNotFound, OperationRefused, type Ctx, type RunOptions,
} from "./operation";
import { hashConsentState } from "./bank-consent-return";
import { requestSync, JobBusy } from "./sources";
import type { JobView } from "./jobs";
import { isoDay } from "@/lib/iso-day";


/** The renewal notice appears this many days before a Consent ends (spec #73 story 41). */
export const RENEWAL_NOTICE_DAYS = 14;

/** What a Consent with no accounts leaves on the Connection (ADR-0016). */
export const NO_ACCOUNTS_DETAIL =
  "Your bank gave permission but shared no accounts. Link them in your bank application's console (see Bank connections), then connect this bank again.";

const DAY = 86_400;
const nowSeconds = () => Math.floor(Date.now() / 1000);

/* --------------------------------- helpers --------------------------------- */

/**
 * The PSU headers from the reader's own request: what a bank reads as "the reader is
 * present" (ADR-0017). For the adapter that has the request (a server action, the
 * callback), because a job never sees it. The client address is the first hop a
 * proxy recorded, else the proxy's own `x-real-ip`; a header that is absent stays
 * absent, and the Aggregator then sends all of them or none (a partial set is refused).
 */
export function psuHeadersFrom(headers: { get(name: string): string | null }): PsuHeaders {
  const out: PsuHeaders = {};
  const ip = headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip")?.trim();
  if (ip) out["Psu-Ip-Address"] = ip;
  const from: Array<[(typeof PSU_HEADER_NAMES)[number], string]> = [
    ["Psu-User-Agent", "user-agent"], ["Psu-Referer", "referer"], ["Psu-Accept", "accept"],
    ["Psu-Accept-Charset", "accept-charset"], ["Psu-Accept-Encoding", "accept-encoding"],
    ["Psu-Accept-Language", "accept-language"],
  ];
  for (const [psu, header] of from) {
    const v = headers.get(header)?.trim();
    if (v) out[psu] = v;
  }
  return out;
}

export type BankConnectReadiness = ConsentRedirect & {
  /** True when a Consent can be started: an `https:` base URL. */
  available: boolean;
};

/** Whether connecting a bank is possible here, and the exact redirect URL to whitelist. Makes no call. */
export function bankConnectReadiness(): BankConnectReadiness {
  const r = consentRedirect();
  return { ...r, available: r.https && r.url !== null };
}

/**
 * Where the callback sends the reader afterwards: Sources' Connections tab, carrying a CODE (`lib/aggregators/consent-reason.ts`)
 * and never text. The page owns the sentences, so a crafted link cannot put its own words in Khipu's UI.
 */
export function bankConsentReturnUrl(requestUrl: string, outcome: { reason: BankConsentReason; sourceId?: string }): string {
  const base = process.env.APP_BASE_URL?.trim();
  let root: URL;
  try { root = new URL(base || requestUrl); } catch { root = new URL(requestUrl); }
  const to = new URL(`${root.pathname.replace(/\/+$/, "")}/sources/connections`, root.origin);
  to.searchParams.set("bank", CONNECTED_REASONS.includes(outcome.reason) ? "connected" : "refused");
  to.searchParams.set("reason", outcome.reason);
  if (outcome.sourceId) to.searchParams.set("source", outcome.sourceId);
  return to.toString();
}

const withCode = (e: AggregatorError): string =>
  e.code && !e.message.includes(e.code) ? `${e.message} (${e.code})` : e.message;

/** The reader's Aggregator, or a refusal that says what to set up. */
async function aggregatorOf(scope: Scope): Promise<Aggregator> {
  try {
    return aggregatorFor(await scope.store.aggregator.application());
  } catch (e) {
    if (e instanceof AggregatorError) throw new OperationRefused(e.message);
    throw e;
  }
}

/** A vendor refusal as the reader's refusal; anything else propagates. */
function refusedBy(e: unknown, doing: string, reason?: BankConsentReason): never {
  const refuse = (message: string) => reason ? new BankConsentRefused(reason, message) : new OperationRefused(message);
  if (e instanceof AggregatorError) throw refuse(`${doing}: ${withCode(e)}`);
  if (e instanceof SourceUnreachable) throw refuse(`${doing}: ${e.message}`);
  throw e;
}

async function countryOf(scope: Scope, given: string | undefined): Promise<string> {
  const c = given?.trim().toUpperCase() || (await readProfile(scope)).residence;
  if (!c) throw new OperationRefused("Choose a country: no residence is set to default to.");
  if (!/^[A-Z]{2}$/.test(c)) throw new OperationRefused("country must be a two-letter country code.");
  return c;
}

/* ------------------------------- the bank list ------------------------------ */

export type BankList = { country: string; banks: Bank[] };

/**
 * The banks the reader can connect in a country, already named as Sources, beta
 * marked, each with its longest Consent. The country defaults to the reader's
 * residence (story 13). Trade Republic is never among them.
 */
export async function listBanks(ctx: Ctx, input: { country?: string } = {}): Promise<BankList> {
  assertMay(ctx, "listBanks", "khipu.sources.read");
  const country = await countryOf(ctx.scope, input.country);
  const aggregator = await aggregatorOf(ctx.scope);
  try {
    const banks = await aggregator.banks(country);
    return { country, banks: [...banks].sort((a, b) => a.name.localeCompare(b.name)) };
  } catch (e) { refusedBy(e, "The bank list could not be read"); }
}

/* ------------------------------ starting one ------------------------------- */

/**
 * Store a state's hash for this reader and bank. The write half of `startBankConsent`. WHETHER
 * AN APP STARTED IT IS READ FROM THE ACTOR, never from the input: it decides where the bank's
 * answer goes, so it is not a caller's to claim.
 */
export const issueBankConsentState = defineOperation<{ stateHash: string; sourceId: string }, { expiresAt: number }>({
  name: "issueBankConsentState",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i) => `bank-consent:${i.sourceId}`,
  run: async (ctx, i) => ctx.scope.store.aggregator.issueConsentState(
    i.stateHash, i.sourceId, nowSeconds(), ctx.actor.kind === "APP_SESSION",
  ),
});

export type BankConsentStart = {
  /** Send the reader here. Null on a dry run, which asks the bank nothing. */
  url: string | null;
  sourceId: string;
  /** When the Consent will end if granted, epoch seconds: the bank's maximum unless a shorter one was asked for. */
  validUntil: number;
  /** When the link stops working, epoch seconds (thirty minutes). */
  expiresAt: number;
};

/**
 * Start a Consent at the reader's bank. Refused without HTTPS, without a usable
 * application, and for a bank the vendor does not list. `validUntil` (epoch seconds)
 * defaults to the bank's maximum and is clamped to it (decision 3 for #82: the port
 * passes it through, so this is the one place that bounds it).
 * `sessionOnly`: see the header.
 */
export const startBankConsent = Object.assign(async (
  ctx: Ctx, input: { bank: BankEntry; validUntil?: number; language?: string }, options: RunOptions = {},
): Promise<BankConsentStart> => {
  assertSession(ctx.actor, "startBankConsent");
  assertMay(ctx, "startBankConsent", "khipu.sources.write");
  const ready = bankConnectReadiness();
  if (!ready.available || !ready.url) throw new OperationRefused(ready.reason ?? "Connecting a bank is not available here.");

  const name = String(input.bank?.name ?? "").trim();
  const country = String(input.bank?.country ?? "").trim().toUpperCase();
  if (!name || !/^[A-Z]{2}$/.test(country)) throw new OperationRefused("Choose a bank and its country.");

  const aggregator = await aggregatorOf(ctx.scope);
  const identity = bankIdentity(aggregator.id, { name, country });
  if (!identity.offered) throw new OperationRefused(identity.reason);

  let bank: Bank | undefined;
  try { bank = (await aggregator.banks(country)).find((b) => b.name === name); } catch (e) { refusedBy(e, "The bank list could not be read"); }
  if (!bank) throw new OperationNotFound(`${name} is not on the list of banks for ${country}.`);

  const now = nowSeconds();
  const longest = now + bank.maxConsentSeconds;
  if (input.validUntil !== undefined && !(Number.isFinite(input.validUntil) && input.validUntil > now + DAY)) {
    throw new OperationRefused("The permission must last at least a day.");
  }
  const validUntil = Math.min(Math.floor(input.validUntil ?? longest), longest);

  const state = randomBytes(32).toString("base64url");
  const { expiresAt } = await issueBankConsentState(
    ctx, { stateHash: hashConsentState(state), sourceId: bank.sourceId }, { dryRun: options.dryRun },
  );
  if (options.dryRun) return { url: null, sourceId: bank.sourceId, validUntil, expiresAt };

  try {
    const { url } = await aggregator.startConsent({
      bank: { name: bank.name, country: bank.country }, validUntil, redirectUrl: ready.url, state,
      ...(input.language ? { language: input.language } : {}),
    });
    return { url, sourceId: bank.sourceId, validUntil, expiresAt };
  } catch (e) { refusedBy(e, "Your bank could not be asked for permission"); }
}, { operationName: "startBankConsent", permission: "khipu.sources.write" as const, kind: "write" as const, sessionOnly: true });

/* ------------------------------ completing one ----------------------------- */

/**
 * Spend a state: the Source it was issued for, or null when it is unknown, expired or
 * already spent. NULL RATHER THAN A REFUSAL, so the delete commits: a refusal here
 * would roll back the spending of an expired state.
 */
export const spendBankConsentState = defineOperation<{ stateHash: string }, { sourceId: string | null }>({
  name: "spendBankConsentState",
  permission: "khipu.sources.write",
  kind: "write",
  target: () => "bank-consent:state",
  run: async (ctx, i) => ({
    sourceId: (await ctx.scope.store.aggregator.consumeConsentState(i.stateHash, nowSeconds()))?.sourceId ?? null,
  }),
});

type ConsentRecord = {
  sourceId: string;
  bankName: string | null;
  consent: { sessionId: string; validUntil: number; accounts: string[] } | null;
};

/**
 * Store a completed Consent beside the bank's Connection, creating or renewing it,
 * or (`consent: null` or no accounts) leave the Connection `configured` with the
 * console instruction. The write half of `completeBankConsent`.
 */
export const recordBankConsent = defineOperation<ConsentRecord, { state: ConnectionState }>({
  name: "recordBankConsent",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i) => `connection:${i.sourceId}`,
  run: async (ctx, i) => {
    const empty = !i.consent || i.consent.accounts.length === 0;
    await ctx.scope.store.connections.save(i.sourceId, {
      ...(i.bankName ? { label: i.bankName } : {}),
      status: "configured",
      statusDetail: empty
        ? NO_ACCOUNTS_DETAIL
        : `Permission granted until ${isoDay(i.consent!.validUntil)}. Pulling the full history your bank gives.`,
    }, AGGREGATOR_ROUTE);
    if (i.consent) await ctx.scope.store.aggregator.replaceConsent(i.sourceId, { ...i.consent, status: "active" });
    return { state: "configured" };
  },
});

export type BankConsentOutcome = {
  sourceId: string;
  /** Why it ended this way, as a code the callback carries to Settings (never the sentence). */
  reason: BankConsentReason;
  bankName: string;
  /** The full-history pull, or null when there was nothing to pull (no accounts). */
  job: JobView | null;
  /** One sentence for Settings. */
  message: string;
};

/** A refusal of the callback, carrying the code Settings turns into a fixed sentence. The message stays for callers that are not the callback. */
export class BankConsentRefused extends OperationRefused {
  constructor(readonly reason: BankConsentReason, message: string) {
    super(message);
  }
}

/** The reason a vendor failure is shown as: the few kinds the reader can act on, else the generic one. Never the vendor's text or code. */
function reasonOfVendorFailure(e: unknown): BankConsentReason {
  if (!(e instanceof AggregatorError)) return "vendor-error";
  switch (e.kind) {
    case "redirect": return "redirect";
    case "authorization-code": return "authorization-code";
    case "application": return "application";
    default: return "vendor-error";
  }
}

/* NOT WHAT THE WEB SAYS: the callback redirects with the reason's code, and Connections has its own
   sentence for it, which says where to start again (`components/settings/bank-model.ts`). This one is
   the API's `detail`, so it names no page an app does not have. */
const STATE_REFUSED =
  "This bank link is not valid: it was already used, it is more than thirty minutes old, or it was not started here. Start again.";

/**
 * The callback's work (spec #73 § Consent callback): verify and spend the state,
 * complete the Consent, store it, and start the full-history pull as a job. A bad,
 * reused or expired state is a refusal, as is the reader declining at the bank.
 * `psu` is the reader's own request, so the first pull is a user-present one.
 * `sessionOnly`, and checked before the state is spent.
 */
export const completeBankConsent = Object.assign(async (
  ctx: Ctx,
  input: { state?: string | null; code?: string | null; error?: string | null; errorDescription?: string | null; psu?: PsuHeaders },
): Promise<BankConsentOutcome> => {
  assertSession(ctx.actor, "completeBankConsent");
  assertMay(ctx, "completeBankConsent", "khipu.sources.write");
  const state = typeof input.state === "string" ? input.state.trim() : "";
  if (!state) throw new BankConsentRefused("state-invalid", STATE_REFUSED);
  const { sourceId } = await spendBankConsentState(ctx, { stateHash: hashConsentState(state) });
  if (!sourceId) throw new BankConsentRefused("state-invalid", STATE_REFUSED);

  if (input.error) {
    const why = input.errorDescription ? `${input.errorDescription} (${input.error})` : input.error;
    throw new BankConsentRefused("consent-refused", `Your bank did not give permission: ${why}. Nothing was changed.`);
  }
  if (!input.code) throw new BankConsentRefused("no-code", "Your bank sent no authorisation code back. Start again.");

  const aggregator = await aggregatorOf(ctx.scope);
  let completed;
  try {
    completed = await aggregator.completeConsent(input.code);
  } catch (e) {
    if (e instanceof AggregatorError && e.kind === "no-accounts") {
      await recordBankConsent(ctx, { sourceId, bankName: null, consent: null });
      return { sourceId, reason: "no-accounts", bankName: institutionLabel(sourceId), job: null, message: NO_ACCOUNTS_DETAIL };
    }
    refusedBy(e, "Your bank's permission could not be completed", reasonOfVendorFailure(e));
  }
  if (completed.sourceId !== sourceId) {
    throw new BankConsentRefused("wrong-bank", `Your bank answered for ${completed.bank.name}, not the bank this link was started for. Nothing was stored.`);
  }

  const bankName = completed.bank.name;
  await recordBankConsent(ctx, {
    sourceId, bankName,
    consent: { sessionId: completed.sessionId, validUntil: completed.validUntil, accounts: completed.accounts },
  });
  if (!completed.accounts.length) return { sourceId, reason: "no-accounts", bankName, job: null, message: NO_ACCOUNTS_DETAIL };

  /* THE FULL HISTORY, AT ONCE (story 19): many banks give more than 90 days only in
     the hour after consent. Already running is not a failure of the consent. */
  try {
    const job = await requestSync(ctx, { sourceId, route: AGGREGATOR_ROUTE, range: "all", ...(input.psu ? { psu: input.psu } : {}) });
    return { sourceId, reason: "connected", bankName, job, message: `${bankName} is connected. Pulling its full history now.` };
  } catch (e) {
    if (!(e instanceof JobBusy) && !(e instanceof OperationRefused)) throw e;
    return { sourceId, reason: "sync-not-started", bankName, job: null, message: `${bankName} is connected, but its first sync could not start: ${e.message}` };
  }
}, { operationName: "completeBankConsent", permission: "khipu.sources.write" as const, kind: "write" as const, sessionOnly: true });

/* ------------------------------ the bank rows ------------------------------ */

export type BankConnectionView = {
  sourceId: string;
  /** The bank's own name as the vendor lists it. */
  bankName: string;
  /** The bank's country code, for renewing it, or null when the Source is one Khipu had before (`bunq`). Never shown raw. */
  country: string | null;
  state: ConnectionState;
  stateDetail: string | null;
  /** Unix seconds. */
  lastSyncedAt: number | null;
  /** When the Consent ends, unix seconds: "renew by". Null with no Consent. */
  renewBy: number | null;
  /** Whole days until `renewBy`, never negative. Null with no Consent. */
  daysLeft: number | null;
  /** A sentence from `RENEWAL_NOTICE_DAYS` before the end until it ends. Null otherwise. */
  renewalNotice: string | null;
  consentStatus: ConsentStatus | null;
  /** Accounts the Consent covers. */
  accounts: number;
  /** What the bank sends, from the last fetch. Null before the first. */
  sends: FeedSummary | null;
  /**
   * Condition 2 of ADR-0016, with its counts, on a bank whose Source also holds an API Connection
   * (bunq during its trial): the bank connection is COMPARING (#85). Null for every other bank.
   */
  comparison: ComparisonVerdict | null;
  /**
   * The bunq switch (#86): the five conditions beside it while the API Route still reads, and, once it is
   * retired, the reminder to revoke its key. Null for every bank that has no API Connection beside this one.
   * `canSwitch` is computed here, and the switch Operation computes it again: the screen's copy is only a view.
   */
  switch: SwitchView | null;
};

export type BankConnections = {
  /** Whether a bank can be connected here, and the redirect URL to whitelist. */
  connect: BankConnectReadiness;
  connections: BankConnectionView[];
};

const stateOf = (status: string): ConnectionState =>
  (CONNECTION_STATES as readonly string[]).includes(status) ? (status as ConnectionState) : "error";

/** Every bank connected through the Aggregator, with its Consent and what it sends. Makes no call. */
export const listBankConnections = defineOperation({
  name: "listBankConnections",
  permission: "khipu.sources.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<BankConnections> => {
    const now = nowSeconds();
    const consents = new Map((await ctx.scope.store.aggregator.consents()).map((c) => [c.sourceId, c]));
    const all = await ctx.scope.store.connections.listAll();
    const rows = all.filter((c) => c.route === AGGREGATOR_ROUTE);
    /* COMPARING = BOTH CONNECTIONS, THE API ROUTE NOT RETIRED (#85, #86). The verdict and the five conditions
       are computed here, in TypeScript, from the stored lines and rows (`readSwitch`). */
    const switches = new Map<string, Awaited<ReturnType<typeof readSwitch>>>();
    for (const r of rows.filter((r) => all.some((c) => c.sourceId === r.sourceId && c.route === "api"))) {
      switches.set(r.sourceId, await readSwitch(ctx.scope, r.sourceId, now));
    }
    return {
      connect: bankConnectReadiness(),
      connections: rows.map((row) => {
        const consent = consents.get(row.sourceId);
        const bankName = row.label ?? institutionLabel(row.sourceId);
        let state = stateOf(row.status);
        let stateDetail = row.statusDetail;
        /* A Consent past its date is over whether or not a sync has found out yet:
           derived on read, so "renew by" never shows a date in the past as live. */
        if (consent && consent.status === "active" && !consentInForce(consent, now)) {
          state = "expired";
          stateDetail = `Your permission at the bank ended on ${isoDay(consent.validUntil)}. Renew it to sync again; everything imported is kept.`;
        } else if (consent && consent.status !== "active") {
          state = "expired";
        }
        const daysLeft = consent ? Math.max(0, Math.floor((consent.validUntil - now) / DAY)) : null;
        const notice = consent && state !== "expired" && consent.validUntil - now <= RENEWAL_NOTICE_DAYS * DAY
          ? `Your permission at ${bankName} ends on ${isoDay(consent.validUntil)}, in ${daysLeft} day${daysLeft === 1 ? "" : "s"}. Renew it before then to keep syncing.`
          : null;
        const feed = parseFeed(row.feed);
        return {
          sourceId: row.sourceId, bankName, country: mintedSourceCountry(row.sourceId), state, stateDetail, lastSyncedAt: row.lastSyncedAt,
          renewBy: consent?.validUntil ?? null, daysLeft, renewalNotice: notice,
          consentStatus: consent?.status ?? null, accounts: consent?.accounts.length ?? 0,
          sends: feed ? describeFeed(feed) : null,
          comparison: switches.get(row.sourceId)?.view.phase === "trial" ? switches.get(row.sourceId)!.verdict : null,
          switch: switches.get(row.sourceId)?.view ?? null,
        };
      }),
    };
  },
});

/* ------------------------------ disconnecting ------------------------------ */

/** Forget the bank's Aggregator Connection and its Consent. Its accounts and rows stay. The write half. */
export const recordBankDisconnect = defineOperation<{ sourceId: string }, { sourceId: string }>({
  name: "recordBankDisconnect",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i) => `connection:${i.sourceId}`,
  run: async (ctx, i) => {
    if (!(await ctx.scope.store.connections.find(i.sourceId, AGGREGATOR_ROUTE))) throw new OperationNotFound("No such bank connection.");
    await ctx.scope.store.connections.remove(i.sourceId, AGGREGATOR_ROUTE);
    return { sourceId: i.sourceId };
  },
});

export type BankDisconnection = {
  sourceId: string;
  /** The session was ended at the vendor now. False when it had already ended, or with `force` past a failure. */
  sessionEnded: boolean;
  message: string;
};

/**
 * Disconnect a bank: end its session at the vendor, then forget the Connection and
 * its Consent. Every account and transaction it imported stays (story 45). A session
 * that will not end refuses the disconnect, naming why, so nothing is left reading
 * after the reader thinks they left; `force` goes ahead and says the session is the
 * vendor's console's to close. A dry run ends nothing.
 */
export async function disconnectBank(
  ctx: Ctx, input: { sourceId: string; force?: boolean; psu?: PsuHeaders }, options: RunOptions = {},
): Promise<BankDisconnection> {
  assertMay(ctx, "disconnectBank", "khipu.sources.write");
  const connection = await ctx.scope.store.connections.find(input.sourceId, AGGREGATOR_ROUTE);
  if (!connection) throw new OperationNotFound("No such bank connection.");
  const name = connection.label ?? institutionLabel(input.sourceId);
  const consent = await ctx.scope.store.aggregator.consent(input.sourceId);

  let sessionEnded = false;
  let left: string | null = null;
  if (consent?.status === "active" && !options.dryRun) {
    try {
      const aggregator = aggregatorFor(await ctx.scope.store.aggregator.application());
      await aggregator.endConsent(consent.sessionId, input.psu);
      sessionEnded = true;
    } catch (e) {
      if (!(e instanceof AggregatorError) && !(e instanceof SourceUnreachable)) throw e;
      const why = e instanceof AggregatorError ? withCode(e) : e.message;
      if (!input.force) {
        throw new OperationRefused(
          `${name} was not disconnected because its session could not be ended: ${why}. Try again, or disconnect anyway and end it in your bank application's console.`,
        );
      }
      left = why;
    }
  }

  await recordBankDisconnect(ctx, { sourceId: input.sourceId }, { dryRun: options.dryRun });
  return {
    sourceId: input.sourceId,
    sessionEnded,
    message: left
      ? `${name} disconnected; its session could not be ended (${left}), so end it in your bank application's console. Imported data was kept.`
      : `${name} disconnected. Imported data was kept.`,
  };
}
