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

   STAKING AND LENDING ARE INCOME, NOT A SALE (§22 Nr. 3 EStG; Anlage SO 2025
   Zeilen 14 to 20, "Angaben zu Tätigkeiten im Zusammenhang mit Kryptowerten").
   A Reward is income at its value on the day it arrived (GLOSSARY § Reward), the
   same figure the ledger takes as that lot's cost, so a later sale and this
   income never count the same euro twice or not at all. A Reward the Source gave
   no value for, or whose currency has no rate that day, withholds the line and is
   named: a total missing one Reward is a smaller figure, not a cautious one.
   Its own exemption limit, 256 euros, is stated beside it the same way the
   private-sales limit is: the input, the limit and its condition, no verdict.
--------------------------------------------------------------------------- */

import { coinUnits, money } from "@/lib/format";
import { periodPassesOn } from "@/lib/holding-period";
import type { ConsumedLot } from "../ledger";
import type {
  DatedLimit, FormLine, FormRule, InvestmentFacts, LinePlacement, TaxDocument, TaxFacts,
} from "../types";
import { emptyBucket, inputOf, note, withhold, type Bucket } from "./investments";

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
/*
 * AND THE LIMIT FOR OTHER SERVICES: §22 Nr. 3 Satz 2 EStG, read on
 * gesetze-im-internet.de in December 2026 (no version date on the page): such
 * income is "nicht einkommensteuerpflichtig, wenn sie weniger als 256 Euro im
 * Kalenderjahr betragen haben". The years the figure has stood were not read, so
 * it is declared for the same years as the private-sales limit and no earlier.
 */
export const GERMAN_LIMITS: DatedLimit[] = [
  { key: "private-sales-freigrenze", year: 2024, amount: 1000, authority: "§23 Abs. 3 Satz 5 EStG" },
  { key: "private-sales-freigrenze", year: 2025, amount: 1000, authority: "§23 Abs. 3 Satz 5 EStG" },
  { key: "private-sales-freigrenze", year: 2026, amount: 1000, authority: "§23 Abs. 3 Satz 5 EStG" },
  { key: "other-services-freigrenze", year: 2024, amount: 256, authority: "§22 Nr. 3 Satz 2 EStG" },
  { key: "other-services-freigrenze", year: 2025, amount: 256, authority: "§22 Nr. 3 Satz 2 EStG" },
  { key: "other-services-freigrenze", year: 2026, amount: 256, authority: "§22 Nr. 3 Satz 2 EStG" },
];

export function freigrenzeFor(
  year: number, key: "private-sales-freigrenze" | "other-services-freigrenze" = "private-sales-freigrenze",
): { amount: number; authority: string } | null {
  const l = GERMAN_LIMITS.find((x) => x.key === key && x.year === year);
  return l ? { amount: l.amount, authority: l.authority } : null;
}

const KEYS = {
  proceeds: "so-crypto-proceeds",
  cost: "so-crypto-cost",
  gain: "so-crypto-gain",
  rewards: "so-crypto-rewards",
};

