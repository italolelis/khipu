/* ---------------------------------------------------------------------------
   Turning what the bank printed into something that groups.

   The same subscription does not arrive with the same string twice. Taken from
   real card and SEPA history, one merchant appeared as all of these:

     SP THE BARN COFFEE
     SP THE BARN COFFEE BERLIN

   and a card charge carries the cardholder, the city and the country:

     APPLE.COM/BILL HOLLYHILL · <cardholder>
     APPLE.COM/BILL CORK, IE

   So grouping on the raw string finds nothing, and the normaliser is what makes
   detection possible at all. It strips, in order: the cardholder suffix, the
   trailing country, payment-processor prefixes, company legal forms, and
   reference numbers.

   IT IS DELIBERATELY NOT CLEVER. Every extra rule merges more strings, and a
   normaliser that over-merges puts two unrelated merchants in one group, where
   their amounts and dates interleave into a rhythm neither of them has. Fuzzy
   matching — edit distance, token overlap — was rejected for exactly that:
   it cannot be reasoned about from a test case, and the failure is a confident
   wrong grouping rather than a missing one. Under-merging costs a detection
   the user can still make by hand; over-merging invents a subscription.

   THE PROCESSOR PREFIXES EARN THEIR KEEP. `GOOGLE *YouTube Member` and
   `PAYPAL *<merchant>` name the aggregator first and the merchant second.
   Stripping the aggregator is what reveals that two rows are the same service,
   and — more usefully — stops every PayPal charge in the file collapsing into
   one enormous fake subscription.
--------------------------------------------------------------------------- */

/**
 * `GOOGLE *`, `PAYPAL *`, `SumUp *`, `PAG*`, `Zettle_*`, `CCBill.com *` …
 *
 * A STAR IS THE CONVENTION, so this is one rule rather than a list of every
 * processor anyone might use — a list would be permanently one payment provider
 * out of date, and a new one would silently produce a merchant named after the
 * processor. Bounded length so a star deep inside a long descriptor is left
 * alone; what precedes it there is not a prefix.
 */
const STAR_PREFIX = /^[a-z0-9][a-z0-9.\-_ ]{0,17}\*\s*/;

/**
 * Prefixes with no star, which therefore have to be named.
 *
 * Each must be followed by a space, so a merchant genuinely called "Sparkasse"
 * is not truncated to "arkasse" by the `sp` rule.
 */
const PROCESSOR_PREFIXES = [
  "apple pay ", "amzn mktp ", "amazon payments ", "sp ", "pp ", "ct ", "vp ",
];

/**
 * Aggregators that bill under their own LEGAL ENTITY and name the merchant
 * somewhere else.
 *
 * These are matched only AFTER the star prefix has been stripped, which is what
 * makes the rule narrow: `PAYPAL *A SHOP` has already become `a shop` and is
 * not affected, so what still begins with "paypal" is the bare entity — a row
 * that says only "money went to PayPal".
 *
 * They matter because without this every unrelated purchase routed through one
 * aggregator groups into a single series. Found in testing: a batch of
 * separate purchases became one confident monthly subscription with a large
 * price rise, which is three wrong statements at once.
 */
const AGGREGATOR_ENTITIES = /^(paypal|adyen|mollie|stripe|checkout\.com|worldpay|braintree)\b/;

export const isAggregatorEntity = (key: string) => AGGREGATOR_ENTITIES.test(key);

/**
 * Company legal forms, stripped so "X GmbH" and "X" group together.
 *
 * Only removed at the END of the string. "GmbH" in the middle of a name is
 * part of it, and one real merchant is literally named with the form inline.
 */
const LEGAL_FORMS = [
  "aktiengesellschaft", "gesellschaft", "versicherungsverein a.g.", "versicherungsverein",
  "& co. ohg", "& co. kg", "& co kg", "co. kg", "gmbh & co", "ggmbh", "gmbh", "mbh",
  "vvag", "a.g.", "ag", "e.v.", "ev", "se", "kgaa", "ohg", "kg",
  "s.a.r.l.", "sarl", "s.a.", "s.p.a.", "b.v.", "bv", "n.v.", "nv", "plc",
  "limited", "ltd.", "ltd", "inc.", "inc", "llc", "corp.", "corp",
  "ltda.", "ltda", "s/a", "me", "epp", "spe ltda", "spe",
];

