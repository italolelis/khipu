import type { RouteComparison } from "@/domain/aggregator";

/* ---------------------------------------------------------------------------
   THE ARITHMETIC OF COMPARING TWO ROUTES (#85, ADR-0016 condition 2, spec #73
   § bunq comparison and switch). PURE: no store, no network. `bank-compare.ts`
   (`lib/sources`) fetches and reads, and hands the two feeds to this.

   WHAT A COMPARISON IS. The run the reader starts by syncing bunq while it holds
   both Connections, dated by the calendar day it ran (`comparedOn`). It stores
   one line per account and per day of movements compared (`RouteComparison`):
   rows, sum and, on the day one was observed, both balances. "Ten comparisons on
   distinct days" counts runs by `comparedOn`, so pressing Sync three times in a
   day is one comparison: the same reading of the same days, not new evidence.

   WHICH DAYS A RUN COVERS: THE OVERLAP OF WHAT BOTH FEEDS CAN SPEAK FOR, whole
   days, and nothing outside it.

     · The API Route was just pulled from the sync's `since`, so it speaks for
       every day from `since` to today. The Aggregator is asked for the same.
     · BUT A BANK GUARANTEES ONLY NINETY DAYS (ADR-0016: most give more for about
       an hour after consent, and 90 days after that), so a longer window would
       blame the Aggregator for history the bank never offered, on every run, for
       ever. The window is capped at the last 90 days, today included.
     · A day another Route owns (a Statement the reader imported, ADR-0015) is not
       the API Route's: it holds no rows for it by design, so the API figure would
       be a false zero. Those days are skipped; the caller says which.
     · A WHOLE DAY IS THE UNIT, as in the spans. Today is compared too: both feeds
       were read within seconds of each other, so a row booked in between is the
       one way a run shows a difference that is nobody's fault. It is rare, it
       costs one run, and excluding today would leave no day for the balances,
       which are the bank's figure NOW.
     · A day on which neither feed has a row, and no balance was observed, says
       nothing and is not stored: a quiet day would otherwise be a "match" that no
       one checked.

   MATCHING IS STRICT, AND THE REFUSALS ARE THE DESIGN. Rows equal, sums equal to
   the cent, and where BOTH reported a balance on the day, balances equal to the
   cent. An API balance the bank connection did not give is a difference too: the
   switch would turn a reported balance into a derived or withheld one (AGENTS.md
   § A figure Khipu worked out says so). The reverse is not: more than the old
   Route gave breaks nothing. What the comparison does NOT check is any field
   beyond the amount (descriptions, ids): no row from one Route is ever compared
   with a row from another (ADR-0015), so a day's count and sum are the grain.

   THE VERDICT IS A CLEAN STREAK. ADR-0016: "ten comparisons on distinct days
   over at least fourteen, spanning a month-end, every one matching". Read
   literally, one stray difference would fail the trial for ever, including one
   caused by a bug since fixed; read loosely, a difference would not matter. So
   the comparisons that count are those since the LAST DIFFERENCE: every one of
   them matches, and a fix earns the evidence back. The difference stays on
   screen with its sentence, so it cannot be forgotten.

   Spans are counted inclusively (Dec 1 to Dec 14 is 14 days). "Spanning a
   month-end" is that the first and last counted comparison fall in different
   months: some month ended between them.
--------------------------------------------------------------------------- */

export const PASS_MIN_COMPARISONS = 10;
export const PASS_MIN_DAYS = 14;
/** What a bank guarantees after the hour in which many give more (ADR-0016). */
export const COMPARED_DAYS = 90;

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
const isoOf = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const cents = (n: number) => Math.round(n * 100) / 100;
const exact = (n: number) => Math.round(n * 100);

/** The days a run compares: `since` (when the sync named one) to today, at most the last 90. */
export function comparisonWindow(today: string, since: string | undefined): { from: string; to: string } {
  const earliest = isoOf(dayNumber(today) - (COMPARED_DAYS - 1));
  return { from: since && since > earliest ? since : earliest, to: today };
}