const eur = (n: number) => money(n, "EUR", { decimals: true });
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
    if (!b) { b = emptyBucket(); buckets.set(key, b); }
    return b;
  };
  const all = [KEYS.proceeds, KEYS.cost, KEYS.gain];
  /** A sale that stops all three lines, about its coin. */
  const refuse = (coin: string, text: string, fix?: string) => {
    for (const k of all) {
      withhold(bucket(k), { about: { kind: "coin", id: coin, name: coin }, text, ...(fix ? { fix: { kind: "text", label: fix } } : {}) });
    }
  };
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
      refuse(coin, `${where}: the sale on ${d.date} is of more units than the lots on record in this wallet, so when the rest were bought is not known.`,
        "Import the history that holds the earlier purchases");
      continue;
    }
    if (d.proceeds === null) { refuse(coin, `${where}: the sale on ${d.date} has no exchange rate to euros for that day.`); continue; }

    const outside: ConsumedLot[] = [];
    let refused = false;
    const segments: Array<{ lot: ConsumedLot; proceeds: number; cost: number }> = [];
    for (const lot of d.consumed) {
      if (!inPrivateSalePeriod(lot.acquired, d.date)) { outside.push(lot); continue; }
      if (lot.unitCost === null) {
        refuse(coin, `${where}: the sale on ${d.date} used units whose cost is not known (${lot.unknownCost ?? "no cost on record"}).`,
          "Import the account the coins came from");
        refused = true;
        break;
      }
      segments.push({ lot, proceeds: d.proceeds * (lot.quantity / d.quantity), cost: lot.quantity * lot.unitCost });
    }
    if (refused) continue;

    for (const o of outside) {
      note(bucket(KEYS.gain), `${where}, sold ${d.date}: ${coinUnits(o.quantity)} units bought ${o.acquired} were held over a year and are left out.`, "§23 Abs. 1 Nr. 2 EStG");
    }
    for (const s of segments) {
      const label = `${coin}, ${coinUnits(s.lot.quantity)} units bought ${s.lot.acquired}, sold ${d.date}, ${a.name}`;
      bucket(KEYS.proceeds).items.push({ label, amount: s.proceeds, account: a });
      bucket(KEYS.cost).items.push({ label, amount: s.cost, account: a });
      bucket(KEYS.gain).items.push({ label, amount: s.proceeds - s.cost, account: a });
    }
  }

  for (const k of all) {
    const b = buckets.get(k);
    if (!b || !b.items.length) continue;
    note(b, "Each wallet is matched first in, first out, on its own.", "BMF letter of 06.03.2025");
    note(b, "Coins moved between your own wallets keep their purchase date and cost.");
  }
  const g = buckets.get(KEYS.gain);
  if (g && g.items.length && !g.problems.size) {
    note(g, "Fees are already inside these figures: in the cost of a purchase and off the proceeds of a sale. Zeile 50 stays empty.");
    const total = g.items.reduce((s, i) => s + i.amount * i.account.share.share, 0);
    const limit = freigrenzeFor(facts.year);
    if (!limit) {
      note(g, `No exemption limit (Freigrenze) is declared for ${facts.year}, so this gain is compared with none.`);
    } else {
      /* THE INPUT, THE LIMIT AND ITS CONDITION, NEVER THE CONCLUSION (ADR-0036). The
         limit is on the person's TOTAL gain from every private sale of the year,
         including sales Khipu does not see (a property), so "tax-free" here was a
         statement about a liability on a total Khipu does not have. */
      note(g, `Total ${eur(total)}, ${total < limit.amount ? "below" : "at or above"} the ${facts.year} exemption limit (Freigrenze) of ${eur(limit.amount)}.`, limit.authority);
      note(g, "The limit is on your gain from every private sale of the year, including any Khipu does not see.");
      note(g, "It is a Freigrenze: once the total reaches it, the whole total counts, not only the part above it.");
    }
  }
  rewardIncome(inv, facts, bucket(KEYS.rewards));
  if (!buckets.get(KEYS.rewards)!.items.length && !buckets.get(KEYS.rewards)!.problems.size) buckets.delete(KEYS.rewards);
  return buckets;
}

