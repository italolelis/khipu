import { bankIdentity } from "../identity";
import {
  AggregatorError,
  type Aggregator,
  type AggregatorErrorKind,
  type ApplicationCheck,
  type ConsentEnding,
  type PsuHeaders,
} from "../types";
import { assembleFetch } from "../enablebanking/assemble";
import { accountKey } from "../enablebanking/map";
import type {
  EbAccountResource, EbBalance, EbCashAccountType, EbTransaction, EbTransactionStatus,
} from "../enablebanking/wire";

/* ---------------------------------------------------------------------------
   AN IN-PROCESS AGGREGATOR, FOR SEAM 1 (spec #73 § Testing Decisions).

   The Sources Operations (connect the application, Test, start and complete a
   Consent, sync, compare, switch, disconnect) are driven against this, the way
   the Sources tests push a stub adapter into `ADAPTERS`. Install it with
   `useAggregator(() => fake)` from `../registry`; the readiness checks on the
   stored application still run, so the application row must hold an app id and
   some sealed string.

   A BANK IS SCRIPTED IN PLAIN TERMS and turned into the vendor's own shapes
   before going through the SAME assembly the Enable Banking implementation uses
   (`enablebanking/assemble.ts`), so ids, refusals and the feed report are what
   production would produce for those rows. ADR-0016: "the fake is built from the
   Aggregator's published schemas". A row with `ref` keeps that entry reference;
   one without gets the name-based id, so two identical rows on a day are two.

   EVERY CASE SEAM 1 LISTS, and how to script it:

     a Consent past its date           a `validUntil` in the past (refused without a
                                       call), or `expire(sessionId)`: the vendor says so
     a Consent revoked at the bank     `revoke(sessionId)`
     a Consent returning no accounts   a bank with `accounts: []` (an outcome), or
                                       `failNext("completeConsent", "no-accounts")`
     an account vanishing              `dropAccount(sessionId, key)`; it then appears
                                       in `missingAccounts`
     a thin feed                       an account with `thin: true`: no description,
                                       counterparty or counterparty IBAN on any row
     rows without an entry reference   rows without `ref`, repeated as often as needed
     a rate-limit refusal              `failNext("fetch", "rate-limited")`

   Anything else that can fail is `failNext(op, kind)`. `hold()`/`release()` keep a
   fetch open. `calls` records what was asked (op, `since`, the PSU headers), for
   the few assertions about what a Service SENT; assert outcomes otherwise.

   The clock is injected (`now`, milliseconds) so a Consent's date is a test's to
   choose. Bank accounts are live objects: push a row into `bank(name).accounts[i]
   .rows` and the next fetch carries it.
--------------------------------------------------------------------------- */

export type FakeRow = {
  /** The transaction date, YYYY-MM-DD. */
  date: string;
  /** Signed: negative is money out. Sent to the port as a magnitude with a credit/debit marker, as the vendor does. */
  amount: number;
  currency?: string;
  description?: string;
  counterparty?: string;
  counterpartyIban?: string;
  /** The bank's entry reference. Absent: the row gets the name-based id. */
  ref?: string;
  /** Defaults to booked. */
  status?: EbTransactionStatus;
  balanceAfter?: number;
};

export type FakeAccount = {
  /** Keyed by IBAN when given, else by `hash` (the vendor's identification hash). */
  iban?: string;
  hash?: string;
  name?: string;
  type?: EbCashAccountType;
  currency?: string;
  /** The booked balance. `null`: the bank sends only an available balance, so it is withheld. Default 0. */
  balance?: number | null;
  /** Strip description, counterparty and counterparty IBAN from every row. */
  thin?: boolean;
  rows?: FakeRow[];
};

export type FakeBank = {
  name: string;
  country?: string;
  beta?: boolean;
  maxConsentDays?: number;
  /** The accounts linked in the vendor's console, so the ones a Consent will cover. */
  accounts?: FakeAccount[];
};

export type FakeOp = "banks" | "startConsent" | "completeConsent" | "fetch" | "endConsent" | "checkApplication";

export type FakeCall = { op: FakeOp; since?: string; psu?: PsuHeaders; sessionId?: string; country?: string };

type Session = { bank: FakeBank; accounts: FakeAccount[]; ended?: ConsentEnding; dropped: Set<string> };

/** The vendor code each kind is given when a test does not name one. */
const DEFAULT_CODE: Record<AggregatorErrorKind, string | null> = {
  "consent-ended": "EXPIRED_SESSION",
  "rate-limited": "ASPSP_RATE_LIMIT_EXCEEDED",
  "psu-headers": "PSU_HEADER_NOT_PROVIDED",
  application: "UNAUTHORIZED_ACCESS",
  redirect: "REDIRECT_URI_NOT_ALLOWED",
  "no-accounts": "NO_ACCOUNTS_ADDED",
  "authorization-code": "WRONG_AUTHORIZATION_CODE",
  bank: "ASPSP_ERROR",
  account: "ASPSP_ACCOUNT_NOT_ACCESSIBLE",
  request: "WRONG_REQUEST_PARAMETERS",
  unknown: null,
};

