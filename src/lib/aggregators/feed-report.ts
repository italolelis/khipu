import type { AccountFeed, AggregatorFetch, OptionalField, RefusalReason } from "./types";

/* ---------------------------------------------------------------------------
   WHAT A BANK SENDS, KEPT AND SAID (spec #73 stories 22, 23, 31, 33, 44; #82).

   Every fetch through an Aggregator comes with a report of what the feed carried
   (`AccountFeed`: counts, never values). The pull stores it on the bank's
   Connection as JSON (`connections.feed`), rewritten by every fetch, and the
   readers here turn it into sentences: which optional fields the bank leaves
   out, which booked rows it refused, which balances it withheld and why, and
   which accounts the last fetch did not return.

   A GAP IN THE DATA, SAID IN THOSE WORDS (AGENTS.md § The discipline that matters
   most). A bank that sends no descriptions is weaker for Rules, and a bank that
   sends no counterparty IBANs cannot have its transfers between the reader's own
   accounts recognised from them; both are facts about the feed, not about the
   money, and each sentence says what it costs.

   Pure: no store, no network. `lib/sources/bank-run.ts` writes the JSON, and the
   Service and `lib/accounts.ts` read it.
--------------------------------------------------------------------------- */

export type FeedAccount = Omit<AccountFeed, "accountExternalId" | "notBooked"> & {
  /** The account key: IBAN, else the vendor's identification hash. Matches the stored account's external id. */
  key: string;
  /** The account's label from the bank (`details`/`product`), never the holder's name. */
  name: string;
};

export type FeedReport = {
  /** When the fetch ran, epoch seconds. */
  at: number;
  accounts: FeedAccount[];
  /** Accounts the Consent covers that this fetch did not return, by the name Khipu already had for them. */
  missingAccounts: string[];
};

export function feedReport(fetch: AggregatorFetch, at: number, missingNames: string[]): FeedReport {
  const names = new Map(fetch.accounts.map((a) => [a.externalId, a.name]));
  return {
    at,
    accounts: fetch.feed.map(({ accountExternalId, notBooked: _notBooked, ...f }) => ({
      ...f, key: accountExternalId, name: names.get(accountExternalId) ?? "Account",
    })),
    missingAccounts: missingNames,
  };
}

/** The stored JSON, or null when absent or unreadable. A report that will not parse is no report, never a guess. */
export function parseFeed(json: string | null | undefined): FeedReport | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as FeedReport;
    return v && Array.isArray(v.accounts) && Array.isArray(v.missingAccounts) ? v : null;
  } catch { return null; }
}

/** The optional fields stated as gaps, and what each absence costs the reader. Order is the order shown. */
const GAP_FIELDS: ReadonlyArray<{ field: OptionalField; what: string; cost: string }> = [
  { field: "description", what: "a description", cost: "Rules have less to match on." },
  { field: "counterpartyName", what: "a counterparty name", cost: "Rules have less to match on." },
  {
    field: "counterpartyIban", what: "a counterparty IBAN",
    cost: "Transfers between your own accounts cannot be recognised from it; file them with Rules.",
  },
];

const REFUSED_WORDS: Record<RefusalReason, string> = {
  "sign-conflict": "a sign that contradicts the credit/debit marker",
  "no-direction": "no credit/debit marker",
  "unreadable-amount": "an unreadable amount",
  "unknown-currency": "no usable currency",
  "no-date": "no transaction or booking date",
  "duplicate-reference": "a bank reference that two different payments share",
};

export type FeedGap = { field: OptionalField; missing: number; of: number; sentence: string };

export type FeedSummary = {
  /** When the report was made, epoch seconds. */
  at: number;
  /** Booked rows the last fetch carried, across accounts. */
  booked: number;
  /** One per optional field the bank left out of at least one booked row. Empty: the bank sends them all. */
  gaps: FeedGap[];
  /** Booked rows refused rather than guessed, with why. */
  refused: Array<{ reason: RefusalReason; count: number; sentence: string }>;
  /** Accounts whose balance was withheld, and what the bank sent instead. */
  withheld: Array<{ account: string; reason: string }>;
  /** Accounts the last fetch did not return. Their rows are kept. */
  missingAccounts: string[];
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The report as the sentences a Connections row shows. */
export function describeFeed(report: FeedReport): FeedSummary {
  const booked = report.accounts.reduce((n, a) => n + a.booked, 0);
  const gaps: FeedGap[] = [];
  for (const g of GAP_FIELDS) {
    const missing = report.accounts.reduce((n, a) => n + (a.missing[g.field] ?? 0), 0);
    if (!missing) continue;
    const share = missing === booked ? `any of the ${plural(booked, "booked row")}` : `${missing} of ${plural(booked, "booked row")}`;
    gaps.push({
      field: g.field, missing, of: booked,
      sentence: `Your bank sends no ${g.what.replace(/^an? /, "")} on ${share}: a gap in the data, not in your finances. ${g.cost}`,
    });
  }

  const refusedBy = new Map<RefusalReason, number>();
  for (const a of report.accounts) {
    for (const [r, n] of Object.entries(a.refused) as Array<[RefusalReason, number]>) refusedBy.set(r, (refusedBy.get(r) ?? 0) + n);
  }
  const refused = [...refusedBy].map(([reason, count]) => ({
    reason, count, sentence: `${plural(count, "booked row")} refused for ${REFUSED_WORDS[reason]}, and counted here rather than guessed.`,
  }));

  const withheld = report.accounts.flatMap((a) =>
    a.balance.reported ? [] : [{ account: a.name, reason: a.balance.reason }]);

  return { at: report.at, booked, gaps, refused, withheld, missingAccounts: report.missingAccounts };
}

/**
 * The withheld-balance reason for a stored account, from its bank's report.
 *
 * An account's `sourceKey` is `${sourceId}-${key}`; one that does not start with
 * its own institution was not made by that bank's pull and has no feed to read.
 * Shared by the Accounts read and the net-worth read model, so the two cannot
 * come to say different things about one account.
 */
export function withheldReasonFor(
  report: FeedReport | null, institution: string | null, sourceKey: string | null,
): string | null {
  if (!institution || !sourceKey?.startsWith(`${institution}-`)) return null;
  return withheldBalance(report, sourceKey.slice(institution.length + 1));
}

/** What a figure with no reason from any bank says: the account simply has no balance recorded. */
export const NO_BALANCE_RECORDED = "No balance is recorded for it.";

/**
 * WHY AN ACCOUNT HAS NO BALANCE, always a sentence: the bank's own reason when its report gave one, else the plain
 * fact. ONE REPRESENTATION for the Accounts read and the net-worth read model, which had two (a `null` and an
 * `undefined`, one with a fallback and one without), so the same account could be explained in one place and a bare
 * dash in the other. Call it only for an account that has no balance.
 */
export function noBalanceReason(
  report: FeedReport | null, institution: string | null, sourceKey: string | null,
): string {
  return withheldReasonFor(report, institution, sourceKey) ?? NO_BALANCE_RECORDED;
}

/** The withheld-balance reason for one account key, from a stored report. */
export function withheldBalance(report: FeedReport | null, key: string): string | null {
  const a = report?.accounts.find((x) => x.key === key);
  return a && !a.balance.reported ? a.balance.reason : null;
}
