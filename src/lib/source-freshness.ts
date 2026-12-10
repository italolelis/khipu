import { daysBetween } from "@/lib/subscriptions/cadence";
import type { AccountOrigin } from "@/lib/accounts";

/* ---------------------------------------------------------------------------
   Which Sources are stale (#103, ADR-0038): "is my data current?", as a pure
   function of each account's latest day, today and a threshold.

   ONE FUNCTION, TWO READERS. The Sources hero and the rail's count both call it,
   so the count beside the word "Sources" and the figure the page opens on cannot
   disagree. It reads no clock and no database: `today` and the threshold are
   arguments, which is what lets the edges be tested (no rows, exactly at the
   threshold, all current) and what keeps a client component able to import it.

   A SOURCE IS STALE, NOT AN ACCOUNT. One Statement or one sync covers every
   account of an institution, so a Source is as current as its NEWEST account. Read
   per account, a savings pot with no movement for a year would sit in the rail for
   ever, a badge the reader cannot clear by importing anything.

   STALE MEANS OLDER THAN THE THRESHOLD: a latest day exactly `thresholdDays` ago
   is current. The threshold is a default, not a law (`preferences.sourceStaleDays`):
   fourteen days because a Source that syncs has failed well inside it, and a
   reader who imports a Statement every month will be told so for the second half
   of it, which is true. Someone who imports quarterly will want it longer.

   TWO KINDS OF ACCOUNT THAT ARE NOT STALE, and each has a reason.

     · AN ACCOUNT ADDED BY HAND has no Route that could be late. Nothing will ever
       bring it up to date, and the reader's only way to "clear" a count about it
       would be to invent a transaction, which is a count that means nothing
       (docs/concepts/design.md § Patterns to refuse). It is not a Source either:
       the glossary's Source is an institution, and "Added by hand" is not one.
     · A SOURCE THAT HAS DELIVERED NO DAY AT ALL has no age. That is a gap in the
       data rather than a late delivery, and a made-up age would be a figure nobody
       can defend. It is named in `undated` so the page can say so, and left out of
       the count.

   A DAY IN THE FUTURE IS AGE ZERO. A bank's booking date can run a day ahead of
   the reader's clock, and "-1 days old" would reach the screen.
--------------------------------------------------------------------------- */

/** Days a Source may go without a newer day before it is called stale. A default, not a law. */
export const DEFAULT_SOURCE_STALE_DAYS = 14;

/** What the function needs of an account, so it can be fed from either read of one. */
export type FreshnessAccount = {
  /** The institution's id: what makes two accounts one Source. Ignored for a by-hand account. */
  source: string;
  /** The Source as a reader would name it. */
  label: string;
  /** How the account arrives; `manual` is left out of the reckoning. */
  route: AccountOrigin;
  /** The account's newest transaction day, `YYYY-MM-DD`, or null when it has none. */
  latest: string | null;
};

export type SourceAge = {
  source: string;
  label: string;
  /** The newest day across the Source's accounts. */
  latest: string;
  /** Whole days from `latest` to today; never negative. */
  ageDays: number;
  stale: boolean;
};

/** What the Sources page leads with. */
export type FreshnessHeadline =
  | { kind: "stale"; label: string; ageDays: number; latest: string }
  | { kind: "current"; latest: string }
  /** No Source has a day to date by: nothing to lead with, and the page says why. */
  | { kind: "none" };

export type Freshness = {
  /** Every Source with a day, oldest first. */
  sources: SourceAge[];
  /** The stale ones, oldest first: its length is the rail's count. */
  stale: SourceAge[];
  /** Sources that are named but have delivered no day yet. */
  undated: string[];
  headline: FreshnessHeadline;
};

export function sourceFreshness(
  accounts: readonly FreshnessAccount[], today: string,
  thresholdDays: number = DEFAULT_SOURCE_STALE_DAYS,
): Freshness {
  const limit = Number.isFinite(thresholdDays) && thresholdDays >= 0 ? thresholdDays : DEFAULT_SOURCE_STALE_DAYS;

  const bySource = new Map<string, { label: string; latest: string | null }>();
  for (const a of accounts) {
    if (a.route === "manual") continue;
    const seen = bySource.get(a.source);
    const newest = !seen?.latest ? a.latest : !a.latest || seen.latest >= a.latest ? seen.latest : a.latest;
    bySource.set(a.source, { label: seen?.label ?? a.label, latest: newest });
  }

  const sources: SourceAge[] = [];
  const undated: string[] = [];
  for (const [source, { label, latest }] of bySource) {
    if (!latest) { undated.push(label); continue; }
    const ageDays = Math.max(0, daysBetween(latest, today));
    sources.push({ source, label, latest, ageDays, stale: ageDays > limit });
  }
  /* Oldest first, then by name so the order is the same on every render. */
  sources.sort((a, b) => a.latest.localeCompare(b.latest) || a.label.localeCompare(b.label));
  undated.sort();

  const stale = sources.filter((s) => s.stale);
  const headline: FreshnessHeadline = stale.length > 0
    ? { kind: "stale", label: stale[0]!.label, ageDays: stale[0]!.ageDays, latest: stale[0]!.latest }
    : sources.length > 0
      ? { kind: "current", latest: sources.reduce((n, s) => (s.latest > n ? s.latest : n), sources[0]!.latest) }
      : { kind: "none" };

  return { sources, stale, undated, headline };
}
