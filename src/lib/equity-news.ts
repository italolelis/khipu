import { daysUntil, isIsoDate } from "@/lib/holding-period";
import type { Assumption } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   A financing round is news, not a number.

   THE ONE RULE THIS FILE EXISTS FOR: NO DILUTION IS EVER DERIVED. An article
   saying a company raised at a €400m valuation does not contain a fully-diluted
   share count, and the share count is the denominator that decides the payout.
   Inventing one would forge the single figure a reader cannot check — worse than
   a guessed asset class, because there is no cap table on the screen to check it
   against. So the schema below has NOWHERE TO PUT a share count or a percentage,
   which is the same move `equity-price.test.ts` makes about the Scenario value:
   the absence is enforced by the type, not by remembering.

   WHAT IS OFFERED IS THE EVENT AND ITS DATE. "Acme announced a Series C on 12
   March 2026" is checkable — it has a URL and a sentence — and it is enough to
   tell a reader their assumption predates it. That is the whole feature: the app
   knows when the reader's own figure went stale, and says so.

   A VALUATION MAY ARRIVE, BECAUSE THE ARTICLE STATED IT. It is a Suggested term
   in the sense khipu-private#52 built: a value carrying the sentence it came from and the URL
   it came from, persisted only when the reader confirms it. A valuation is half
   of a price and the reader supplies the other half — the share count — exactly
   as they do when typing one by hand.

   EVERY CHECK IS DATED, INCLUDING THE ONES THAT FIND NOTHING. "No news" and "not
   looked" are different answers and the coverage stamp already refuses to conflate
   them. Silence must not read as an all-clear.

   PURE, AND `asOf` IS AN ARGUMENT. Same reason as the rest of the section: the
   staleness of a price is a claim about a day, and two components rendering it
   must not disagree about which day it is.
--------------------------------------------------------------------------- */

/** One financing event, as reported, with the evidence to check it. */
export type FinancingEvent = {
  id: number;
  employerId: number;
  /** What happened, briefly: "Series C". The model's words, not a template. */
  event: string;
  /** `YYYY-MM-DD` — when it was announced. */
  on: string;
  /** The article. REQUIRED: an event nobody can open is a rumour with a date. */
  url: string;
  /** The sentence the claim came from, verbatim. Required, as khipu-private#52's terms are. */
  source: string;
  /** A valuation the ARTICLE STATED, never one worked out. Null is the norm. */
  valuation: number | null;
  /** The currency of that valuation. A figure without one is dropped, not guessed. */
  valuationCurrency: string | null;
  /** When this app found it, which is not when it happened. */
  foundAt: string;
};

/**
 * What a check produced, INCLUDING nothing.
 *
 * `checkedAt` NULL MEANS NOBODY HAS LOOKED, and that is a different sentence from
 * "we looked and there was nothing". The stamp on the portfolio charts makes the
 * same distinction for the same reason: a quiet screen that means "unchecked"
 * reads as reassurance.
 */
export type NewsState = {
  watching: boolean;
  checkedAt: string | null;
  events: FinancingEvent[];
};

/**
 * Days after which a price is called old regardless of any news.
 *
 * A FALLBACK, NOT THE SETTING. The number the app uses is
 * `preferences.equityPriceAgeDays`, because a threshold in this repo is a default
 * rather than a law — see the note there for where a year comes from. This exists
 * so `stalenessOf` stays callable from a test without a profile, and so the pure
 * module has no opinion it cannot be argued out of.
 */
export const PRICE_AGES_AT_DAYS = 365;

export type Staleness = {
  /** The newest event the price on file predates, or null when none does. */
  event: FinancingEvent | null;
  /** How old the price is, in days, at `asOf`. */
  priceAgeDays: number;
  /** The price is dated before an event that would have moved it. */
  stale: boolean;
};

/**
 * Is the assumption older than the news?
 *
 * A PRICE DATED BEFORE A ROUND CANNOT ACCOUNT FOR THE ROUND, and that is the
 * entire test — not how big the round was, which is the number this file refuses
 * to reason about. The comparison is date against date.
 *
 * AND AGE ALONE IS ENOUGH WITH NO NEWS AT ALL. A guess a reader made two years
 * ago is stale whether or not anything was announced; there is no feed for a
 * private company, so nothing else will ever say so.
 */
export function stalenessOf(
  assumption: Assumption | null, events: readonly FinancingEvent[], asOf: string,
  agesAtDays: number = PRICE_AGES_AT_DAYS,
): Staleness | null {
  if (!assumption) return null;
  const priceAgeDays = -daysUntil(assumption.on, asOf);

  /* NEWEST FIRST, so the notice names the most recent thing the price missed
     rather than whichever row happened to come back first. Two rounds since the
     price was set is still one sentence. */
  const missed = events
    .filter((e) => e.on > assumption.on)
    .sort((a, b) => b.on.localeCompare(a.on));

  const event = missed[0] ?? null;
  return { event, priceAgeDays, stale: event !== null || priceAgeDays > agesAtDays };
}

/* ------------------------------- validation -------------------------------- */

/**
 * The JSON shape the model is asked for.
 *
 * THERE IS NO SHARE COUNT AND NO PERCENTAGE HERE, AND THAT IS THE POINT. A field
 * the model cannot fill is a figure it cannot invent. `equity-news.test.ts`
 * asserts the schema has nowhere to put one, the same way the price schema is
 * asserted to have nowhere to keep a Scenario value.
 *
 * EVERY PROPERTY IS REQUIRED because OpenRouter's `strict: true` demands it; a
 * field the model has nothing for comes back null and is dropped below.
 */
