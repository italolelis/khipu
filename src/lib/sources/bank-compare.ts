import type { Scope } from "@/lib/scope";
import type { JobBeat } from "@/lib/jobs";
import { consentInForce, type RouteComparison } from "@/domain/aggregator";
import { isRetired } from "@/domain/connections";
import { aggregatorFor } from "@/lib/aggregators/registry";
import type { PsuHeaders } from "@/lib/aggregators/types";
import { feedReport } from "@/lib/aggregators/feed-report";
import {
  compareAccount, comparisonWindow, differences, verdict, type DayFigures,
} from "@/lib/aggregators/comparison";
import { namesOfMissing, recordFailure } from "@/lib/sources/bank-run";
import { classifyRow, normaliseIban, storedAccountFor } from "@/lib/sources/importer";
import { readerOwnIbans } from "@/lib/sources/own-ibans";
import { ruleGuard } from "@/lib/rules";
import { legacyRoute, mayDeliver, routeSpans } from "@/lib/sources/spans";

/* ---------------------------------------------------------------------------
   COMPARING THE BANK CONNECTION WITH THE API ROUTE (#85, spec #73 § bunq
   comparison and switch, ADR-0016 condition 2). The work a sync does AFTER the
   API Route has imported, when the Source holds both Connections.

   IT NEVER GOES THROUGH THE IMPORTER. `ingest` is the one place that writes
   rows, and the whole point is that two Routes must not both write them
   (ADR-0015): the same bank arriving twice is the double count. So this fetches
   and maps through the port, reads what the API Route already stored, sets the
   two side by side per account and per day, and writes ONE thing: the comparison
   lines (`recordComparisons`). No transaction, no balance, no account. The test
   that proves it counts the rows before and after.

   WHICH ACCOUNT IS WHICH: by IBAN, the rule the importer files under
   (`storedAccountFor`), so the account the API Route stored and the one the
   Aggregator returns are the same row (ADR-0015). Two kinds of account have no
   counterpart and are said, not hidden:

     · stored, with an IBAN, but not returned by the bank connection: compared
       against nothing, so every day it has rows on shows as a difference. That is
       the right answer: a switch would lose the account's new rows.
     · returned, but not stored: nothing to compare it with (the API Route never
       had it). Named in the outcome and not scored; it is more than the old Route
       gave, which breaks nothing.

   A stored account WITHOUT an IBAN (bunq's crypto custody account, which a bank's
   payment interface never serves) is not a candidate: it is a different thing from
   a payment account, and counting it would make every run a difference for ever.

   A COMPARING SOURCE is one that holds both an `api` and an `aggregator`
   Connection (`isComparing`). #86's switch retires the API Route; this is the one
   place that must then answer "no".

   A FAILED COMPARISON DOES NOT FAIL THE SYNC. The API Route has already imported
   by the time this runs, and a job reading "failed" over rows that landed would be
   a lie. The failure is recorded on the Aggregator's Connection exactly as a pull
   would (`recordFailure`: an ended Consent expires it, a rate-limit refusal is
   reported and never retried) and returned as a sentence for the job's outcome.
   Nothing is compared and nothing is stored on that run.
--------------------------------------------------------------------------- */

const ROUTE = "aggregator" as const;
/** An IBAN as `normaliseIban` leaves it: two letters, two digits, then the bank's own part. */
const IBAN_SHAPE = /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/;

/**
 * A Source that holds both an API and an Aggregator Connection is being compared, UNTIL THE SWITCH (#86):
 * a retired API Route keeps its row, so "both rows exist" no longer means "both are reading". This is
 * the one place that answers, and `retired` is why it answers no after the switch.
 */
export async function isComparing(scope: Scope, sourceId: string): Promise<boolean> {
  const api = await scope.store.connections.find(sourceId, "api");
  return !!api && !isRetired(api) && !!(await scope.store.connections.find(sourceId, ROUTE));
}

export type ComparisonOutcome = {
  compared: boolean;
  /** One sentence for the sync's outcome and the Connection's detail. */
  sentence: string;
  /** Lines stored, and how many of them differ. */
  lines: number;
  differing: number;
};

