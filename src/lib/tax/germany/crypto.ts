/* ---------------------------------------------------------------------------
   ANLAGE SO FOR CRYPTO'S PRIVATE SALES (#49, ADR-0036). Pure over
   `InvestmentFacts.cryptoLedger`, the pack's own FIFO ledger per account (wallet).

   THE RULE. A coin sold no more than one year after it was bought is a
   `privates Veräußerungsgeschäft` (§23 Abs. 1 Nr. 2 EStG); one held longer is
   outside income tax altogether, which is the opposite of how the same pack treats
   a share (flat tax however long it was held). FIFO per wallet is the BMF
   letter of 06.03.2025's simplification, and the ledger already applies it.

   THE BOUNDARY IS THE END OF THE ANNIVERSARY DAY, from `lib/holding-period.ts`
   and not a second implementation (§§187, 188 BGB: the day of purchase does not
   count, the period ends with the corresponding day). A sale on the anniversary
   is inside; the day after is outside.

   A SALE IS JUDGED LOT BY LOT. One sale can consume a coin bought last month and
   one bought three years ago; only the first is a private sale, and the proceeds
   split by units. A lot whose cost is unknown is refused only when it falls
   INSIDE the period: if it is past its anniversary the sale is outside income
   tax whatever it cost, so refusing it would withhold a line over a figure the
   line never uses. An arrival with no paired departure dates from the day it
   arrived, and a coin that arrived more than a year before the sale was held
   longer than that however much longer it was really held, so the same reading
   holds for it.

   FEES ARE NOT SEPARATED: the crypto Sources book cost gross of the fee and
   proceeds net of it, so the gain is right and Werbungskosten (Zeile 50) is left
   empty, said in the workings. The Freigrenze is a limit and not an allowance:
   at or above it the WHOLE gain is taxed (§23 Abs. 3 Satz 5 EStG), so the line
   states the gain either way and says which side of the limit it is on.

   NOT HERE: staking and lending income (§22 Nr. 3 EStG, Zeilen 14 to 20), which
   is income at receipt and not a sale.
--------------------------------------------------------------------------- */

import { periodPassesOn } from "@/lib/holding-period";
import type { ConsumedLot } from "../ledger";
import type {
  DatedLimit, FormLine, FormRule, InvestmentFacts, LinePlacement, TaxDocument, TaxFacts,
} from "../types";
import { inputOf, type Bucket } from "./investments";

/** §23 Abs. 1 Nr. 2 EStG: "nicht mehr als ein Jahr". Read by `GERMANY.cryptoHoldingPeriod` too. */
export const GERMAN_CRYPTO_PERIOD_YEARS = 1;

/**
 * Whether a coin bought on `acquired` and sold on `soldOn` is inside the period.
 * The day it passes is the first day OUTSIDE it, so the anniversary is inside.
 */
export function inPrivateSalePeriod(acquired: string, soldOn: string): boolean {
  const passes = periodPassesOn(acquired, GERMAN_CRYPTO_PERIOD_YEARS);
  return passes === undefined ? true : soldOn < passes;
}

/**
 * The exemption limit for private sales, as a dated figure. 1,000 euros is
 * §23 Abs. 3 Satz 5 EStG as read on gesetze-im-internet.de on 6 December 2026
 * (the page carries no version date and defers the year it starts applying to
 * §52 Abs. 31, which was NOT read). Earlier years had a lower figure that this
 * pack does not declare, so no earlier year has one, and a line for such a year
 * says so instead of comparing against today's.
 */
export const GERMAN_LIMITS: DatedLimit[] = [
  { key: "private-sales-freigrenze", year: 2024, amount: 1000, authority: "§23 Abs. 3 Satz 5 EStG" },
  { key: "private-sales-freigrenze", year: 2025, amount: 1000, authority: "§23 Abs. 3 Satz 5 EStG" },
  { key: "private-sales-freigrenze", year: 2026, amount: 1000, authority: "§23 Abs. 3 Satz 5 EStG" },
];