/** ISO country suffix the card network appends: "…, GB". */
const TRAILING_COUNTRY = /,\s*[a-z]{2}\s*$/;

/**
 * The cardholder, appended by the Amex adapter so a rule can split a joint
 * account by person. Useful there, noise here — two cardholders paying the
 * same subscription are one subscription.
 */
const CARDHOLDER_SUFFIX = /\s+·\s+.*$/;

/**
 * Characters a bank feed sends that are not text.
 *
 * Real descriptors arrive containing U+FFFD and control bytes where an encoding
 * went wrong upstream, and they reach the screen as "Tesla?DE?Captive" — which
 * reads as a rendering bug in this app rather than as damage in the statement.
 * Replaced with a space rather than removed, so two words do not run together.
 */
// eslint-disable-next-line no-control-regex -- control bytes are exactly what
// this is here to strip; they arrive in real bank descriptors.
const NON_TEXT = /[\u0000-\u001f\u007f\ufffd]+/g;

/** Long digit runs: terminal ids, contract numbers, masked cards. */
const REFERENCE_NUMBERS = /\b[\d*x]{4,}\b/gi;

/**
 * The grouping key. Not shown to anyone — `displayName` is for that.
 *
 * Returns the lowercased original when stripping would leave nothing, because
 * a merchant whose entire name is a legal form is still a merchant and an
 * empty key would silently merge it with every other empty one.
 */
export function merchantKey(raw: string): string {
  let s = raw.toLowerCase().replace(NON_TEXT, " ").replace(CARDHOLDER_SUFFIX, "").trim();

  // The first line only. Card rows carry the original currency on a second
  // line, which varies with the exchange rate and would defeat grouping.
  s = s.split("\n")[0]!.trim();

  s = s.replace(TRAILING_COUNTRY, "").trim();

  s = s.replace(STAR_PREFIX, "").trim();
  for (const p of PROCESSOR_PREFIXES) {
    if (s.startsWith(p)) { s = s.slice(p.length).trim(); break; }
  }

  s = s.replace(REFERENCE_NUMBERS, " ");

  // Legal forms, repeatedly: "X GmbH & Co. KG" needs two passes.
  for (let pass = 0; pass < 3; pass++) {
    const before = s;
    for (const form of LEGAL_FORMS) {
      if (s.endsWith(` ${form}`)) { s = s.slice(0, -form.length - 1).trim(); break; }
    }
    if (s === before) break;
  }

  s = s.replace(/[.,;:\-–—]+$/, "").replace(/\s+/g, " ").trim();
  return s || raw.toLowerCase().trim();
}

/**
 * A name to put on screen, from the raw strings that grouped together.
 *
 * The most FREQUENT variant, not the shortest or the first. The shortest is
 * often a truncation, and the first is whichever the oldest import happened to
 * carry. Frequency picks the form the bank normally sends.
 *
 * Every one of these is a guess at a brand name from a payment descriptor, and
 * some are poor — a real subscription arrives from the card network as two
 * letters and a city. Renaming is therefore a first-class action, not a nicety.
 */