export const NEWS_SCHEMA = {
  name: "financing_news",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["events"],
    properties: {
      events: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["event", "on", "url", "source", "valuation", "valuationCurrency"],
          properties: {
            event: { type: "string" },
            on: { type: "string" },
            url: { type: "string" },
            source: { type: "string" },
            valuation: { type: ["number", "null"] },
            valuationCurrency: { type: ["string", "null"] },
          },
        },
      },
    },
  },
} as const;

export const NEWS_SYSTEM = [
  "You report FINANCING EVENTS for one named company, and nothing else.",
  "",
  "Return only events you can cite: each needs the article URL and the sentence",
  "from it that states the event. An event you cannot cite must be omitted.",
  "",
  "NEVER report, estimate or imply a share count, a dilution percentage, or a",
  "price per share. You will not have the fully-diluted share count and any figure",
  "you produce for it would be an invention the reader cannot check.",
  "",
  "Report a valuation ONLY if the article states one outright. Give the number and",
  "its currency as written. If the article does not state a valuation, use null —",
  "do not compute one from a raise amount or an equity percentage.",
  "",
  "Dates are YYYY-MM-DD, the date of the announcement. Omit an event whose date",
  "you cannot establish. Return an empty array when there is nothing to report.",
].join("\n");

/**
 * What leaves this machine, said before the reader agrees to it.
 *
 * TWO HOPS, BOTH NAMED. Every other AI feature here sends a prompt to one
 * provider and stops. This one asks that provider to search, so the company name
 * reaches OpenRouter AND whatever search backend OpenRouter calls — and a screen
 * saying "we search the web" would be describing the second hop as though it were
 * the first. This app has spent a great many comments earning the right to say
 * precisely what does and does not leave the machine; the cost of that is saying
 * it precisely when the answer is inconvenient.
 *
 * ONLY THE NAME. Not the grant, not the unit count, not the strike, not who the
 * reader is. The prompt is built from this one string in `financing-news.ts`, and
 * a test asserts nothing else is in it.
 */
/**
 * Who a request reaches, named rather than implied. "Send to AI" tells a reader
 * nothing they can weigh; the name of the company is the fact the decision turns
 * on. A plain module rather than the server action because a `"use server"`
 * module may only export async functions.
 */
export const AI_PROVIDER = "OpenRouter";

export const NEWS_DISCLOSURE = [
  "This sends the company's name to OpenRouter, and OpenRouter passes it to a web",
  "search provider it chooses. Two hops off this machine, neither of them us.",
  "Nothing else goes with it — not the grant, not how many units you hold, not you.",
].join(" ");

/** How many search results the model is allowed to pull. */
export const NEWS_MAX_RESULTS = 5;

/** The prompt, which is the company name and nothing else. See the disclosure. */
export const newsPrompt = (employer: string) =>
  `Financing events for the company: ${employer.trim()}`;

/** A URL that can actually be opened, and nothing dressed up as one. */
function isHttpUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch { return false; }
}

type RawEvent = Partial<Record<keyof FinancingEvent, unknown>>;

/**
 * The model's answer, reduced to what can be checked.
 *
 * THE VALIDATION IS THE FEATURE. A
 * model asked for citations will sometimes produce a plausible sentence and a
 * plausible URL for an event that did not happen; what this can enforce is that
 * the shape is checkable — a real link, a real date, a sentence — and that no
 * number arrives which the reader has no way to verify.
 *
 * A FUTURE DATE IS DROPPED. An announcement dated after today is either a model
 * that guessed the year or an article about a plan; either way it would mark a
 * current price stale against something that has not happened.
 */
export function newsFrom(raw: unknown, asOf: string): Array<Omit<FinancingEvent, "id" | "employerId" | "foundAt">> {
  const list = (raw as { events?: unknown } | null)?.events;
  if (!Array.isArray(list)) return [];

  const seen = new Set<string>();
  const out: Array<Omit<FinancingEvent, "id" | "employerId" | "foundAt">> = [];

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as RawEvent;

    const event = typeof r.event === "string" ? r.event.trim() : "";
    const on = typeof r.on === "string" ? r.on.trim() : "";
    const url = typeof r.url === "string" ? r.url.trim() : "";
    const source = typeof r.source === "string" ? r.source.trim() : "";

    if (!event || !source) continue;
    // A LINK THAT DOES NOT RESOLVE TO A PAGE IS NOT EVIDENCE. `javascript:` and
    // bare prose both fail here, which is what stops the citation being decorative.
    if (!isHttpUrl(url)) continue;
    if (!isIsoDate(on) || on > asOf) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    /* A VALUATION NEEDS ITS CURRENCY OR IT IS NOT A FIGURE. "400 million" of what
       is the same question the rest of this app refuses to answer by assuming —
       and here the wrong guess is a price per share out by an exchange rate. */
    const n = typeof r.valuation === "number" ? r.valuation : null;
    const cur = typeof r.valuationCurrency === "string" ? r.valuationCurrency.trim().toUpperCase() : "";
    const priced = n !== null && Number.isFinite(n) && n > 0 && /^[A-Z]{3}$/.test(cur);

    out.push({
      event, on, url, source,
      valuation: priced ? n : null,
      valuationCurrency: priced ? cur : null,
    });
  }

  // NEWEST FIRST, because a reader scanning this wants the thing that changed most
  // recently, and the notice above quotes exactly that one.
  return out.sort((a, b) => b.on.localeCompare(a.on));
}