const notCompared = (sentence: string): ComparisonOutcome => ({ compared: false, sentence, lines: 0, differing: 0 });
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function compareBank(
  scope: Scope, sourceId: string, since: string | undefined, beat: JobBeat, psu?: PsuHeaders,
): Promise<ComparisonOutcome> {
  const consent = await scope.store.aggregator.consent(sourceId);
  const now = Date.now();
  if (!consent) return notCompared("Not compared: the bank connection has no permission to read this bank yet.");
  if (!consentInForce(consent, Math.floor(now / 1000))) {
    return notCompared("Not compared: your permission at the bank has ended. Renew it to compare again.");
  }
  try {
    const aggregator = aggregatorFor(await scope.store.aggregator.application());
    const today = isoDay(now);
    const window = comparisonWindow(today, since);

    await beat({ phase: "Comparing with the bank connection…" });
    const result = await aggregator.fetch(consent, { since: window.from, psu });

    /* STORED ACCOUNTS OF THIS SOURCE, and which feed account each one is. */
    const owned = await scope.store.accounts.list();
    const mine = owned.filter((a) => a.institution === sourceId && a.active);
    const feedFor = new Map<string, (typeof result.accounts)[number]>();
    const unmatched: string[] = [];
    for (const a of result.accounts) {
      const stored = storedAccountFor(owned, sourceId, a);
      if (stored && stored.institution === sourceId) feedFor.set(stored.id, a);
      else unmatched.push(a.name);
    }
    const candidates = mine.filter((a) => feedFor.has(a.id) || IBAN_SHAPE.test(normaliseIban(a.externalId) ?? ""));
    const ids = candidates.map((a) => a.id);

    const spans = ids.length ? await routeSpans(scope, ids) : new Map();
    const apiDays = new Map<string, Map<string, DayFigures>>();
    if (ids.length) {
      for (const r of await scope.store.reports.routeDays(ids, window.from, window.to)) {
        /* ONLY WHAT THE API ROUTE DELIVERED: a row from before the column reads as the Source adapter's own. */
        if ((r.route ?? legacyRoute(r.institution)) !== "api") continue;
        const days = apiDays.get(r.accountId) ?? new Map<string, DayFigures>();
        days.set(r.date, { rows: r.rows, sum: r.total, internal: r.internal });
        apiDays.set(r.accountId, days);
      }
    }

    /* THE API ROUTE'S BALANCE on each day a feed account dated one, usually only today. */
    const balanceDayOf = (a: (typeof result.accounts)[number] | undefined) => a?.balanceAsOf ?? today;
    const apiBalance = new Map<string, number>();
    for (const day of new Set(candidates.map((c) => balanceDayOf(feedFor.get(c.id))))) {
      for (const b of await scope.store.reports.balancesOn(ids, day)) apiBalance.set(`${b.accountId}\n${day}`, b.balance);
    }

    /* CONDITION 3 (#86): THE BANK CONNECTION'S ROWS ARE CLASSIFIED BY THE IMPORTER'S OWN RULE, unfiled.
       `own` is built as the pull builds it (`readerOwnIbans`, plus the IBANs the fetch returned), and the Rules are the
       reader's current ones, so "flagged internal" means what it will mean once these rows are filed. */
    const own = await readerOwnIbans(scope, sourceId);
    for (const a of result.accounts) if (a.iban) own.add(a.iban);
    const rules = await scope.store.rules.list();
    const guard = ruleGuard(await scope.store.reports.categoryRows());

    const lines: RouteComparison[] = [];
    for (const account of candidates) {
      const feed = feedFor.get(account.id);
      const balanceDay = balanceDayOf(feed);
      const accountSpans = spans.get(account.id) ?? [];
      lines.push(...compareAccount({
        accountId: account.id, comparedOn: today, from: window.from, to: window.to,
        api: apiDays.get(account.id) ?? new Map(),
        aggregator: feed
          ? result.transactions.filter((t) => t.accountExternalId === feed.externalId)
              .map((t) => ({ date: t.date, amount: t.amount, internal: classifyRow(t, { accountId: account.id, own, rules, guard }).isInternal }))
          : [],
        ownedElsewhere: (day) => !mayDeliver(accountSpans, "api", day),
        balance: {
          day: balanceDay, api: apiBalance.get(`${account.id}\n${balanceDay}`) ?? null,
          aggregator: feed?.balance ?? null,
        },
      }));
    }

    const at = Math.floor(now / 1000);
    await scope.store.aggregator.recordComparisons(sourceId, lines, at);

    const bad = lines.filter((l) => differences(l).length > 0);
    const names = new Map(owned.map((a) => [a.id, a.name]));
    const sentence = outcomeSentence(lines, bad, names, unmatched);
    const missingNames = await namesOfMissing(scope, sourceId, result.missingAccounts);
    await scope.store.connections.patch(sourceId, {
      status: "connected", statusDetail: sentence, lastSyncedAt: at,
      feed: JSON.stringify(feedReport(result, at, missingNames)),
    }, ROUTE);
    return { compared: true, sentence, lines: lines.length, differing: bad.length };
  } catch (e) {
    await recordFailure(scope, sourceId, e, consent.validUntil);
    const why = e instanceof Error ? e.message : "it failed";
    return notCompared(`Not compared: ${why}`);
  }
}

function outcomeSentence(
  lines: RouteComparison[], bad: RouteComparison[], names: Map<string, string>, unmatched: string[],
): string {
  const extra = unmatched.length
    ? ` ${unmatched.length === 1 ? "One account" : `${unmatched.length} accounts`} the bank connection returned ${unmatched.length === 1 ? "is" : "are"} not in Khipu and ${unmatched.length === 1 ? "was" : "were"} not compared.`
    : "";
  if (!lines.length) return `Compared with the bank connection: nothing to compare in these days.${extra}`;
  const accounts = new Set(lines.map((l) => l.accountId)).size;
  if (!bad.length) {
    return `Compared with the bank connection: ${lines.length} ${lines.length === 1 ? "day" : "days"} across ${accounts} ${accounts === 1 ? "account" : "accounts"} match.${extra}`;
  }
  /* The one-line reason is the verdict's own sentence for the first difference, so the screen and the record agree. */
  const first = verdict(bad.slice(0, 1).map((l) => ({ ...l, comparedOn: "-" })), names).lastDifference?.sentence ?? "";
  return `Compared with the bank connection: ${bad.length} of ${lines.length} ${lines.length === 1 ? "day differs" : "days differ"}. ${first}${extra}`;
}