export function displayName(raws: string[]): string {
  const counts = new Map<string, number>();
  for (const raw of raws) {
    const cleaned = raw
      .replace(NON_TEXT, " ")
      .replace(CARDHOLDER_SUFFIX, "")
      .split("\n")[0]!
      .replace(TRAILING_COUNTRY, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned) counts.set(cleaned, (counts.get(cleaned) ?? 0) + 1);
  }

  let best = raws[0] ?? "";
  let bestCount = -1;
  for (const [name, n] of counts) {
    // Ties go to the longer name: it usually carries the city rather than
    // being a truncation, and a name with too much in it is easier to fix by
    // hand than one missing a word.
    if (n > bestCount || (n === bestCount && name.length > best.length)) { best = name; bestCount = n; }
  }

  // SHOUTED descriptors are the norm on card networks and unpleasant in a
  // list. Title-cased only when there are no lowercase letters at all, so a
  // name that is deliberately mixed-case is left exactly as the bank sent it.
  if (best && best === best.toUpperCase() && /[a-z]/i.test(best)) {
    best = best.toLowerCase().replace(/(^|[\s/([])([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase());
  }
  return best;
}

/**
 * The merchant, when the counterparty is only the aggregator.
 *
 * A bank routing a PayPal charge writes the reference and then the merchant:
 *
 *     <long reference>/PP.nnnn.PP/. A Merchant, Ihr Einkauf bei A Merchant
 *
 * so the leading reference block is dropped and the text is cut at the first
 * comma, which is where every variant of this format stops naming the merchant
 * and starts repeating itself.
 *
 * Returns null rather than guessing when the shape is unrecognised. The caller
 * then falls back to the aggregator's own name, which groups a merchant's
 * charges together no better than before but at least does not invent a name.
 */
export function merchantBehindAggregator(description: string): string | null {
  const line = description.split("\n")[0]!;
  const afterReference = line.replace(/^[\d\s]*\/(?:[A-Z]{2}\.\d+\.[A-Z]{2}\/)?\.?\s*/, "");
  if (afterReference === line && !/^\d/.test(line)) return null;
  const merchant = afterReference.split(",")[0]!.trim();
  return merchant.length >= 2 ? merchant : null;
}

/**
 * A domain, but only when the bank actually printed one.
 *
 * NOTHING IS GUESSED HERE, and that is a decision rather than an omission. The
 * domain drives the logo, so inventing "netflix.com" from a merchant called
 * NETFLIX would work and inventing "of.com" from a merchant called OF would
 * fetch a stranger's favicon and present it as the brand. A wrong logo is a
 * small confident lie of exactly the kind this app is built not to tell, and it
 * would appear at the top of the row where it is least likely to be questioned.
 *
 * The domain is otherwise typed in once by the reader, or proposed by the
 * identifier in ./identify.ts and confirmed — a proposal, never a fact.
 */
export function domainFrom(raw: string): string | null {
  const m = raw.toLowerCase().match(
    /\b((?:[a-z0-9][a-z0-9-]*\.)+(?:com|net|org|de|co\.uk|uk|io|app|tv|fm|eu|es|fr|it|nl|pl|br|com\.br|se|dk|no|fi|ch|at|ie|ca|us|me|dev|ai|co))\b/,
  );
  if (!m) return null;
  const domain = m[1]!;
  // "apple.com/bill" → "apple.com". Paths and ports are never part of a host.
  return domain.replace(/[:/].*$/, "");
}

/**
 * The amount as originally billed, when the row says so.
 *
 * ING writes the foreign leg on a second line: `50.00 TRY, 1 TRY = 0.02600 EUR`.
 * This matters more than it looks. A subscription billed in another currency has
 * a DIFFERENT EURO AMOUNT EVERY MONTH, purely from the exchange rate — found in
 * testing as a service billed at a fixed 50.00 TRY whose euro cost ranged
 * over a factor of two. Grouped on the euro amount it is not a subscription at
 * all; grouped on the foreign amount it is an exact one.
 *
 * And it protects the price history: without this, ordinary currency movement
 * reads as a price rise, and the app would tell someone their subscription went
 * up when the only thing that moved was the euro.
 */
export function foreignAmount(description: string): { amount: number; currency: string } | null {
  const m = description.match(/([\d.,]+)\s+([A-Z]{3}),\s*1\s+\2\s*=/);
  if (!m) return null;
  const amount = Number(m[1]!.replace(/,/g, ""));
  return Number.isFinite(amount) && amount > 0 ? { amount, currency: m[2]! } : null;
}

/**
 * Is this a plausible public host, safe for the server to fetch?
 *
 * IT LIVES HERE, WITH THE OTHER PURE DOMAIN LOGIC, rather than beside the
 * fetching code — a validator that cannot be tested without opening a database
 * is a validator that will not be tested.
 *
 * THE DOMAIN IS USER INPUT AND THE SERVER IS WHAT FETCHES IT, which makes this a
 * server-side request forgery boundary: a "domain" of `localhost`,
 * `169.254.169.254` or an internal hostname would have the instance make
 * requests to things only it can reach, on behalf of whoever typed the field. A
 * self-hosted app has fewer interesting internal endpoints than a cloud one, but
 * the class of bug is identical and the check is four lines.
 *
 * IP literals are refused outright: no bank prints an IP address as a merchant,
 * so nothing legitimate is lost by requiring a name.
 */
export function isFetchableHost(domain: string): boolean {
  const host = domain.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]{1,251}[a-z0-9]$/.test(host)) return false;
  if (!host.includes(".")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  if (/(^|\.)(localhost|local|internal|intranet|test|invalid|example|onion)$/.test(host)) return false;
  // A TLD is letters. This also rejects trailing dots and ports.
  return /\.[a-z]{2,}$/.test(host);
}