export function freigrenzeFor(year: number): { amount: number; authority: string } | null {
  const l = GERMAN_LIMITS.find((x) => x.key === "private-sales-freigrenze" && x.year === year);
  return l ? { amount: l.amount, authority: l.authority } : null;
}

const KEYS = {
  proceeds: "so-crypto-proceeds",
  cost: "so-crypto-cost",
  gain: "so-crypto-gain",
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const eur = (n: number) => round2(n).toFixed(2);
const coinName = (id: string) => id.replace(/^coin:/, "");

const memo = new WeakMap<InvestmentFacts, Map<number, Map<string, Bucket>>>();

function analysis(inv: InvestmentFacts, facts: TaxFacts): Map<string, Bucket> {
  let byYear = memo.get(inv);
  if (!byYear) { byYear = new Map(); memo.set(inv, byYear); }
  let a = byYear.get(facts.year);
  if (!a) { a = analyse(inv, facts); byYear.set(facts.year, a); }
  return a;
}

function analyse(inv: InvestmentFacts, facts: TaxFacts): Map<string, Bucket> {
  const buckets = new Map<string, Bucket>();
  const bucket = (key: string) => {
    let b = buckets.get(key);
    if (!b) { b = { items: [], problems: new Set(), needs: new Map(), notes: new Set() }; buckets.set(key, b); }
    return b;
  };
  const all = [KEYS.proceeds, KEYS.cost, KEYS.gain];
  const refuse = (why: string) => { for (const k of all) bucket(k).problems.add(why); };
  const ledger = inv.cryptoLedger;
  if (!ledger) return buckets;

  for (const d of ledger.disposals) {
    if (d.date < facts.from || d.date > facts.to) continue;
    const a = inv.accounts.get(d.accountId);
    if (!a) continue;
    const coin = coinName(d.securityId);
    const where = `${coin} in ${a.name}`;

    /* UNITS NOTHING ON RECORD ACCOUNTS FOR have no acquisition date at all, so
       no one can say whether they were held a year. */
    if (d.short) {
      refuse(`${where}: the sale on ${d.date} is of more units than the lots on record in this wallet, so when the rest were bought is not known; import the history that holds them`);
      continue;
    }
    if (d.proceeds === null) { refuse(`${where}: the sale on ${d.date} could not be converted to euros on its own date`); continue; }

    const outside: ConsumedLot[] = [];
    let refused = false;
    const segments: Array<{ lot: ConsumedLot; proceeds: number; cost: number }> = [];
    for (const lot of d.consumed) {
      if (!inPrivateSalePeriod(lot.acquired, d.date)) { outside.push(lot); continue; }
      if (lot.unitCost === null) {
        refuse(`${where}: the sale on ${d.date} consumed units whose cost is not known: ${lot.unknownCost ?? "no cost on record"}; import the account they came from`);
        refused = true;
        break;
      }
      segments.push({ lot, proceeds: d.proceeds * (lot.quantity / d.quantity), cost: lot.quantity * lot.unitCost });
    }
    if (refused) continue;

    for (const o of outside) {
      bucket(KEYS.gain).notes.add(
        `${where}, sold ${d.date}: ${round2(o.quantity)} units bought ${o.acquired} were held more than a year and are outside income tax (§23 Abs. 1 Nr. 2 EStG), so they are left out`);
    }
    for (const s of segments) {
      const label = `${coin}, ${round2(s.lot.quantity)} units bought ${s.lot.acquired}, sold ${d.date}, ${a.name}`;
      bucket(KEYS.proceeds).items.push({ label, amount: s.proceeds, account: a });
      bucket(KEYS.cost).items.push({ label, amount: s.cost, account: a });
      bucket(KEYS.gain).items.push({ label, amount: s.proceeds - s.cost, account: a });
    }
  }

  for (const k of all) {
    const b = buckets.get(k);
    if (!b || !b.items.length) continue;
    b.notes.add("Each wallet is matched first-in first-out on its own (BMF letter of 06.03.2025); coins moved between your own wallets keep their purchase date and cost");
  }
  const g = buckets.get(KEYS.gain);
  if (g && g.items.length && !g.problems.size) {
    g.notes.add("Fees are inside these figures as the Source books them: in the cost for a purchase and off the proceeds for a sale, so Zeile 50 (Werbungskosten) is left empty");
    const total = g.items.reduce((s, i) => s + i.amount * i.account.share.share, 0);
    const limit = freigrenzeFor(facts.year);
    if (!limit) {
      g.notes.add(`No Freigrenze is declared for ${facts.year}, so Khipu compares this gain with no limit`);
    } else {
      /* THE INPUT, THE LIMIT AND ITS CONDITION, NEVER THE CONCLUSION (ADR-0036). The
         limit is on the person's TOTAL gain from every private sale of the year,
         including sales Khipu does not see (a property), so "tax-free" here was a
         statement about a liability on a total Khipu does not have. */
      g.notes.add(
        `This total, ${eur(total)}, is ${total < limit.amount ? "below" : "at or above"} the Freigrenze of ${limit.amount} for ${facts.year} (${limit.authority}). `
        + "The limit applies to your total gain from every private sale of the year, including any Khipu does not see: "
        + "below it the total is not taxed, and at or above it the whole total is, not only the part above it");
    }
  }
  return buckets;
}

function rule(authority: string, key: string): FormRule {
  return {
    authority,
    derive: async (facts) => inputOf(analysis(await facts.investments(), facts).get(key)),
  };
}

/* Whole euros on the 2025 form: proceeds and the gain round down, the cost up, in the filer's favour. */
const so = (key: string, plain: string, explanation: string, rounding: "down" | "up" = "down"): FormLine =>
  ({ key, form: "SO", plain, explanation, kind: "crypto-sales", rule: rule("§23 Abs. 1 Nr. 2, Abs. 3 EStG", key), rounding });

export const CRYPTO_LINES: FormLine[] = [
  so(KEYS.proceeds, "Proceeds from selling crypto held up to a year",
    "What you received for coins you sold within a year of buying them, in euros on the day of each sale."),
  so(KEYS.cost, "Cost of the crypto sold within a year",
    "What those coins cost you, fees included, in euros on the day of each purchase.", "up"),
  so(KEYS.gain, "Gain or loss on crypto sold within a year",
    "Proceeds less cost for the coins in the lines above; a loss is negative. The workings compare it with the year's exemption limit (Freigrenze)."),
];

/* Read from the official 2025 Anlage SO (BFV form 2025AnlSO131NET, September 2025,
   as hosted by buhl.de, extracted with pdftotext): the Kryptowerte block is Zeilen
   45 to 51 per sale, and Zeile 58 carries the total of the sales. The per-sale
   rows repeat on the form, so the totals here are what goes in "laut gesonderter
   Aufstellung". 2024's layout is not read, so it declares none. */
export const CRYPTO_LINE_MAPS: Record<number, Record<string, LinePlacement>> = {
  2025: {
    [KEYS.proceeds]: { line: 48, official: "Veräußerungspreis oder an dessen Stelle tretender Wert (z. B. gemeiner Wert)" },
    [KEYS.cost]: { line: 49, official: "Anschaffungskosten oder an deren Stelle tretender Wert (z. B. Teilwert, gemeiner Wert)" },
    [KEYS.gain]: { line: 58, official: "Zurechnung der Beträge aus den Zeilen 51 und 57" },
  },
};

export const CRYPTO_DOCUMENTS: Record<string, TaxDocument[]> = {
  "crypto-sales": [
    { key: "crypto-history", label: "Your transaction history from every exchange and wallet you used",
      why: "It proves each sale's date, proceeds and cost; exchanges report proceeds to the tax office from 2026 and never your cost." },
    { key: "crypto-values", label: "The market value at the moment of each purchase and sale, for swaps and gifts",
      why: "The BMF letter of 06.03.2025 asks for it where no euro price was paid." },
  ],
};
