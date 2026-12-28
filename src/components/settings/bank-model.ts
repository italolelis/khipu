import type { Bank } from "@/lib/aggregators/types";
import { CONNECTED_REASONS, isBankConsentReason, type BankConsentReason } from "@/lib/aggregators/consent-reason";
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

/**
 * THE SENTENCES FOR THE CALLBACK'S CODES (`lib/aggregators/consent-reason.ts`). They live here and not in the URL:
 * the redirect carries a code, so a crafted link can only pick among these, and an unknown code (or none) gets the
 * generic sentence for its outcome. Nothing a URL carries is ever drawn.
 */
const RESULT_SENTENCES: Record<BankConsentReason, (bank: string) => string> = {
  "connected": (b) => `${b} is connected. Pulling its full history now.`,
  "no-accounts": () => "Your bank gave permission but shared no accounts. Link them in your bank application's console, then connect this bank again.",
  "sync-not-started": (b) => `${b} is connected, but its first sync could not start. Sync it from here when you are ready.`,
  "state-invalid": () => "This bank link is not valid: it was already used, it is more than thirty minutes old, or it was not started here. Start again from Connections.",
  "consent-refused": () => "Your bank did not give permission. Nothing was changed.",
  "no-code": () => "Your bank sent no authorisation code back. Start again from Connections.",
  "wrong-bank": () => "Your bank answered for a different bank than this link was started for. Nothing was stored.",
  "redirect": () => "Your bank application does not list this address as a redirect URL. Add it in the application's console, then try again.",
  "authorization-code": () => "Your bank's authorisation code was not accepted: it may have expired or been used. Start again from Connections.",
  "application": () => "Your bank application was refused. Check its key and id under Bank connections, then try again.",
  "vendor-error": () => "Connecting your bank did not work. Nothing was changed. Try again in a moment.",
};

/** What the callback's `bank` and `reason` parameters say, as one fixed sentence; an unknown reason is the generic one. `bank` is the bank's own name when the row is known. */
export function resultNotice(outcome: "connected" | "refused", reason: string | undefined, bankName: string | null): string {
  const name = bankName?.trim() || "Your bank";
  if (isBankConsentReason(reason) && CONNECTED_REASONS.includes(reason) === (outcome === "connected")) return RESULT_SENTENCES[reason](name);
  return outcome === "connected" ? `${name} is connected.` : RESULT_SENTENCES["vendor-error"](name);
}