export type DayFigures = { rows: number; sum: number; internal?: number };

export type CompareAccountInput = {
  accountId: string;
  comparedOn: string;
  from: string;
  to: string;
  /** What the API Route stored, per day: only the rows it delivered. */
  api: Map<string, DayFigures>;
  /** What the bank connection returned for this account, mapped and unfiled. */
  aggregator: Array<{ date: string; amount: number; /** The importer would flag it internal (#86, condition 3). */ internal?: boolean }>;
  /** True for a day another Route owns. */
  ownedElsewhere: (day: string) => boolean;
  /** The balance each Route reported, and the day it was observed. */
  balance: { day: string; api: number | null; aggregator: number | null };
};

/** One account's lines for a run, ordered by day. */
export function compareAccount(i: CompareAccountInput): RouteComparison[] {
  const theirs = new Map<string, { rows: number; cents: number; internal: number }>();
  for (const t of i.aggregator) {
    const d = theirs.get(t.date) ?? { rows: 0, cents: 0, internal: 0 };
    d.rows++; d.cents += exact(t.amount);
    if (t.internal) d.internal++;
    theirs.set(t.date, d);
  }
  const days = new Set<string>([...i.api.keys(), ...theirs.keys()]);
  const hasBalance = i.balance.api !== null || i.balance.aggregator !== null;
  if (hasBalance) days.add(i.balance.day);

  const out: RouteComparison[] = [];
  for (const day of [...days].sort()) {
    if (day < i.from || day > i.to || i.ownedElsewhere(day)) continue;
    const mine = i.api.get(day);
    const agg = theirs.get(day);
    const here = hasBalance && day === i.balance.day;
    out.push({
      accountId: i.accountId, day, comparedOn: i.comparedOn,
      apiRows: mine?.rows ?? 0, apiSum: cents(mine?.sum ?? 0),
      aggregatorRows: agg?.rows ?? 0, aggregatorSum: cents((agg?.cents ?? 0) / 100),
      apiBalance: here ? i.balance.api : null, aggregatorBalance: here ? i.balance.aggregator : null,
      apiInternal: mine?.internal ?? 0, aggregatorInternal: agg?.internal ?? 0,
    });
  }
  return out;
}

export type DifferenceKind = "rows" | "sum" | "balance" | "balance-withheld";

/** What differs on a line, empty when it matches. */
export function differences(l: RouteComparison): DifferenceKind[] {
  const out: DifferenceKind[] = [];
  if (l.apiRows !== l.aggregatorRows) out.push("rows");
  if (exact(l.apiSum) !== exact(l.aggregatorSum)) out.push("sum");
  if (l.apiBalance !== null) {
    if (l.aggregatorBalance === null) out.push("balance-withheld");
    else if (exact(l.apiBalance) !== exact(l.aggregatorBalance)) out.push("balance");
  }
  return out;
}

const money = (n: number) => n.toFixed(2);

function sentence(l: RouteComparison, name: string, kinds: DifferenceKind[]): string {
  const head = `${name} on ${l.day}:`;
  const plural = (n: number) => `${n} ${n === 1 ? "row" : "rows"}`;
  if (kinds.includes("rows")) {
    return `${head} ${plural(l.apiRows)} through the API and ${l.aggregatorRows} through the bank connection.`;
  }
  if (kinds.includes("sum")) {
    return `${head} the sums are ${money(l.apiSum)} through the API and ${money(l.aggregatorSum)} through the bank connection.`;
  }
  if (kinds.includes("balance")) {
    return `${head} the balance is ${money(l.apiBalance ?? 0)} through the API and ${money(l.aggregatorBalance ?? 0)} through the bank connection.`;
  }
  return `${head} the API reported a balance of ${money(l.apiBalance ?? 0)} and the bank connection reported none.`;
}