const FAKE_ID = "enablebanking";
const iso = (n: number) => (Math.abs(n)).toFixed(2);
const country = (b: FakeBank) => b.country ?? "DE";

function resourceOf(a: FakeAccount, i: number): EbAccountResource {
  const hash = a.hash ?? `fake-hash-${a.iban ?? i}`;
  return {
    ...(a.iban ? { account_id: { iban: a.iban } } : {}),
    cash_account_type: a.type ?? "CACC",
    currency: a.currency ?? "EUR",
    ...(a.name ? { details: a.name } : {}),
    identification_hash: hash,
    identification_hashes: [hash],
  };
}

function balancesOf(a: FakeAccount): EbBalance[] {
  const currency = a.currency ?? "EUR";
  if (a.balance === null) return [{ name: "Available", balance_type: "ITAV", balance_amount: { currency, amount: "0.00" } }];
  const n = a.balance ?? 0;
  return [{ name: "Booked", balance_type: "CLBD", balance_amount: { currency, amount: `${n < 0 ? "-" : ""}${iso(n)}` } }];
}

function rowOf(r: FakeRow, a: FakeAccount): EbTransaction {
  const out = r.amount < 0;
  const party = a.thin ? undefined : r.counterparty;
  const iban = a.thin ? undefined : r.counterpartyIban;
  const currency = r.currency ?? a.currency ?? "EUR";
  return {
    ...(r.ref ? { entry_reference: r.ref } : {}),
    transaction_amount: { currency, amount: iso(r.amount) },
    credit_debit_indicator: out ? "DBIT" : "CRDT",
    status: r.status ?? "BOOK",
    transaction_date: r.date,
    booking_date: r.date,
    ...(!a.thin && r.description ? { remittance_information: [r.description] } : {}),
    ...(party ? { [out ? "creditor" : "debtor"]: { name: party } } : {}),
    ...(iban ? { [out ? "creditor_account" : "debtor_account"]: { iban } } : {}),
    ...(r.balanceAfter !== undefined
      ? { balance_after_transaction: { currency, amount: `${r.balanceAfter < 0 ? "-" : ""}${iso(r.balanceAfter)}` } }
      : {}),
  };
}

export type FakeAggregator = Aggregator & {
  readonly calls: FakeCall[];
  /** The live bank, to add accounts or rows mid-test. */
  bank(name: string, country?: string): FakeBank;
  /** The code the bank would send back for a started Consent: what the callback hands to `completeConsent`. */
  codeFor(state: string): string;
  expire(sessionId: string): void;
  revoke(sessionId: string): void;
  dropAccount(sessionId: string, key: string): void;
  failNext(op: FakeOp, kind: AggregatorErrorKind, opts?: { code?: string; ended?: ConsentEnding; times?: number }): void;
  hold(): void;
  release(): void;
};

