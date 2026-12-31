import type { DateFormat } from "@/lib/preferences";
/** Formatting helpers. Every number in the app goes through one of these so
 *  rounding and locale stay consistent across views. */

const LOCALE = "en-US";

export function money(n: number, currency = "EUR", opts: { decimals?: boolean } = {}) {
  return new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
    minimumFractionDigits: opts.decimals ? 2 : 0,
    maximumFractionDigits: opts.decimals ? 2 : 0,
  }).format(n);
}

/**
 * The symbol `money()` would put in front of a figure in this currency: "€", "$",
 * "£". For a field that has to say what it is typed in, read from the DATA'S
 * currency so a household in dollars is never shown a euro sign on a box that
 * saves dollars. An unknown code is returned as it came, which is still true.
 */
export function currencySymbol(currency: string): string {
  try {
    return new Intl.NumberFormat(LOCALE, { style: "currency", currency })
      .formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
  } catch {
    return currency;
  }
}

/** Compact form for axis ticks and dense tiles: €1.2k, €1.4M. */
export function moneyCompact(n: number, currency = "EUR") {
  return new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
}

export function pct(n: number, decimals = 1) {
  return `${n.toFixed(decimals)}%`;
}

/**
 * The smallest quantity of coin this app will write out.
 *
 * One satoshi, which is Bitcoin's own smallest unit and a reasonable floor for
 * a display shared across coins — several divide further, and eight decimals is
 * already past the point where a holding is worth a cent.
 */
export const COIN_DUST = 1e-8;

/** Decimals for a coin quantity, and the magnitude that switches between them. */
const COIN_DECIMALS = 8;
/** Millions of a meme coin need no decimals worth reading; the digits are left. */
const COIN_BULK = 1000;
const COIN_BULK_DECIMALS = 2;

/**
 * A quantity of coin, in coin units.
 *
 * NOT `money`, AND NOT THE SHARE FORMATTER EITHER. Every other quantity here is
 * a share count, and the positions table rounds those at four decimals because
 * shares are whole or nearly so. A coin is not: a typical holding of 0.00456422
 * BTC becomes 0.0046 at four decimals and a smaller one becomes 0 — a position
 * rendered as nothing, on the one screen whose job is to say what is held.
 *
 * So the precision follows the magnitude instead of being one constant that has
 * to be wrong at one end. Millions of a meme coin get no decimals worth reading;
 * a fraction of a Bitcoin gets all eight. Below the last representable unit the
 * app says "<0.00000001", because that is a true statement about a holding and
 * "0" is a false one.
 */
export function coinUnits(n: number): string {
  if (n === 0) return "0";
  const magnitude = Math.abs(n);
  if (magnitude < COIN_DUST) {
    /* THE INEQUALITY TURNS ROUND BELOW ZERO. A quantity of −5e-9 is GREATER
       than −1e-8, so writing it "−<0.00000001" states the opposite of the
       truth. Holdings are not negative today; the sign is here because the
       column sorts and totals like any other and a disposal is one edit away. */
    return magnitude === n
      ? `<${COIN_DUST.toFixed(COIN_DECIMALS)}`
      : `>−${COIN_DUST.toFixed(COIN_DECIMALS)}`;
  }
  return new Intl.NumberFormat(LOCALE, {
    // Trailing zeros are not precision: 0.50000000 says less than 0.5, louder.
    minimumFractionDigits: 0,
    maximumFractionDigits: magnitude >= COIN_BULK ? COIN_BULK_DECIMALS : COIN_DECIMALS,
  }).format(n);
}

/**
 * A count of Units from an equity Grant.
 *
 * NOT `money`, AND NOT `coinUnits`. It is not money because there is no currency
 * — a Unit has no defensible price at all, which is the entire reason the Equity
 * section leads with a count. And it is not a coin quantity because a grant is
 * whole units almost always: eight decimals on 12,400 units is precision the
 * contract does not have, and it would make the one figure that IS a plain fact
 * look like a measurement.
 *
 * Two decimals at most, and none when they are zero, for the plans that grant a
 * fraction of a pool rather than a count. Grouped, because a five-figure unit
 * count is the normal case and 12400 reads as a price.
 */