export type VerdictNeed = {
  key: "comparisons" | "span" | "monthEnd";
  met: boolean;
  have: number;
  need: number;
  /** What it asks, in the reader's words. */
  label: string;
};

export type ComparisonDifference = { comparedOn: string; day: string; accountId: string; sentence: string };

/** Condition 2, computed from the stored lines. Shown on the bunq Connection with its counts. */
export type ComparisonVerdict = {
  passed: boolean;
  /** Comparisons on distinct days, ever. */
  comparisons: number;
  /** Comparisons in the clean streak: those since the last difference. */
  matching: number;
  /** The first and last comparison day of the streak, null when it is empty. */
  firstDay: string | null;
  lastDay: string | null;
  /** First to last, inclusive. 0 when the streak is empty. */
  spanDays: number;
  spansMonthEnd: boolean;
  /** Comparisons that did not match, ever. */
  differences: number;
  lastDifference: ComparisonDifference | null;
  needs: VerdictNeed[];
  /** One sentence with the counts. */
  summary: string;
};

/** `bankName` is the bank's own label for the sentence that asks the reader to sync it; "this bank" when a caller has none. */
export function verdict(lines: RouteComparison[], accountName: Map<string, string>, bankName = "this bank"): ComparisonVerdict {
  const byDay = new Map<string, RouteComparison[]>();
  for (const l of lines) byDay.set(l.comparedOn, [...(byDay.get(l.comparedOn) ?? []), l]);
  const days = [...byDay.keys()].sort();
  const failing = (day: string) => byDay.get(day)!.filter((l) => differences(l).length > 0);

  let streakStart = 0;
  let differing = 0;
  let last: ComparisonDifference | null = null;
  days.forEach((day, idx) => {
    const bad = failing(day);
    if (!bad.length) return;
    differing++;
    streakStart = idx + 1;
    const l = bad[0]!;
    last = {
      comparedOn: day, day: l.day, accountId: l.accountId,
      sentence: sentence(l, accountName.get(l.accountId) ?? "An account", differences(l)),
    };
  });

  const streak = days.slice(streakStart);
  const firstDay = streak[0] ?? null;
  const lastDay = streak[streak.length - 1] ?? null;
  const spanDays = firstDay && lastDay ? dayNumber(lastDay) - dayNumber(firstDay) + 1 : 0;
  const spansMonthEnd = !!firstDay && !!lastDay && firstDay.slice(0, 7) !== lastDay.slice(0, 7);

  const needs: VerdictNeed[] = [
    { key: "comparisons", met: streak.length >= PASS_MIN_COMPARISONS, have: streak.length, need: PASS_MIN_COMPARISONS,
      label: `${PASS_MIN_COMPARISONS} matching comparisons on distinct days` },
    { key: "span", met: spanDays >= PASS_MIN_DAYS, have: spanDays, need: PASS_MIN_DAYS,
      label: `over at least ${PASS_MIN_DAYS} days` },
    { key: "monthEnd", met: spansMonthEnd, have: spansMonthEnd ? 1 : 0, need: 1, label: "spanning a month-end" },
  ];
  const passed = needs.every((n) => n.met);

  const summary = days.length === 0
    ? `Not compared yet: sync ${bankName} to compare the bank connection with the API.`
    : passed
      ? `Passed: ${streak.length} matching comparisons on distinct days over ${spanDays} days, spanning a month-end.`
      : `${streak.length} of ${PASS_MIN_COMPARISONS} matching comparisons, over ${spanDays} of ${PASS_MIN_DAYS} days, `
        + (spansMonthEnd ? "spanning a month-end." : "no month-end yet.");

  return {
    passed, comparisons: days.length, matching: streak.length, firstDay, lastDay, spanDays, spansMonthEnd,
    differences: differing, lastDifference: last, needs, summary,
  };
}
