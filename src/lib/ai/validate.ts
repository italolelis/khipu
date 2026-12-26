import { MAX_NOTICE_DAYS, MAX_TERM_MONTHS } from "@/lib/subscriptions/deadlines";
import type { Finding } from "./advice";

/* ---------------------------------------------------------------------------
   Deterministic validators — used INSTEAD of an LLM judge.

   The obvious design here is a second model that reviews the first model's
   output. I think that is the wrong call, because almost everything a judge
   would check is decidable in code:

     "does this regex over-match?"      → run it and count. Exact.
     "does this advice cite real data?" → string-match against the snapshot. Exact.
     "is the bucket valid?"             → the JSON schema already guarantees it.

   A code validator is free, instant, and cannot itself hallucinate. An LLM
   judge adds latency, cost, and a second thing that can be confidently wrong
   about a question with a provable answer.

   Reserve model-on-model review for genuinely subjective questions — "is this
   advice actually useful?" — which is what the multi-lens synthesis does.
--------------------------------------------------------------------------- */

export type Verdict = { ok: boolean; severity: "block" | "warn"; reason: string };

/**
 * Portfolio findings: a review is nothing but numbers, and an invented
 * allocation percentage reads exactly like a measured one.
 *
 * THE ADVICE PATH DOES NOT USE THIS, and the reason is that its actions do not
 * cite figures — `AdviceAction.signals` names the deterministic findings it
 * rests on, so the check that matters there is that those ids are real. See
 * `advice.ts` § groundAdvice. There used to be a `validateAction` beside this
 * for the next-best-action surface; that surface was dead code and went with
 * it, so this pair is now one function and one honest caller.
 */
export function validateFinding(f: Finding, snapshot: string): Verdict {
  return citationsTraceTo(f.basedOn, snapshot);
}

function citationsTraceTo(basedOn: string[], snapshot: string): Verdict {
  if (!basedOn.length) {
    return { ok: false, severity: "warn", reason: "Cites no figures." };
  }
  const hay = snapshot.toLowerCase().replace(/[,\s]+/g, " ");
  const unfounded = basedOn.filter((b) => {
    // Compare on digits — wording will differ, the numbers should not.
    const nums = b.match(/\d[\d.]*/g) ?? [];
    if (!nums.length) return false; // qualitative citation, nothing to verify
    return !nums.some((n) => hay.includes(n.replace(/\.$/, "")));
  });
  if (unfounded.length) {
    return {
      ok: false, severity: "warn",
      reason: `Cites figures not present in the data: ${unfounded.join("; ").slice(0, 140)}`,
    };
  }
  return { ok: true, severity: "warn", reason: "All cited figures trace to the snapshot." };
}

/* ------------------------------ budgets ---------------------------------- */

export type CheckedBudget = {
  categoryId: string;
  name: string;
  /** What the deterministic trimmed mean says. Always shown beside the proposal. */
  baseline: number;
  proposed: number;
  intent: string;
  reasoning: string;
  /**
   * The proposed Parent category this figure is a sub-limit inside, or null.
   *
   * Null unless the parent is ALSO in this plan, which is what makes it safe to
   * leave out of the total: with no proposal above it, a Subcategory's figure is
   * a limit in its own right and the plan has to count it.
   */
  withinId: string | null;
  /** Non-blocking notes: shown, but the proposal is still offered. */
  flags: string[];
};

/**
 * Check a budget plan against the figures it was given.
 *
 * The model is asked for judgement, not arithmetic, so the checks here are
 * about whether its judgement stayed anchored to the data:
 *
 *  - a category it invented is DROPPED, not shown. There is no such thing as a
 *    budget for a category that does not exist.
 *  - a figure far outside the observed range is flagged. A proposal to spend
 *    €200 on a category whose cheapest month in two years was €600 is not
 *    ambitious, it is fiction, and it will be abandoned in a fortnight.
 *  - a plan that does not fit the income is reported as a whole rather than
 *    quietly shown as if it did.
 *  - a Parent category proposed a smaller limit than the sum of the limits
 *    proposed for its own Subcategories is reported (khipu-private#77), because accepting
 *    such a plan lands a contradiction the Budget screen then has to display.
 *
 * Nothing here silently corrects a number. A corrected figure would carry the
 * model's authority with our arithmetic, which is the worst of both.
 */