export function unitCount(n: number): string {
  return new Intl.NumberFormat(LOCALE, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(n);
}

/**
 * A figure with its direction stated, for a number that can go either way.
 *
 * The options pass straight through to `money`, because the precision question
 * is the same one and answering it twice is how two formatters come to disagree.
 */
export function signed(n: number, currency = "EUR", opts: { decimals?: boolean } = {}) {
  return `${n >= 0 ? "+" : "−"}${money(Math.abs(n), currency, opts)}`;
}

/* ---------------------------------------------------------------------------
   Recognising an amount in text, for privacy mode (khipu-private#369).

   `<Money>` marks the amounts the app formats itself. What it cannot reach is an
   amount already inside a string — a finding's "needs €400 a month", a
   sentence a model wrote — so `WithAmounts` splits such a string on this, and
   the two privacy checks fail on any match left outside a marker.

   THE SYMBOLS ARE THE RUNTIME'S, NOT A LIST TYPED HERE. A hand list of €, $ and
   £ is the one that misses "CA$" or "CHF" — and a missed form is an amount
   that leaks with privacy on while the check that should see it reads past it.
   So every code Intl can format is asked for the symbol `money()` would print.

   BUILT ON FIRST USE, because asking Intl about every currency costs ~20ms and
   this module is in every client bundle; most pages never split a sentence.

   BOTH SIDES OF THE NUMBER. `money()` always puts the symbol first, but prose
   and model output write "1.234,56 €" and "500 EUR", and those are amounts on
   screen just the same. A symbol after the number must not be the PREFIX of
   the next one, or "2026-10-29 €40" reads as "29 €" and leaves the 40 bare.
--------------------------------------------------------------------------- */

let amount: RegExp | undefined;

/**
 * A currency amount as the formatters write it, as ONE capturing group.
 *
 * One group so `text.split(amountPattern())` alternates text and amount, which
 * is how `WithAmounts` uses it. Not global; for every match in a string, build
 * `new RegExp(amountPattern().source, "g")`.
 */
export function amountPattern(): RegExp {
  if (amount) return amount;
  const symbols = new Set<string>();
  for (const code of Intl.supportedValuesOf("currency")) {
    symbols.add(code);
    const part = new Intl.NumberFormat(LOCALE, { style: "currency", currency: code })
      .formatToParts(1).find((p) => p.type === "currency");
    if (part) symbols.add(part.value);
  }
  // Longest first, so "CA$" is taken whole rather than as "$" after a stray "CA".
  const symbol = [...symbols].sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  /* Grouped either way round — 1,234.56 or 1.234,56 — and always ending on a
     digit. OR GROUPED BY SPACES, as French and much of Europe write it, and a
     model often does: "12 000 €". Only in threes and not before another digit
     or a hyphen, so "€40 2026" stays an amount and a year. */
  const spaced = String.raw`\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?![\d\-])(?:[.,]\d+)?`;
  const number = `(?:${spaced}|\\d(?:[\\d.,]*\\d)?)`;
  const sign = "[+\\-\u2212]?";
  /* THE MAGNITUDE IS PART OF THE FIGURE. Intl's compact suffixes as
     `moneyCompact` writes them (€1.2K, €1.4M), and as prose writes them (€12k,
     €1.2 million, USD 1.5bn). Outside the marker, "€1.2" blurred beside a
     readable " million" still says how big. */
  const compact = String.raw`(?:\s?(?:million|billion|thousand)\b|(?:bn|mn|[KMBTkm])(?![A-Za-z]))?`;
  /* A RANGE IS ONE FIGURE. "€12–15k" marked as "€12" left "–15k" readable.
     The far end may repeat the symbol ("€45,000–€50,000") or not. */
  const to = String.raw`\s?(?:[\u2013\u2014\-]|to)\s?`;
  const before = `${sign}(?<![A-Za-z])(?:${symbol})\\s?${number}${compact}`
    + `(?:${to}(?:(?:${symbol})\\s?)?${number}${compact})?`;
  const after = `(?<![\\w.,\\-])${sign}(?:${number}${compact}${to})?${number}${compact}`
    + `\\s?(?:${symbol})(?![A-Za-z]|\\s?\\d)`;
  amount = new RegExp(`(${before}|${after})`);
  return amount;
}

export function monthLabel(iso: string) {
  const [y, m] = iso.split("-");
  if (!m) return y;
  return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString(LOCALE, {
    month: "short",
    year: "numeric",
  });
}

/* ---------------------------------------------------------------------------
   Writing a date.

   ONE FUNCTION, BECAUSE THERE WERE SIXTY-EIGHT PLACES WITHOUT ONE. Most of the
   app rendered `{row.dueOn}` straight into the markup — the raw ISO string out
   of SQLite — and the handful that did format went through `toLocaleDateString`
   with a hardcoded "en-US". So the same app showed 2026-05-11 in one table and
   May 11, 2026 in another, and a reader in Germany was offered neither of the
   two spellings they use.

   THE FORMAT IS A PREFERENCE, NOT A LOCALE. Living in one country, buying property in another
   and reading in a third language gives three plausible answers, and only the reader
   knows which they want.

   PARSED BY SPLITTING, NOT BY `new Date()`. `new Date("2026-05-11")` is midnight
   UTC, so west of Greenwich it renders as the 10th — a whole day wrong, on a
   figure whose entire job is to say which day. The string is already the parts.
--------------------------------------------------------------------------- */

/**
 * January to December, abbreviated, January at index 0.
 *
 * EXPORTED BECAUSE THERE WERE THREE OF THESE. This one, a byte-identical copy
 * in the period picker and a third in the monthly returns table — the shape
 * AGENTS.md means by "components are a design system, not a pile", arriving one
 * literal at a time. `lib/format` is the one module `ui/` is allowed to reach
 * for besides `lib/utils`, so it is where a display literal like this belongs.
 *
 * Deliberately not localised, and neither is anything else here: the app's
 * copy is English throughout, and a half-localised calendar — English prose
 * around German month names — reads worse than either.
 */
export const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/**
 * A YYYY-MM-DD as the reader has asked to see it.
 *
 * Anything that is not a plain ISO date is returned untouched: a partial date,
 * an empty string or a timestamp is not this function's to guess at, and
 * mangling it would be worse than passing it through.
 */
export function formatDate(iso: string | null | undefined, format: DateFormat = "iso"): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m as unknown as [string, string, string, string];

  switch (format) {
    case "dmy-slash": return `${d}/${mo}/${y}`;
    case "dmy-dot": return `${d}.${mo}.${y}`;
    case "mdy-slash": return `${mo}/${d}/${y}`;
    case "long": return `${Number(d)} ${MONTHS_SHORT[Number(mo) - 1] ?? mo} ${y}`;
    default: return `${y}-${mo}-${d}`;
  }
}