/** Every Reward received in the year, at its value on arrival, or the Reward that could not be valued, named. */
function rewardIncome(inv: InvestmentFacts, facts: TaxFacts, b: Bucket): void {
  type Row = { coin: string; month: string; account: Bucket["items"][number]["account"]; quantity: number; value: number; count: number };
  const rows = new Map<string, Row>();
  for (const r of inv.rewards) {
    if (r.date < facts.from || r.date > facts.to) continue;
    const a = inv.accounts.get(r.accountId);
    if (!a) continue;
    const coin = coinName(r.securityId);
    if (r.value === null) {
      withhold(b, {
        about: { kind: "coin", id: coin, name: coin },
        text: `${coin} reward of ${coinUnits(r.quantity)} units on ${r.date} in ${a.name}: ${r.gap ?? "no value on record"}.`,
        group: "Rewards with no value on the day",
      });
      continue;
    }
    /* ONE ROW PER COIN, MONTH AND WALLET, with a count. Staking pays daily, and a
       row per reward was hundreds of lines of a few cents each. */
    const month = r.date.slice(0, 7);
    const key = `${coin}|${month}|${a.id}`;
    const row = rows.get(key);
    if (row) { row.quantity += r.quantity; row.value += r.value; row.count += 1; }
    else rows.set(key, { coin, month, account: a, quantity: r.quantity, value: r.value, count: 1 });
  }
  for (const r of [...rows.values()].sort((x, y) => x.month.localeCompare(y.month) || x.coin.localeCompare(y.coin))) {
    const what = r.count === 1 ? "1 reward" : `${r.count} rewards`;
    b.items.push({ label: `${r.coin}, ${r.month}, ${r.account.name}: ${what}, ${coinUnits(r.quantity)} units`, amount: r.value, account: r.account });
  }
  if (!b.items.length || b.problems.size) return;
  note(b, "Each reward counts at its market value on the day it arrived.");
  note(b, "That value is also the cost of those coins when they are sold.");
  note(b, "With this line filled, Zeile 14 (any income from staking or lending) is 1 = Ja.");
  note(b, "A platform fee is not separated here. If it was booked apart, it goes in Zeile 19.");
  const total = b.items.reduce((s, i) => s + i.amount * i.account.share.share, 0);
  const limit = freigrenzeFor(facts.year, "other-services-freigrenze");
  if (!limit) {
    note(b, `No exemption limit (Freigrenze) is declared for ${facts.year}, so this income is compared with none.`);
    return;
  }
  /* THE INPUT, THE LIMIT AND ITS CONDITION (ADR-0036). The limit is on the year's
     income from every service under §22 Nr. 3 less its costs, including any Khipu
     does not see (letting out a car, a one-off service), so no verdict is drawn. */
  note(b, `Total ${eur(total)}, ${total < limit.amount ? "below" : "at or above"} the ${facts.year} exemption limit (Freigrenze) of ${eur(limit.amount)}.`, limit.authority);
  note(b, "The limit is on your income from every such service in the year, less its costs, including any Khipu does not see.");
  note(b, "It is a Freigrenze: once the total reaches it, the whole total counts.");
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
  { key: KEYS.rewards, form: "SO", plain: "Income from staking and lending crypto",
    explanation: "The value of coins you received as staking or lending rewards, in euros on the day each arrived. The workings compare it with the exemption limit for such income.",
    kind: "crypto-income", rule: rule("§22 Nr. 3 EStG", KEYS.rewards), rounding: "down" },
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
    [KEYS.rewards]: { line: 15, official: "Einnahmen im Zusammenhang mit Kryptowerten" },
    [KEYS.proceeds]: { line: 48, official: "Veräußerungspreis oder an dessen Stelle tretender Wert (z. B. gemeiner Wert)" },
    [KEYS.cost]: { line: 49, official: "Anschaffungskosten oder an deren Stelle tretender Wert (z. B. Teilwert, gemeiner Wert)" },
    [KEYS.gain]: { line: 58, official: "Zurechnung der Beträge aus den Zeilen 51 und 57" },
  },
};

export const CRYPTO_DOCUMENTS: Record<string, TaxDocument[]> = {
  "crypto-income": [
    { key: "crypto-rewards", label: "Your platform's record of every reward, with its value on the day it arrived",
      why: "It shows each reward's date and value, which is both the income and the cost of those coins when they are sold." },
  ],
  "crypto-sales": [
    { key: "crypto-history", label: "Your transaction history from every exchange and wallet you used",
      why: "It proves each sale's date, proceeds and cost; exchanges report proceeds to the tax office from 2026 and never your cost." },
    { key: "crypto-values", label: "The market value at the moment of each purchase and sale, for swaps and gifts",
      why: "The BMF letter of 06.03.2025 asks for it where no euro price was paid." },
  ],
};