export function validateBudgetPlan(
  proposals: Array<{ categoryId: string; monthly: number; intent: string; reasoning: string }>,
  stats: Array<{
    categoryId: string; name: string; typical: number; low: number; high: number; months: number;
    /** Absent for the callers with no tree to hand; a plan then has no parents in it. */
    parentId?: string | null;
  }>,
  context: { income: number; targetSavingsRate: number },
): { checked: CheckedBudget[]; planFlags: string[] } {
  const byId = new Map(stats.map((s) => [s.categoryId, s]));
  const checked: CheckedBudget[] = [];
  const planFlags: string[] = [];
  let invented = 0;

  for (const p of proposals) {
    const stat = byId.get(p.categoryId);
    if (!stat) { invented++; continue; }
    if (!Number.isFinite(p.monthly) || p.monthly < 0) { invented++; continue; }

    const flags: string[] = [];
    if (p.monthly < stat.low * 0.9 && stat.months >= 3) {
      flags.push(
        `Below the cheapest month ever recorded (${stat.low}) — there is no evidence this is livable.`,
      );
    }
    if (p.monthly > stat.high) {
      flags.push(`Above the dearest month recorded (${stat.high}).`);
    }
    if (stat.months < 3) {
      flags.push(`Only ${stat.months} month${stat.months === 1 ? "" : "s"} of history behind this.`);
    }
    checked.push({
      categoryId: p.categoryId, name: stat.name, baseline: stat.typical,
      proposed: Math.round(p.monthly * 100) / 100,
      intent: p.intent, reasoning: p.reasoning, withinId: null, flags,
    });
  }

  /* Filled in after the loop, because "is the parent also in this plan" cannot
     be answered until every proposal has been through the checks above — one
     referring to a category that does not exist is dropped, and a child must
     not then be folded into a parent that is not on the screen. */
  const proposedBy = new Map(checked.map((c) => [c.categoryId, c]));
  for (const c of checked) {
    const parentId = byId.get(c.categoryId)?.parentId;
    if (parentId && proposedBy.has(parentId)) c.withinId = parentId;
  }

  /* AND A SUB-LIMIT IS MOVED TO SIT UNDER THE FIGURE IT IS INSIDE. The model
     returns proposals in whatever order it thought of them, and the table
     indents a row with a `withinId` — an indent under an unrelated category is
     a claim about containment that is simply false. The parents keep the
     model's own order; only the children move. */
  const ordered = checked
    .filter((c) => !c.withinId)
    .flatMap((parent) => [parent, ...checked.filter((c) => c.withinId === parent.categoryId)]);
  checked.length = 0;
  checked.push(...ordered);

  if (invented) {
    planFlags.push(`${invented} proposals referred to categories that do not exist and were dropped.`);
  }

  const missing = stats.filter((s) => !checked.some((c) => c.categoryId === s.categoryId));
  if (missing.length) {
    planFlags.push(
      `No proposal for ${missing.length} categor${missing.length === 1 ? "y" : "ies"}: ` +
      `${missing.slice(0, 4).map((m) => m.name).join(", ")}${missing.length > 4 ? "…" : ""}. ` +
      `Their current budgets are unchanged.`,
    );
  }

  /* A PARENT AND ITS OWN SUBCATEGORIES, PROPOSED IN A COMBINATION THAT CANNOT
     BOTH HOLD. A Subcategory's Budget is a sub-limit inside its parent's, so a
     plan capping `Food & drinks` at 400 while capping `Coffee` at 200 and
     `Groceries` at 350 is one the Budget screen will report as a disagreement
     the moment it is accepted. Flagged with the figures rather than reconciled:
     which of the three the reader meant is not knowable from here, and moving
     one would hand them a number no one chose.

     ONLY WHERE THE WHOLE FAMILY IS IN THE PLAN, since a child left unproposed
     keeps whatever limit it already had and this would be comparing a new
     figure against a stale one. */
  for (const parent of checked) {
    /* A FILTER, NOT `childrenOf`, and the exception is deliberate. This
       function is handed budget STATS, not Categories: no bucket, and
       `parentId` optional because some callers have no tree at all. Satisfying
       `Nestable` would mean inventing a bucket for every row so a helper could
       read a field it does not use — a fake value carried through the tree
       module to reach one filter. The one-level rule is not being re-decided
       here; only "which of these stats belong to that one". */
    const kids = stats.filter((s) => s.parentId === parent.categoryId);
    if (!kids.length || !kids.every((k) => proposedBy.has(k.categoryId))) continue;

    const kidsTotal = kids.reduce((n, k) => n + proposedBy.get(k.categoryId)!.proposed, 0);
    if (kidsTotal <= parent.proposed) continue;
    planFlags.push(
      `${parent.name} is proposed at ${Math.round(parent.proposed)} while its subcategories are `
      + `proposed at ${Math.round(kidsTotal)} between them `
      + `(${kids.map((k) => `${k.name} ${Math.round(proposedBy.get(k.categoryId)!.proposed)}`).join(", ")}). `
      + `Accepting all of them saves a plan that disagrees with itself.`,
    );
  }

  /* The arithmetic the model was told not to do, done here — and a sub-limit
     inside a proposed parent is NOT added to it, for the same reason
     `budgetSummary` does not add it: those euros are already inside the
     parent's figure, and counting them twice would report a plan as unaffordable
     on the strength of a division the reader made within it. */
  const total = checked.reduce((n, c) => (c.withinId ? n : n + c.proposed), 0);
  const surplus = context.income - total;
  const rate = context.income > 0 ? (surplus / context.income) * 100 : 0;
  if (context.income > 0 && rate < context.targetSavingsRate) {
    planFlags.push(
      `This plan totals ${Math.round(total)} against ${Math.round(context.income)} of income, ` +
      `leaving ${Math.round(rate)}% — short of the ${context.targetSavingsRate}% target.`,
    );
  }

  return { checked, planFlags };
}