const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * A YYYY-MM-DD in prose, the month written out: "25 August 2026".
 *
 * FOR A SENTENCE, NOT A TABLE. `formatDate` is the reader's chosen spelling for a
 * date in a column; a date inside a sentence ("published 25 August 2026") reads as
 * prose whatever that choice is. Read off the string like `formatDate`, never through
 * `Date`, so a zone west of Greenwich cannot turn 1 January into 31 December. Wrapped
 * had three copies of an en-GB `toLocaleDateString` for this before it was here.
 */
export function spelledDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m as unknown as [string, string, string, string];
  return `${Number(d)} ${MONTHS_LONG[Number(mo) - 1] ?? mo} ${y}`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * A day as the heading of what happened on it: "Thursday 10 December", with the year when it
 * is not `thisYear`. Written out by hand and not through `Intl`, whose comma after the weekday
 * depends on the ICU a server and a browser each shipped with.
 */
export function dayHeading(iso: string, thisYear: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m as unknown as [string, string, string, string];
  const weekday = WEEKDAYS[new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d))).getUTCDay()];
  return `${weekday} ${Number(d)} ${MONTHS_LONG[Number(mo) - 1] ?? mo}${y === thisYear ? "" : ` ${y}`}`;
}

/**
 * A moment (epoch seconds) in the reader's own date spelling, with the clock when asked.
 *
 * THE DATE PART IS `formatDate`, NOT `toLocaleString(locale)`. Import history
 * used to take a separate `locale` setting ("Number format") for its dates and
 * nothing else read it, so a reader who had chosen DD.MM.YYYY saw one page
 * spelled another way. That setting is gone (khipu-private#432, ADR-0033); the date-format
 * preference is the one place the spelling is chosen.
 *
 * THE DAY AND CLOCK ARE UTC, NOT THE READER'S ZONE. The callers are client components
 * that are also rendered on the server, and a local-zone reading drew the server's
 * zone into the HTML and the browser's on hydration: a mismatch, and a different
 * calendar day within hours of midnight. (Nothing else here reads the browser's zone
 * for a component that renders on the server; the charts do, but only in the browser.)
 * A caller that shows a clock says "UTC" beside it.
 */
export function formatMoment(epochSeconds: number, format: DateFormat = "iso", withTime = false): string {
  const { day, time } = splitMoment(epochSeconds);
  return withTime ? `${formatDate(day, format)} ${time}` : formatDate(day, format);
}

/** The UTC calendar day (YYYY-MM-DD) and clock (HH:MM) of a moment, for a caller that renders the day through `Dt`. */
export function splitMoment(epochSeconds: number): { day: string; time: string } {
  const d = new Date(epochSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { day: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
}

/**
 * How long between two dates, in the units a reader thinks in.
 *
 * BY THE CALENDAR, NOT BY DIVIDING DAYS, and the first version divided days.
 * 365 days over 30.44 floors to eleven, so a lot that had just passed a
 * one-year holding period printed "held 11 months" on the same line as "past
 * the holding period" — two statements about the same lot that contradict each
 * other, in the place where the elapsed time is the whole point.
 *
 * Days below a month stay days, because "0 months" says less than "12 days".
 */
export function elapsedLabel(from: string, to: string): string {
  const a = new Date(`${from}T00:00:00Z`), b = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return "";
  const days = Math.round((b.getTime() - a.getTime()) / 86_400_000);
  if (days <= 0) return "0 days";
  if (days < 31) return `${days} ${days === 1 ? "day" : "days"}`;

  // Whole months by counting them, then the leftover days decide nothing —
  // a reader comparing "11 months" with "1 year" wants the boundary to be the
  // calendar's, which is the same boundary the holding period uses.
  let months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12
    + (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() < a.getUTCDate()) months -= 1;

  if (months < 12) return `${months} ${months === 1 ? "month" : "months"}`;
  const years = Math.floor(months / 12), rest = months % 12;
  return rest ? `${years}y ${rest}m` : `${years} ${years === 1 ? "year" : "years"}`;
}

/** `plural(1, "rule")` is "1 rule"; `plural(2, "rule")` is "2 rules". Regular nouns only. */
export const plural = (n: number, noun: string): string =>
  `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