export function fakeAggregator(opts: {
  banks?: FakeBank[];
  /** Milliseconds, like `Date.now`. */
  now?: () => number;
  application?: ApplicationCheck;
} = {}): FakeAggregator {
  const now = opts.now ?? Date.now;
  const banks = [...(opts.banks ?? [])];
  const calls: FakeCall[] = [];
  const pending = new Map<string, { bank: FakeBank; validUntil: number }>(); // state -> started consent
  const codes = new Map<string, string>(); // code -> state, kept after use so a replay can be tried
  const spent = new Set<string>();
  const sessions = new Map<string, Session>();
  const failures: Array<{ op: FakeOp; error: AggregatorError; times: number }> = [];
  let held = false;
  let seq = 0;

  const find = (name: string, c: string) => banks.find((b) => b.name === name && country(b) === c);
  const session = (id: string) => {
    const s = sessions.get(id);
    if (!s) throw new AggregatorError("request", `No such session: ${id}.`, { code: "SESSION_DOES_NOT_EXIST" });
    return s;
  };
  const failIfScripted = (op: FakeOp) => {
    const i = failures.findIndex((f) => f.op === op);
    if (i < 0) return;
    const f = failures[i];
    if (--f.times <= 0) failures.splice(i, 1);
    throw f.error;
  };

  const fake: FakeAggregator = {
    id: FAKE_ID,
    calls,

    async banks(c) {
      calls.push({ op: "banks", country: c });
      failIfScripted("banks");
      return banks.filter((b) => country(b) === c).flatMap((b) => {
        const id = bankIdentity(FAKE_ID, { name: b.name, country: country(b) });
        if (!id.offered) return [];
        return [{
          name: b.name, country: country(b), sourceId: id.sourceId, known: id.known,
          beta: b.beta ?? false, maxConsentSeconds: (b.maxConsentDays ?? 180) * 86_400,
        }];
      });
    },

    async startConsent(req) {
      calls.push({ op: "startConsent", country: req.bank.country });
      const id = bankIdentity(FAKE_ID, req.bank);
      if (!id.offered) throw new AggregatorError("request", id.reason);
      failIfScripted("startConsent");
      const b = find(req.bank.name, req.bank.country);
      if (!b) throw new AggregatorError("request", `No such bank: ${req.bank.name}.`, { code: "WRONG_ASPSP_PROVIDED" });
      pending.set(req.state, { bank: b, validUntil: req.validUntil });
      const code = `code-${++seq}`;
      codes.set(code, req.state);
      return { url: `https://bank.fake.invalid/consent?state=${encodeURIComponent(req.state)}` };
    },

    async completeConsent(code) {
      calls.push({ op: "completeConsent" });
      failIfScripted("completeConsent");
      const state = codes.get(code);
      const started = state === undefined || spent.has(code) ? undefined : pending.get(state);
      if (!state || !started) throw new AggregatorError("authorization-code", "The code is wrong or was already used.", { code: "WRONG_AUTHORIZATION_CODE" });
      spent.add(code);
      pending.delete(state);
      const accounts = [...(started.bank.accounts ?? [])];
      const sessionId = `fake-session-${++seq}`;
      sessions.set(sessionId, { bank: started.bank, accounts, dropped: new Set() });
      const bank = { name: started.bank.name, country: country(started.bank) };
      return {
        sessionId,
        validUntil: started.validUntil,
        bank,
        sourceId: bankIdentity(FAKE_ID, bank).sourceId,
        accounts: [...new Set(accounts.map((a, i) => accountKey(resourceOf(a, i)).externalId))],
      };
    },

    async fetch(consent, o = {}) {
      calls.push({ op: "fetch", sessionId: consent.sessionId, since: o.since, psu: o.psu });
      while (held) await new Promise((r) => setTimeout(r, 5));
      if (consent.validUntil <= Math.floor(now() / 1000)) {
        throw new AggregatorError("consent-ended", "The consent has passed its end date; renew it at the bank.", { ended: "expired" });
      }
      failIfScripted("fetch");
      const s = session(consent.sessionId);
      if (s.ended) {
        throw new AggregatorError("consent-ended", `The consent was ${s.ended} at the bank.`, {
          ended: s.ended, code: `${s.ended.toUpperCase()}_SESSION`,
        });
      }
      const fetched = s.accounts.flatMap((a, i) => {
        const resource = resourceOf(a, i);
        if (s.dropped.has(accountKey(resource).externalId)) return [];
        const rows = (a.rows ?? []).filter((r) => !o.since || r.date >= o.since).map((r) => rowOf(r, a));
        return [{ resource, balances: balancesOf(a), rows }];
      });
      return assembleFetch(consent.accounts, fetched, [], { name: s.bank.name, country: country(s.bank) });
    },

    async endConsent(sessionId, psu) {
      calls.push({ op: "endConsent", sessionId, psu });
      failIfScripted("endConsent");
      const s = sessions.get(sessionId);
      if (s && !s.ended) s.ended = "closed";
    },

    async checkApplication() {
      calls.push({ op: "checkApplication" });
      failIfScripted("checkApplication");
      return opts.application ?? { name: "Fake application", production: true, active: true, redirectUrls: [] };
    },

    bank(name, c = "DE") {
      const b = find(name, c);
      if (!b) throw new Error(`fake aggregator: no bank ${name} in ${c}`);
      return b;
    },
    codeFor(state) {
      // The newest code not yet spent; failing that, the spent one, so a test can replay it.
      const mine = [...codes].filter(([, s]) => s === state).map(([c]) => c);
      const code = mine.filter((c) => !spent.has(c)).at(-1) ?? mine.at(-1);
      if (!code) throw new Error(`fake aggregator: no consent was started with state ${state}`);
      return code;
    },
    expire(sessionId) { session(sessionId).ended = "expired"; },
    revoke(sessionId) { session(sessionId).ended = "revoked"; },
    dropAccount(sessionId, key) { session(sessionId).dropped.add(key); },
    failNext(op, kind, o = {}) {
      const code = o.code ?? DEFAULT_CODE[kind];
      const ended = kind === "consent-ended" ? (o.ended ?? "expired") : undefined;
      failures.push({ op, times: o.times ?? 1, error: new AggregatorError(kind, `Scripted ${kind} refusal (${code ?? "no code"}).`, { code, ended }) });
    },
    hold() { held = true; },
    release() { held = false; },
  };
  return fake;
}