/* ---------------------------------------------------------------------------
   Researched cancellation terms, checked before they are ever offered.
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

/* ---------------------------------------------------------------------------
   Checking a researched valuation before it is offered.

   THE URL CHECK HAS NO DOMAIN TO CHECK AGAINST HERE, and that is the difference
   from `validateTerms`. A subscription has a provider domain the reader
   recorded, so a link can be proved to be on it. A flat has no such domain: any
   property portal, land registry or newspaper could legitimately be the source.

   So the compensating rule is presentational and is enforced at the screen
   rather than here: the link's visible text is its BARE HOST, never a friendly
   label. "vermittlung.example.com" invites a judgement; "Read the valuation"
   invites a click. What this validator still does is refuse anything that is
   not https, because a model-chosen http link on a finance dashboard is the
   same phishing surface `urlOnProviderDomain` exists to close.
--------------------------------------------------------------------------- */

export type CheckedValuation = {
  value: number | null;
  low: number | null;
  high: number | null;
  asOf: string | null;
  confidence: "high" | "medium" | "low";
  basis: string;
  url: string | null;
  /** What a check removed, and why, so the screen can say so. */
  dropped: string[];
};

/** A flat worth more than this, or less, is a parsing error rather than a home. */
const MAX_VALUE = 1_000_000_000;

/** Only the host, for display. Null when it is not a usable https URL. */
export function bareHost(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    return parsed.hostname.toLowerCase();
  } catch { return null; }
}

export function validateValuation(v: CheckedValuation, asOfToday: string): CheckedValuation {
  /* SEEDED FROM WHAT THE CALLER ALREADY REFUSED, not started empty. This began
     as `const dropped: string[] = []`, which silently discarded anything the
     caller had put there — and once the per-square-metre multiplication started
     refusing an impossible rate bound, that refusal was the caller's to pass in.
     A validator that drops the reasons it was handed is a validator that turns a
     reported gap into a silent one. */
  const dropped: string[] = [...v.dropped];
  const out = { ...v, dropped };

  if (out.value !== null) {
    if (typeof out.value !== "number" || !Number.isFinite(out.value) || out.value <= 0) {
      dropped.push(`a value of ${out.value} is not an amount of money`);
      out.value = null;
    } else if (out.value > MAX_VALUE) {
      dropped.push(`a value of ${out.value} is too large to be one property`);
      out.value = null;
    }
  }

  /* A RANGE THAT EXCLUDES ITS OWN CENTRAL ESTIMATE IS NOT A RANGE. `recordValuation`
     refuses it too, but throwing there would lose the whole answer; dropping the
     bound here keeps the figure and says what went. */
  for (const [key, bad] of [
    ["low", out.value !== null && out.low !== null && out.value < out.low],
    ["high", out.value !== null && out.high !== null && out.value > out.high],
  ] as Array<[("low" | "high"), boolean]>) {
    if (!Number.isFinite(out[key] as number) && out[key] !== null) {
      dropped.push(`the ${key} end of the range was not a number`);
      out[key] = null;
    } else if (bad) {
      dropped.push(`the estimate sits outside its own range, so the ${key} end was dropped`);
      out[key] = null;
    }
  }

  if (out.asOf !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(out.asOf)) {
      dropped.push(`"${out.asOf}" is not a date`);
      out.asOf = null;
    } else if (out.asOf > asOfToday) {
      /* A valuation dated in the future is a forecast wearing a valuation's
         clothes, and the date is what every later comparison sorts on. */
      dropped.push(`the estimate was dated ${out.asOf}, which has not happened yet`);
      out.asOf = null;
    }
  }

  if (!out.basis || out.basis.trim().length < 8) {
    dropped.push("no basis was given, so there is nothing to check it against");
  }

  if (out.url && !bareHost(out.url)) {
    dropped.push("the link was not a usable https address");
    out.url = null;
  }

  return out;
}

/**
 * Is there anything here worth showing?
 *
 * A FIGURE WITH NO BASIS IS NOT OFFERED. Everywhere else in this app a dropped
 * field leaves the rest standing, but a valuation is a single claim about
 * somebody's largest asset, and "€540,000" with nothing behind it is precisely
 * the confident-looking guess the whole feature is built to refuse.
 */
export const valuationWorthOffering = (v: CheckedValuation) =>
  v.value !== null && v.basis.trim().length >= 8;
