import type { Bank } from "@/lib/aggregators/types";
import type { FeedSummary } from "@/lib/aggregators/feed-report";
import type { ComparisonVerdict } from "@/lib/aggregators/comparison";

/* ---------------------------------------------------------------------------
   THE SMALL DECISIONS THE BANK SCREENS MAKE, as plain functions (#83).

   OUT OF THE COMPONENTS BECAUSE A SERVER RENDER ONLY EVER SEES A COMPONENT'S
   INITIAL STATE. The search box, the default validity and the lines under "what
   your bank sends" are each a decision the reader acts on, and a test reaches a
   function that takes them as arguments where it cannot reach a `useState`.
--------------------------------------------------------------------------- */

const DAY = 86_400;

/** Banks whose name contains the query, any case, ignoring surrounding space. An empty query is every bank. */
export function filterBanks(banks: readonly Bank[], query: string): Bank[] {
  const q = query.trim().toLowerCase();
  return q ? banks.filter((b) => b.name.toLowerCase().includes(q)) : [...banks];
}

/** The longest permission this bank grants, in whole days. The form's default: story 15 asks for the maximum. */
export function maxValidityDays(bank: Pick<Bank, "maxConsentSeconds">): number {
  return Math.max(1, Math.floor(bank.maxConsentSeconds / DAY));
}

/**
 * What the reader typed, made into days the bank will grant. Empty, zero, negative or not a number is the
 * maximum (never a guess at a shorter one); longer than the maximum is the maximum, because the Operation
 * clamps the same way and the screen should not promise a date it will not get.
 */
export function clampValidityDays(typed: string, bank: Pick<Bank, "maxConsentSeconds">): number {
  const max = maxValidityDays(bank);
  const n = Math.floor(Number(typed));
  if (!typed.trim() || !Number.isFinite(n) || n < 1) return max;
  return Math.min(n, max);
}

/** The state a row names. `expired` is muted, never red: a permission that ended is not a fault. */
export const BANK_STATE_LABEL = {
  connected: "connected", configured: "waiting for accounts", error: "error", expired: "expired",
} as const;

/** One line under "what your bank sends", and whether it is a gap worth the reader's eye. */
export type SendsLine = { key: string; text: string; tone: "plain" | "gap" };

/**
 * What the bank sends, as sentences. A bank that left nothing out says so, because an empty list would read
 * as "not looked at"; a bank not yet fetched says that instead, naming the condition and not the absence.
 * The sentences themselves are written in `feed-report.ts`, so the words are the Service's and not the
 * screen's.
 */
export function sendsLines(sends: FeedSummary | null): SendsLine[] {
  if (!sends) return [{ key: "none", text: "Nothing fetched yet, so what this bank sends is not known.", tone: "plain" }];
  const lines: SendsLine[] = [];
  if (sends.gaps.length === 0 && sends.refused.length === 0) {
    lines.push({ key: "all", text: `Your bank sent every field on the ${sends.booked} booked row${sends.booked === 1 ? "" : "s"} it returned.`, tone: "plain" });
  }
  for (const g of sends.gaps) lines.push({ key: `gap:${g.field}`, text: g.sentence, tone: "gap" });
  for (const r of sends.refused) lines.push({ key: `refused:${r.reason}`, text: r.sentence, tone: "gap" });
  for (const w of sends.withheld) {
    lines.push({ key: `withheld:${w.account}`, text: `No balance shown for ${w.account}: ${w.reason}`, tone: "gap" });
  }
  if (sends.missingAccounts.length > 0) {
    lines.push({ key: "missing", text: `Not in the last fetch: ${sends.missingAccounts.join(", ")}. Kept with all their rows.`, tone: "gap" });
  }
  return lines;
}

/**
 * The lines under a bank's comparison with the API: what each of condition 2's three asks and where it stands,
 * then the last difference if there has been one. The numbers come from the verdict, computed in the Service;
 * this only words them, so the screen cannot disagree with the Operation about whether it passed.
 */
export function comparisonLines(v: ComparisonVerdict): SendsLine[] {
  const lines: SendsLine[] = v.needs.map((n) => ({
    key: `need:${n.key}`,
    text: `${n.met ? "Met" : "Not yet"}: ${n.label}${n.key === "monthEnd" ? "" : ` (${n.have} of ${n.need})`}.`,
    tone: "plain",
  }));
  if (v.lastDifference) {
    lines.push({
      key: "difference",
      text: `${v.differences} ${v.differences === 1 ? "comparison" : "comparisons"} differed. The last, synced on ${v.lastDifference.comparedOn}: ${v.lastDifference.sentence}`,
      tone: "gap",
    });
  }
  return lines;
}

/** A country code as its name, falling back to the code itself for one the runtime does not know. */
const REGIONS = new Intl.DisplayNames(["en"], { type: "region" });
export function countryName(code: string): string {
  try { return REGIONS.of(code.toUpperCase()) ?? code; } catch { return code; }
}

/**
 * The countries the picker offers. Europe's open-banking area, because that is where a bank answers to PSD2;
 * the list is the screen's, not the vendor's, so a country the vendor adds appears here by editing one line.
 */
export const BANK_COUNTRIES = [
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IS", "IE", "IT", "LV", "LI", "LT",
  "LU", "MT", "NL", "NO", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "CH", "GB",
] as const;

/** The picker's default: the residence when it is one the list offers, else nothing, so the picker asks. */
export function defaultCountry(residence: string | null): string {
  const code = residence?.toUpperCase() ?? "";
  return (BANK_COUNTRIES as readonly string[]).includes(code) ? code : "";
}

/** A callback message is text from a URL: capped, and never read as markup (React escapes it; this bounds it). */
export const RESULT_MESSAGE_MAX = 300;
export function resultMessage(raw: string | undefined): string | null {
  const m = raw?.trim();
  return m ? m.slice(0, RESULT_MESSAGE_MAX) : null;
}
