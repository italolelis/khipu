import { MAX_NOTICE_DAYS, MAX_TERM_MONTHS } from "./deadlines";

/* ---------------------------------------------------------------------------
   Cancellation terms someone researched, checked before they are stored.

   MOVED OUT OF `lib/ai/validate.ts` IN #179, when Khipu stopped asking a model
   for terms (#170). The checks never depended on who did the research: terms an
   agent sends to `applyTerms` over the API are exactly as untrusted as a model's
   reply was, and the link check also guards a link the reader types by hand
   (`createSubscription`, `updateSubscription`). So the checks stay, and live
   beside the deadlines they protect.
--------------------------------------------------------------------------- */


export type CheckedTerms = {
  provider: string;
  noticeDays: number | null;
  minTermMonths: number | null;
  cancelAtTermOnly: boolean | null;
  cancelUrl: string | null;
  confidence: "high" | "medium" | "low";
  basis: string;
  /** Fields dropped by a check, so the UI can say what was discarded and why. */
  dropped: string[];
};

/**
 * A URL is only offered when it is on the provider's OWN domain.
 *
 * THIS IS THE CHECK THAT MATTERS MOST HERE, and it is a security check rather
 * than a quality one. A model asked for "the page where you cancel" can return a
 * plausible URL on a domain it chose, and the app would render it as a link
 * labelled "Open their cancellation page" — next to the provider's real logo, on
 * a finance dashboard, inviting the reader to go and enter their account
 * credentials. That is a phishing page the app built for free.
 *
 * So a link survives only if its host is the domain the reader recorded, or a
 * subdomain of it. Without a recorded domain there is nothing to check against
 * and the link is dropped — the search result is still described in `basis`,
 * which the reader can read and act on themselves.
 */
export function urlOnProviderDomain(url: string, domain: string | null): boolean {
  if (!domain) return false;
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    host = parsed.hostname.toLowerCase();
  } catch { return false; }
  const base = domain.trim().toLowerCase();
  return host === base || host.endsWith(`.${base}`);
}

export function validateTerms(
  t: CheckedTerms,
  domain: string | null,
): CheckedTerms {
  const dropped: string[] = [];
  const out = { ...t, dropped };

  if (out.noticeDays !== null) {
    if (!Number.isInteger(out.noticeDays) || out.noticeDays < 0 || out.noticeDays > MAX_NOTICE_DAYS) {
      dropped.push(`notice period of ${out.noticeDays} days is not plausible`);
      out.noticeDays = null;
    }
  }
  if (out.minTermMonths !== null) {
    if (!Number.isInteger(out.minTermMonths) || out.minTermMonths < 0 || out.minTermMonths > MAX_TERM_MONTHS) {
      dropped.push(`minimum term of ${out.minTermMonths} months is not plausible`);
      out.minTermMonths = null;
    }
  }
  /* A term-only flag with no term is meaningless, and it is the flag that moves
     the deadline — so it goes rather than being applied against nothing. */
  if (out.cancelAtTermOnly && out.minTermMonths === null) {
    dropped.push("cancel-at-term-only needs a minimum term to mean anything");
    out.cancelAtTermOnly = null;
  }
  if (out.cancelUrl && !urlOnProviderDomain(out.cancelUrl, domain)) {
    dropped.push(
      domain
        ? `the link was not on ${domain}`
        : "no website is recorded for this, so the link could not be checked",
    );
    out.cancelUrl = null;
  }
  if (!out.basis || out.basis.trim().length < 8) {
    dropped.push("no basis was given for it");
  }
  return out;
}

/** Did anything survive worth offering? */
export const termsWorthOffering = (t: CheckedTerms) =>
  t.noticeDays !== null || t.minTermMonths !== null || t.cancelUrl !== null;
