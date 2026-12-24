import { BunqClient } from "@/lib/bunq/client";
import { SESSION_KEY, type Credentials, type FetchResult, type SessionSink, type SourceAdapter, type TestResult } from "../types";

/**
 * bunq — first-party API. The only source here that can run unattended.
 *
 * Transfers between the user's own bunq accounts are detected structurally
 * (counterparty IBAN is one of their own) rather than by pattern matching, so
 * the netting is exact rather than heuristic.
 */
export const bunqAdapter: SourceAdapter = {
  id: "bunq",
  name: "bunq",
  kind: "api",
  category: "bank",
  /* A conversion is bunq moving the reader's money between their own EUR and foreign
     currency accounts; at import its counterparty IBAN is one of theirs, so it is
     flagged. The IBAN is not stored, so the wording is how the stored row is known
     again (ADR-0026's upgrade). The two legs differ in amount, so pairing never
     finds them; without this the upgrade cleared both, and each conversion counted
     as income on one side and spending on the other. */
  flagsInternal: (row) => /^Currency Conversion [A-Z]{3}-[A-Z]{3}\b/.test(row.description),
  // See the note on `trading212Adapter.description`: the badges beside this card
  // already say "accounts", "transactions" and "incremental".
  description:
    "Every account and sub-account. Transfers between your own are flagged for you.",
  setupHint:
    /* THE ENCRYPTION PROMISE IS NOT REPEATED HERE. It is stated once for the
       whole Connections reading; saying it again per card is how a guarantee
       starts reading as marketing. */
    "bunq app → Profile → Security & Settings → Developers → API keys → Add → " +
    "'API key for the bunq API', and turn on 'Allow All IP Addresses'. Paste it below. " +
    /* THE IP SETTING IS THE ONE THAT BREAKS A SELF-HOSTED SETUP, and bunq's own forum says
       an existing key cannot be switched to it afterwards. Without it, a key
       works only from the address it was first used from, so a home connection
       whose IP changes fails every sync with "Incorrect API key or IP address" —
       which is what happened, silently, for two weeks. */
    "Without it the key stops working whenever your home IP changes, and an existing " +
    "key cannot be switched afterwards — create a new one.",
  capabilities: {
    accounts: true, transactions: true, balances: "reports", holdings: false, incremental: true,
    /* --- #157 --- */
    /* #150: the counterparty's country, for a payment bunq geolocated (made at a
       place). A transfer has none because it was made nowhere, not because bunq
       could not say. bunq states no original amount, so `originalAmounts` is absent. */
    countries: "records",
    /* --- end #157 --- */
  },
  backfill: { speed: "quick" },
  credentialFields: [
    {
      key: "apiKey", label: "API key", type: "secret", required: true,
      placeholder: "sandbox_… or a production key",
      help: "Read-only usage — this app never creates payments.",
    },
    {
      key: "ownIbans", label: "Other IBANs you own", type: "text", required: false,
      placeholder: "DE98…, DE29…",
      help: "Comma-separated. Payments to these count as internal transfers, not spending.",
    },
  ],

  async test(creds: Credentials, session?: SessionSink): Promise<TestResult> {
    try {
      const c = clientFor(creds, session);
      const { userId } = await c.connect();
      const accounts = await c.accounts();
      return {
        ok: true,
        detail: `Connected as user ${userId} · ${accounts.length} active account${accounts.length === 1 ? "" : "s"}`,
      };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },

  async fetch(creds: Credentials, opts: { since?: string }, session?: SessionSink): Promise<FetchResult> {
    const c = clientFor(creds, session);
    const remote = await c.accounts();
    const warnings: string[] = [];

    const own = new Set(remote.map((a) => a.iban).filter(Boolean) as string[]);
    for (const i of (creds.ownIbans ?? "").split(",").map((x) => x.trim().replace(/\s+/g, ""))) {
      if (i) own.add(i);
    }

    const transactions: FetchResult["transactions"] = [];
    for (const a of remote) {
      const payments = await c.payments(a.id, opts.since);
      for (const p of payments) {
        transactions.push({
          externalId: String(p.id),
          accountExternalId: String(a.id),
          date: p.created,
          amount: p.amount,
          currency: p.currency,
          description: p.description,
          counterparty: p.counterpartyName,
          counterpartyIban: p.counterpartyIban,
          // #150: only where bunq states it; `BunqClient.payments` argues which payments do.
          country: p.country ?? undefined,
        });
      }
      if (!a.iban) warnings.push(`Account "${a.description}" has no IBAN — transfers to it cannot be auto-detected as internal.`);
    }

    return {
      accounts: remote.map((a) => ({
        externalId: String(a.id),
        name: a.description,
        kind: bunqKind(a.type, a.description),
        currency: a.currency,
        balance: a.balance,
        iban: a.iban,
        /* #47: bunq states a joint account by its type, which is the Source's own
           word; the Tax pack then applies its joint-account default share. */
        joint: a.type === "MonetaryAccountJoint",
      })),
      transactions,
      holdings: [],
      warnings,
    };
  },
};

/**
 * THE CLIENT FOR ONE CONNECTION: its stored installation and session, and the way to put them back sealed.
 * The state is read from the credentials this call was handed, which are this connection's and nobody's
 * else, so there is no global slot for another reader to overwrite or collide with.
 */
function clientFor(creds: Credentials, session?: SessionSink): BunqClient {
  return new BunqClient(creds.apiKey!, { state: creds[SESSION_KEY], save: session?.save.bind(session) });
}

/** IBANs treated as the user's own, for internal-transfer detection. */
/**
 * What kind of account a bunq monetary account is.
 *
 * THE TYPE BUNQ STATES, FIRST. Every account arrives wrapped in its type, and
 * this used to be a guess from the NAME alone — so a savings account called
 * "Emergency Funds" arrived as a current account and the health score's
 * emergency-fund check, which counts savings accounts only, read it as
 * nothing. The name stays as the fallback, for a `MonetaryAccountBank` the
 * reader uses as a pot ("Travel Savings", round-ups). Either way it is only a
 * first guess: once an account exists its kind is the reader's (`importer.ts`).
 */
export function bunqKind(type: string | undefined, description: string): "savings" | "checking" {
  if (type && /Savings/.test(type)) return "savings";
  return /savings|round|spaar/i.test(description) ? "savings" : "checking";
}

export function ownIbansFor(creds: Credentials, accounts: FetchResult["accounts"]): Set<string> {
  const s = new Set(accounts.map((a) => a.iban).filter(Boolean) as string[]);
  for (const i of (creds.ownIbans ?? "").split(",").map((x) => x.trim().replace(/\s+/g, ""))) {
    if (i) s.add(i);
  }
  return s;
}
