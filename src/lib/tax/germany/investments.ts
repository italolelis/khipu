/* ---------------------------------------------------------------------------
   ANLAGE KAP AND KAP-INV, FROM THE READER'S INVESTMENTS (#47, ADR-0036).

   WHAT THESE LINES ARE FOR. Zeilen 18 to 23 and KAP-INV ask only for income that
   "nicht dem inländischen Steuerabzug unterlegen" has, which is income at a
   broker that is not a German paying agent. Income at one that is (a Source
   declaring it deducts German tax, `TaxAtSource.deductsFor`) is left out of them
   and named in their workings, never added twice: it is Zeile 7's.

   ZEILEN 7, 8 AND 37 TO 39 ARE COPIED FROM THE BANK'S TAX CERTIFICATE, AND
   KHIPU'S SUM CHECKS THEM (`FormLine.figureFrom`, #43). The certificate states
   each of them by definition and the reader holds it. They were built from the
   ledger instead, and on real data never filled: the sum waits on the loss pot
   of every earlier year with a gap, on old payments that name no security, and
   on every unclassified fund. So the reader's copy is the figure, and the sum
   below is the cross-check beside it, with its causes behind it rather than in
   front of the line. The sum follows the certificate's own definition (BMF
   16.05.2025, Rn. 26, 29, 34): the income after the bank's loss offsetting and
   before the allowance, a fund's income after its partial exemption (§20
   InvStG), a share loss offsetting only share gains, and a loss nothing offset
   carried to the next year at the same bank (§43a Abs. 3 Satz 3 EStG) unless a
   loss certificate was asked for, which is the one fact Khipu does not hold and
   says so. The tax the bank took (Zeilen 37 to 39) has no sum while the Source
   reports it as one lump per payment.

   Sources for every line and number: docs/research/tax-germany-research.md
   § Anlage KAP, § Anlage KAP-INV.

   WHICH KAP LINE. The official guidance puts income "bei ausländischen
   Kreditinstituten" in Zeile 19, and keeps Zeile 18 for domestic income no
   German paying agent touched (a private loan, its own example), which no Source
   gives Khipu; so every figure here is Zeile 19's, and Zeile 18 is not built.
   Dividends of German companies are the exception: their tax is taken at source
   by the German paying agent whichever broker holds them, so they are left out
   and named.

   A FUND IS A TAX CLASSIFICATION, NEVER A GUESS. KAP-INV splits everything by the
   fund's type, which decides its partial exemption; nothing a broker exports
   says it, so a fund with no confirmed classification withholds every line of
   that kind and names itself, with a model's proposal if there is one, for the
   reader to confirm in one action (ADR-0031). Whether a thing is a fund at all
   may come from the Source's asset class, which is the Source saying so.

   AMOUNTS AS THE FORM TAKES THEM: KAP-INV before partial exemption and including
   foreign tax ("vor Teilfreistellung und einschließlich des ausländischen
   Steuerabzugs"), and every figure at the reader's Ownership share of the
   account it came from.

   NO ARITHMETIC IN THE RULES THAT A TEST CANNOT SEE: the per-year analysis is
   one pure pass over `InvestmentFacts`, memoised per facts object, and every
   line reads its own bucket.
--------------------------------------------------------------------------- */

import { coinUnits, money } from "@/lib/format";
import { round2 } from "@/lib/utils";
import { lotsHeldAt, type TaxDisposal } from "../ledger";
import { shareWorking } from "../share";
import type {
  CauseFix, ClassificationValue, DatedRate, FormInput, FormLine, FormNeed, FormRule, InvestmentFacts,
  LinePlacement, TaxAccountFacts, TaxDocument, TaxFacts, TaxSecurityFacts, WithheldCause,
} from "../types";
import { deemedReceived, monthFactor, vorabpauschalePerUnit } from "./vorabpauschale";

const HOME = "DE";
/* EVERY AMOUNT WITH ITS CURRENCY, through the house formatter: "EUR: 0.04" and a
   bare "256" were what the reader saw before. */
const eur = (n: number) => money(n, "EUR", { decimals: true });

/* -------------------------------- inputs -------------------------------- */

/**
 * The Basiszins each year's Vorabpauschale is computed from, as published by the
 * BMF each January. 2021's value rests on secondary sources (the BMF letter's
 * date is confirmed, its figure is not) and only its sign matters: a negative
 * Basiszins means no Vorabpauschale at all, as the 2022 letter and the official
 * Anleitungen say.
 */
export const GERMAN_BASISZINS: DatedRate[] = [
  { key: "basiszins", year: 2018, pct: 0.87, authority: "§18 Abs. 4 InvStG; BMF 04.01.2018" },
  { key: "basiszins", year: 2019, pct: 0.52, authority: "§18 Abs. 4 InvStG; BMF 09.01.2019, BStBl I S. 58" },
  { key: "basiszins", year: 2020, pct: 0.07, authority: "§18 Abs. 4 InvStG; BMF 29.01.2020, BStBl I S. 218" },
  { key: "basiszins", year: 2021, pct: -0.45, authority: "§18 Abs. 4 InvStG; BMF 06.01.2021, BStBl I S. 56" },
  { key: "basiszins", year: 2022, pct: -0.05, authority: "§18 Abs. 4 InvStG; BMF 07.01.2022" },
  { key: "basiszins", year: 2023, pct: 2.55, authority: "§18 Abs. 4 InvStG; BMF 04.01.2023, BStBl I S. 178" },
  { key: "basiszins", year: 2024, pct: 2.29, authority: "§18 Abs. 4 InvStG; BMF 05.01.2024, BStBl I S. 154" },
  { key: "basiszins", year: 2025, pct: 2.53, authority: "§18 Abs. 4 InvStG; BMF 10.01.2025" },
  { key: "basiszins", year: 2026, pct: 3.2, authority: "§18 Abs. 4 InvStG; BMF 13.01.2026" },
];

type FundType = "EQUITY_FUND" | "MIXED_FUND" | "REAL_ESTATE_FUND" | "FOREIGN_REAL_ESTATE_FUND" | "OTHER_FUND";

/**
 * The values a German Tax classification takes: the five fund types of §2
 * InvStG, and the two things that are not a fund. A SHARE IS ITS OWN VALUE
 * because Anlage KAP keeps share gains and losses apart (§20 Abs. 6 Satz 4 EStG),
 * and a Source with no asset class (a CSV export) leaves nothing else to tell a
 * share from a bond by.
 */
export const GERMAN_CLASSIFICATIONS: ClassificationValue[] = [
  { value: "EQUITY_FUND", label: "Equity fund (Aktienfonds, §2 Abs. 6 InvStG)", fund: true },
  { value: "MIXED_FUND", label: "Mixed fund (Mischfonds, §2 Abs. 7 InvStG)", fund: true },
  { value: "REAL_ESTATE_FUND", label: "Real estate fund (Immobilienfonds, §2 Abs. 9 Satz 1 InvStG)", fund: true },
  { value: "FOREIGN_REAL_ESTATE_FUND", label: "Foreign real estate fund (Auslands-Immobilienfonds, §2 Abs. 9 Satz 2 InvStG)", fund: true },
  { value: "OTHER_FUND", label: "Other fund (sonstiger Investmentfonds)", fund: true },
  { value: "SHARE", label: "A company's share (Aktie), not a fund", fund: false },
  { value: "NOT_A_FUND", label: "Neither a fund nor a share, such as a bond", fund: false },
];

/**
 * The same values, as a model is told them before it reads a fund's documents
 * (`researchClassifications`, ADR-0031). Each is defined by the statute's test,
 * the equity or real-estate quota in the fund's own terms, because a fund's name
 * or index is not evidence of either. Moved here from the AI task, which carried
 * Germany's statute and its own copy of these values.
 */
export const GERMAN_CLASSIFICATION_BRIEF = `The classification is for the German Investment Tax Act (InvStG). Return exactly one value per ISIN:
- EQUITY_FUND: an investment fund whose terms commit it to hold more than 50% of its assets in equities continuously (Aktienfonds, §2 Abs. 6 InvStG).
- MIXED_FUND: an investment fund whose terms commit it to at least 25% in equities continuously (Mischfonds, §2 Abs. 7 InvStG).
- REAL_ESTATE_FUND: more than 50% in real estate under its terms, investing mainly in Germany (Immobilienfonds, §2 Abs. 9 Satz 1).
- FOREIGN_REAL_ESTATE_FUND: more than 50% in foreign real estate under its terms (Auslands-Immobilienfonds, §2 Abs. 9 Satz 2).
- OTHER_FUND: an investment fund that is none of the above, such as a bond fund.
- SHARE: a share in a company (an Aktie), including a REIT's share, that is not an investment fund.
- NOT_A_FUND: a bond, or anything else that is neither an investment fund nor a share.

Decide from the fund's terms, prospectus, KID or factsheet, or the issuer's tax information. An index name alone is not evidence of an equity quota.`;

/**
 * What a Source's asset class proposes (`FormsPack.classificationFromAssetClass`).
 * A PROPOSAL, NEVER A FACT: an equity fund under §2 Abs. 6 InvStG is one whose
 * terms commit it to more than 50% in equities, which a broker's "equity-etf"
 * suggests and does not prove, and a bond ETF is a fund with no equity quota at
 * all. A REIT ETF, a mixed or a plain "fund" says nothing about the quota either
 * way, so it proposes nothing and the reader or a model reads the documents.
 */
export const GERMAN_CLASSIFICATION_FROM_ASSET_CLASS: Record<string, string> = {
  stock: "SHARE",
  "equity-etf": "EQUITY_FUND",
  "bond-etf": "OTHER_FUND",
  bond: "NOT_A_FUND",
};

const FUND_TYPES: Array<{ type: FundType; slug: string; plain: string; offset: number; official: string }> = [
  { type: "EQUITY_FUND", slug: "equity", plain: "equity funds", offset: 0, official: "Aktienfonds i. S. d. § 2 Abs. 6 InvStG (vor Teilfreistellung)" },
  { type: "MIXED_FUND", slug: "mixed", plain: "mixed funds", offset: 1, official: "Mischfonds i. S. d. § 2 Abs. 7 InvStG (vor Teilfreistellung)" },
  { type: "REAL_ESTATE_FUND", slug: "real-estate", plain: "real estate funds", offset: 2, official: "Immobilienfonds i. S. d. § 2 Abs. 9 Satz 1 InvStG (vor Teilfreistellung und ohne Beträge laut der folgenden Zeile)" },
  { type: "FOREIGN_REAL_ESTATE_FUND", slug: "foreign-real-estate", plain: "foreign real estate funds", offset: 3, official: "Auslands-Immobilienfonds i. S. d. § 2 Abs. 9 Satz 2 InvStG (vor Teilfreistellung)" },
  { type: "OTHER_FUND", slug: "other", plain: "other funds", offset: 4, official: "sonstigen Investmentfonds" },
];

/** A Source's asset class that says the thing is a fund (`lib/assets.ts`'s vocabulary), and one that says it is not. */
const FUND_CLASSES = new Set(["etf", "equity-etf", "bond-etf", "reit-etf", "mixed", "fund"]);
const NOT_FUND_CLASSES = new Set(["stock", "bond"]);

type What =
  | { fund: true; type: FundType | null }
  | { fund: false; share: boolean | null }
  | { fund: null };

/** What a security is for these forms, from the confirmed classification first and the Source's asset class after. */
export function germanKindOf(s: TaxSecurityFacts | undefined): What {
  if (!s) return { fund: null };
  const c = s.classification?.value;
  if (c === "SHARE") return { fund: false, share: true };
  if (c === "NOT_A_FUND") return { fund: false, share: false };
  if (c && FUND_TYPES.some((f) => f.type === c)) return { fund: true, type: c as FundType };
  if (s.assetClass && FUND_CLASSES.has(s.assetClass)) return { fund: true, type: null };
  if (s.assetClass && NOT_FUND_CLASSES.has(s.assetClass)) return { fund: false, share: s.assetClass === "stock" };
  return { fund: null };
}

/* ------------------------------- analysis ------------------------------- */

export type Item = { label: string; amount: number; account: TaxAccountFacts };
/** What one line is summed from, what stops it (a cause per thing, keyed by its sentence so it is said once), and its notes. */
export type Bucket = {
  items: Item[]; problems: Map<string, WithheldCause>; needs: Map<string, FormNeed>;
  /** Short notes, one idea each, said once. Their statutes go in `cites`, shown under Authority. */
  notes: Set<string>;
  cites: Set<string>;
};

export const emptyBucket = (): Bucket => ({ items: [], problems: new Map(), needs: new Map(), notes: new Set(), cites: new Set() });

/**
 * A note in the workings, and the statute it rests on kept apart from it. The
 * owner read five paragraphs with a citation in each; a bullet says one thing and
 * the line's Authority lists what it rests on.
 */
export const note = (b: Pick<Bucket, "notes" | "cites">, text: string, ...cites: string[]): void => {
  b.notes.add(text);
  for (const c of cites) b.cites.add(c);
};

/** Record a cause once. */
export const withhold = (b: { problems: Map<string, WithheldCause> }, c: WithheldCause): void => { b.problems.set(c.text, c); };

/* THE CAUSES THESE LINES SHARE, so the same thing to do reads the same on every line and collapses into one entry. */
const CLASSIFY: CauseFix = { kind: "need", need: "tax-classification", label: "Choose what each security is" };
const asAccount = (a: TaxAccountFacts) => ({ kind: "account" as const, id: a.id, name: a.name });
const asSecurity = (s: TaxSecurityFacts | undefined, id: string) => ({ kind: "security" as const, id, name: s?.name ?? id });
const noRate = (accountName: string, date: string): WithheldCause => ({
  about: { kind: "payment", id: null, name: `${accountName}, ${date}` },
  text: `A payment to ${accountName} on ${date} has no exchange rate for that day.`, group: "No exchange rate on the day",
});
/** A classification the reader can give, and the cause that asks for it. */
function needsType(s: TaxSecurityFacts | undefined, id: string, why: string): { cause: WithheldCause; need: FormNeed } {
  return {
    cause: { about: asSecurity(s, id), text: `${s?.name ?? id} ${why}.`, group: "No confirmed type", fix: CLASSIFY },
    need: {
      kind: "tax-classification", securityId: id, name: s?.name ?? id, isin: s?.isin ?? null, proposal: s?.proposal ?? null,
      choices: GERMAN_CLASSIFICATIONS,
    },
  };
}
/** A payment the Source recorded without its security: nothing to classify, so it is named as a payment. */
const noSecurity = (accountName: string, date: string): WithheldCause => ({
  about: { kind: "payment", id: null, name: `${accountName}, ${date}` },
  text: `A dividend on ${date} in ${accountName} names no security, so whether it was a fund's is not known.`,
  group: "Payments that name no security",
  fix: { kind: "text", label: "Check the Source's export for that payment: it should name the security it was paid on" },
});

/** The document Zeilen 7, 8 and 37 to 39 are copied from: a key in `INVESTMENT_DOCUMENTS["capital-income-domestic"]`. */
const BANK_CERTIFICATE = "bank-tax-certificates";

const KEYS = {
  domesticIncome: "kap-domestic-income",
  domesticShareGains: "kap-domestic-share-gains",
  domesticTax: ["kap-domestic-capital-gains-tax", "kap-domestic-solidarity", "kap-domestic-church-tax"] as const,
  foreignIncome: "kap-foreign-income",
  shareGains: "kap-share-gains",
  otherLosses: "kap-other-losses",
  shareLosses: "kap-share-losses",
  foreignTax: "kap-foreign-tax",
  dist: (t: FundType) => `kapinv-distributions-${FUND_TYPES.find((f) => f.type === t)!.slug}`,
  vp: (t: FundType) => `kapinv-vorabpauschale-${FUND_TYPES.find((f) => f.type === t)!.slug}`,
  gain: (t: FundType) => `kapinv-gains-${FUND_TYPES.find((f) => f.type === t)!.slug}`,
};

const memo = new WeakMap<InvestmentFacts, Map<number, Promise<Map<string, Bucket>>>>();

function analysis(inv: InvestmentFacts, facts: TaxFacts): Promise<Map<string, Bucket>> {
  let byYear = memo.get(inv);
  if (!byYear) { byYear = new Map(); memo.set(inv, byYear); }
  let a = byYear.get(facts.year);
  if (!a) {
    a = Promise.all([analyse(inv, facts), domesticBuckets(inv, facts.year)]).then(([foreign, domestic]) => {
      for (const [k, b] of domestic) foreign.set(k, b);
      return foreign;
    });
    byYear.set(facts.year, a);
  }
  return a;
}

export function deducts(a: TaxAccountFacts, date: string): boolean {
  return a.taxAtSource?.deductsFor.some((d) => d.country === HOME && (!d.from || d.from <= date)) ?? false;
}

const issuerCountry = (s: TaxSecurityFacts | undefined) => s?.isin?.slice(0, 2).toUpperCase() ?? null;

async function analyse(inv: InvestmentFacts, facts: TaxFacts): Promise<Map<string, Bucket>> {
  const buckets = new Map<string, Bucket>();
  const bucket = (key: string) => {
    let b = buckets.get(key);
    if (!b) { b = emptyBucket(); buckets.set(key, b); }
    return b;
  };
  const inYear = (d: string) => d >= facts.from && d <= facts.to;
  const securityName = (id: string | null) => (id ? inv.securities.get(id)?.name ?? id : "an unnamed security");
  const covered = new Set<string>();

  /** Mark every line a not-yet-classified security could belong to, and say what fills it. */
  const unclassified = (keys: string[], s: TaxSecurityFacts | undefined, id: string, why = "has no confirmed type, so the line its income belongs on is not known") => {
    const { cause, need } = needsType(s, id, why);
    for (const k of keys) {
      const b = bucket(k);
      withhold(b, cause);
      b.needs.set(`class:${id}`, need);
    }
  };
  const allOf = (kind: "dist" | "vp" | "gain") => FUND_TYPES.map((f) => KEYS[kind](f.type));
  /** An account the forms cannot read: says nothing about tax, or could not be converted. */
  const declared = (a: TaxAccountFacts, keys: string[]): boolean => {
    if (a.taxAtSource) return true;
    for (const k of keys) {
      withhold(bucket(k), {
        about: asAccount(a), text: `${a.name}'s Source does not say whether it deducts German tax or records payments gross.`,
        group: "Source says nothing about tax",
      });
    }
    return false;
  };

  /* PAYMENTS: dividends, fund distributions and interest, with the tax taken from them. */
  for (const p of inv.payments) {
    if (!inYear(p.date)) continue;
    const a = inv.accounts.get(p.accountId);
    if (!a) continue;
    if (deducts(a, p.date)) { covered.add(a.name); continue; }
    const s = p.securityId ? inv.securities.get(p.securityId) : undefined;
    const what: What = p.kind === "interest" ? { fund: false, share: false } : germanKindOf(s);

    if (p.kind === "dividend" && !what.fund && issuerCountry(s) === HOME) {
      note(bucket(KEYS.foreignIncome), "Dividends of German companies are left out. A German paying agent taxes them at source, whichever broker holds them.");
      continue;
    }
    if (what.fund === null) {
      if (p.securityId === null) {
        for (const k of [KEYS.foreignIncome, ...allOf("dist")]) withhold(bucket(k), noSecurity(a.name, p.date));
        continue;
      }
      unclassified([KEYS.foreignIncome, ...allOf("dist")], s, p.securityId);
      continue;
    }
    const target = what.fund
      ? (what.type ? KEYS.dist(what.type) : null)
      : KEYS.foreignIncome;
    if (target === null) { unclassified(allOf("dist"), s, p.securityId!); continue; }
    if (!declared(a, [target, KEYS.foreignTax])) continue;
    const label = p.kind === "interest" ? `Interest, ${a.name}` : `${securityName(p.securityId)}, ${a.name}`;

    if (a.taxAtSource!.payments === "net") {
      const why = netPayments(a);
      withhold(bucket(target), why);
      if (p.kind === "dividend") withhold(bucket(KEYS.foreignTax), why);
      continue;
    }
    if (p.amount === null) {
      withhold(bucket(target), noRate(a.name, p.date));
      continue;
    }
    bucket(target).items.push({ label, amount: p.amount, account: a });

    /* FOREIGN TAX, credited at most 25% of the payment it was taken from (§32d Abs. 5 EStG). */
    if (!p.taxes.length) continue;
    if (a.taxAtSource!.breakdown === "lump") {
      withhold(bucket(KEYS.foreignTax), {
        about: asAccount(a), text: `${a.name} reports its tax as one figure per payment, so the foreign part is not known.`,
        group: "Tax reported as one lump",
        fix: { kind: "override", label: "Copy the foreign tax from the broker's annual statement as your own figure" },
      });
      continue;
    }
    let foreign = 0;
    for (const t of p.taxes) {
      const country = t.country ?? issuerCountry(s);
      if (country === HOME) continue;
      if (t.amount === null) { withhold(bucket(KEYS.foreignTax), noRate(a.name, p.date)); continue; }
      if (country === null) {
        withhold(bucket(KEYS.foreignTax), {
          about: { kind: "payment", id: null, name: `${a.name}, ${p.date}` },
          text: `Tax taken in ${a.name} on ${p.date} names no country.`, group: "Tax that names no country",
        });
        continue;
      }
      foreign += t.amount;
    }
    if (foreign <= 0) continue;
    const cap = 0.25 * p.amount;
    const creditable = Math.min(foreign, Math.max(cap, 0));
    if (creditable < foreign) {
      note(bucket(KEYS.foreignTax), "Foreign tax above 25% of a payment is not credited.", "§32d Abs. 5 EStG");
      note(bucket(KEYS.foreignTax), "The part above it may be reclaimable in the paying country.");
    }
    bucket(KEYS.foreignTax).items.push({ label, amount: creditable, account: a });
  }

  for (const t of inv.strayTaxes) {
    if (!inYear(t.date)) continue;
    const a = inv.accounts.get(t.accountId);
    if (!a || deducts(a, t.date)) continue;
    withhold(bucket(KEYS.foreignTax), {
      about: { kind: "payment", id: null, name: `${a.name}, ${t.date}` },
      text: `A tax in ${a.name} on ${t.date} ("${t.description}") is tied to no payment.`, group: "Tax tied to no payment",
    });
  }

  const ledger = inv.ledger;
  if (ledger) {
    /* DISPOSALS. A fund's gain is reduced by every Vorabpauschale its units bore
       while held (§19 Abs. 1 Satz 3 InvStG), lot by lot. */
    for (const d of ledger.disposals) {
      if (!inYear(d.date)) continue;
      const a = inv.accounts.get(d.accountId);
      if (!a) continue;
      if (deducts(a, d.date)) { covered.add(a.name); continue; }
      const s = inv.securities.get(d.securityId);
      const what = germanKindOf(s);
      if (what.fund === null) { unclassified([KEYS.shareGains, KEYS.otherLosses, KEYS.shareLosses, ...allOf("gain")], s, d.securityId); continue; }
      if (what.fund && !what.type) { unclassified(allOf("gain"), s, d.securityId); continue; }
      const keys = what.fund ? [KEYS.gain(what.type!)] : [KEYS.foreignIncome, KEYS.shareGains, KEYS.otherLosses, KEYS.shareLosses];
      if (!declared(a, keys)) continue;
      const refused = refusalOf(d, what);
      if (refused) { for (const k of keys) withhold(bucket(k), saleRefused(s, d.securityId, a, refused)); continue; }
      let gain = d.proceeds! - d.cost!;
      const label = `${s?.name ?? d.securityId}, sold ${d.date}, ${a.name}`;
      if (what.fund) {
        const vp = await vorabpauschaleBorne(inv, d);
        if ("withheld" in vp) { withhold(bucket(KEYS.gain(what.type!)), { about: asSecurity(s, d.securityId), text: `${label}: ${vp.withheld}.` }); continue; }
        if (vp.total > 0) note(bucket(KEYS.gain(what.type!)), `${label}: less ${eur(vp.total)} of Vorabpauschalen its units already bore.`, "§19 Abs. 1 Satz 3 InvStG");
        gain -= vp.total;
        bucket(KEYS.gain(what.type!)).items.push({ label, amount: gain, account: a });
        continue;
      }
      bucket(KEYS.foreignIncome).items.push({ label, amount: gain, account: a });
      if (what.share === null) {
        unclassified([KEYS.shareGains, KEYS.shareLosses, KEYS.otherLosses], s, d.securityId, "is not a fund, and whether it is a share is not known");
        continue;
      }
      if (what.share && gain > 0) bucket(KEYS.shareGains).items.push({ label, amount: gain, account: a });
      if (what.share && gain < 0) bucket(KEYS.shareLosses).items.push({ label, amount: -gain, account: a });
      if (!what.share && gain < 0) bucket(KEYS.otherLosses).items.push({ label, amount: -gain, account: a });
    }

    /* THE VORABPAUSCHALE DEEMED RECEIVED THIS YEAR is last year's, on the units
       held at its end (§18 Abs. 3 InvStG). None exists before the 2018 regime. */
    const vpYear = facts.year - 1;
    if (vpYear >= 2018) {
      const received = deemedReceived(vpYear);
      for (const lot of lotsHeldAt(ledger, vpYear)) {
        const a = inv.accounts.get(lot.accountId);
        if (!a) continue;
        if (deducts(a, received)) { covered.add(a.name); continue; }
        const s = inv.securities.get(lot.securityId);
        const what = germanKindOf(s);
        if (what.fund === false) continue;
        if (what.fund === null || !what.type) { unclassified(allOf("vp"), s, lot.securityId); continue; }
        const key = KEYS.vp(what.type);
        if (!declared(a, [key])) continue;
        const unit = await vpPerUnit(inv, lot.securityId, vpYear);
        if ("withheld" in unit) { withhold(bucket(key), { about: asSecurity(s, lot.securityId), text: `${s?.name ?? lot.securityId}: ${unit.withheld}.` }); continue; }
        if (unit.perUnit === 0) continue;
        const factor = monthFactor(lot.acquired, vpYear);
        const amount = lot.quantity * unit.perUnit * factor;
        bucket(key).items.push({ label: `${s?.name ?? lot.securityId}, ${coinUnits(lot.quantity)} units, ${a.name}`, amount, account: a });
        for (const w of unit.workings) note(bucket(key), `${s?.name ?? lot.securityId} ${vpYear}: ${w}.`, "§18 Abs. 1 InvStG");
        if (factor < 1) note(bucket(key), `${s?.name ?? lot.securityId}: units bought ${lot.acquired} bear ${round2(factor * 12)}/12 of it.`, "§18 Abs. 2 InvStG");
      }
    }
  }

  if (covered.size) {
    for (const key of allKeys()) {
      note(bucket(key), `Income at ${[...covered].sort().join(", ")} is not included. That bank deducts German tax itself, so it goes on Zeile 7.`);
    }
  }
  return buckets;
}

/** A Source that books each payment net: the gross a form asks for is not in it. */
const netPayments = (a: TaxAccountFacts): WithheldCause => ({
  about: asAccount(a), text: `${a.name} records each payment as the cash received, so the gross the form asks for is not known.`,
  group: "Payments recorded net",
  fix: { kind: "override", label: "Copy the gross from the broker's annual statement as your own figure" },
});

const saleRefused = (s: TaxSecurityFacts | undefined, id: string, a: TaxAccountFacts, why: string): WithheldCause =>
  ({ about: asSecurity(s, id), text: `${s?.name ?? id} in ${a.name}: ${why}.` });

/** Why a disposal's gain cannot be stated, or null. */
function refusalOf(d: TaxDisposal, what: What): string | null {
  if (d.refused) return d.refused;
  if (d.proceeds === null || d.cost === null) return `the sale on ${d.date} has no cost or proceeds in euros`;
  if (what.fund && d.consumed.some((l) => l.acquired < "2018-01-01")) {
    return `units bought before 2018 are old units under §56 InvStG, whose lines Khipu does not prepare`;
  }
  if (!what.fund && d.consumed.some((l) => l.acquired < "2009-01-01")) {
    return `units bought before 2009 fall outside the flat-rate regime, which Khipu does not prepare`;
  }
  return null;
}

const vpMemo = new WeakMap<InvestmentFacts, Map<string, Promise<{ perUnit: number; workings: string[] } | { withheld: string }>>>();

/** One unit's Vorabpauschale for a calendar year, or why it cannot be stated. */
function vpPerUnit(inv: InvestmentFacts, securityId: string, year: number) {
  let m = vpMemo.get(inv);
  if (!m) { m = new Map(); vpMemo.set(inv, m); }
  const key = `${securityId}|${year}`;
  let r = m.get(key);
  if (!r) { r = computeVpPerUnit(inv, securityId, year); m.set(key, r); }
  return r;
}

async function computeVpPerUnit(
  inv: InvestmentFacts, securityId: string, year: number,
): Promise<{ perUnit: number; workings: string[] } | { withheld: string }> {
  const rate = GERMAN_BASISZINS.find((r) => r.year === year);
  if (!rate) return { withheld: `no Basiszins for ${year} is declared yet` };
  if (rate.pct <= 0) return { perUnit: 0, workings: [`the Basiszins for ${year} was negative, so there is no Vorabpauschale`] };
  const closes = await inv.yearCloses(securityId, year);
  if (!closes.first || !closes.last) return { withheld: `no price in euros at the start or end of ${year} to compute its Vorabpauschale from` };

  /* Distributions per unit, from the Sources that record payments gross, one per
     payment date: the same distribution at two brokers is one distribution. */
  const perDate = new Map<string, number>();
  for (const p of inv.payments) {
    if (p.securityId !== securityId || !p.date.startsWith(`${year}-`) || perDate.has(p.date)) continue;
    const a = inv.accounts.get(p.accountId);
    if (a?.taxAtSource?.payments !== "gross" || p.amount === null) {
      return { withheld: `a ${year} distribution is not known gross, and the Vorabpauschale is reduced by it` };
    }
    const held = inv.ledger?.heldOn(p.accountId, securityId, p.date) ?? 0;
    if (held <= 0) return { withheld: `a ${year} distribution arrived with no units on record to divide it over` };
    perDate.set(p.date, p.amount / held);
  }
  const distributions = [...perDate.values()].reduce((s, n) => s + n, 0);
  const v = vorabpauschalePerUnit({
    firstPrice: closes.first.price, lastPrice: closes.last.price, distributionsPerUnit: distributions, basiszinsPct: rate.pct,
  });
  return { perUnit: v.perUnit, workings: v.workings };
}

/** The Vorabpauschalen the lots a sale consumed bore while held, at their own years. */
async function vorabpauschaleBorne(
  inv: InvestmentFacts, d: TaxDisposal,
): Promise<{ total: number } | { withheld: string }> {
  let total = 0;
  const saleYear = Number(d.date.slice(0, 4));
  for (const lot of d.consumed) {
    for (let y = Math.max(2018, Number(lot.acquired.slice(0, 4))); y < saleYear; y++) {
      const u = await vpPerUnit(inv, d.securityId, y);
      if ("withheld" in u) return { withheld: `its ${y} Vorabpauschale cannot be stated: ${u.withheld}` };
      total += lot.quantity * u.perUnit * monthFactor(lot.acquired, y);
    }
  }
  return { total };
}

/* ------------------- income a German paying agent taxed ------------------- */

/** The partial exemption of a fund's income by its type (§20 Abs. 1 to 3 InvStG); other funds have none. */
const PARTIAL_EXEMPTION: Record<FundType, { pct: number; authority: string }> = {
  EQUITY_FUND: { pct: 30, authority: "§20 Abs. 1 Satz 1 InvStG" },
  MIXED_FUND: { pct: 15, authority: "§20 Abs. 2 InvStG" },
  REAL_ESTATE_FUND: { pct: 60, authority: "§20 Abs. 3 Satz 1 InvStG" },
  FOREIGN_REAL_ESTATE_FUND: { pct: 80, authority: "§20 Abs. 3 Satz 2 InvStG" },
  OTHER_FUND: { pct: 0, authority: "§20 InvStG" },
};

/** One account's year at a German paying agent: what went into each of its two loss pots, and what stops a figure. */
type DomesticYear = {
  /** Shares: gains and losses on selling them, which only offset each other. */
  share: number;
  /** Everything else: payments, other sales, Vorabpauschalen. A loss here offsets anything. */
  other: number;
  parts: string[];
  problems: Map<string, WithheldCause>;
  needs: Map<string, FormNeed>;
};

const domesticMemo = new WeakMap<InvestmentFacts, Promise<Map<string, Map<number, DomesticYear>>>>();

/**
 * Every year's items at every account a German paying agent keeps, in one pass:
 * Zeile 7 of one year depends on every year before it at the same bank, through
 * the loss it carried, so the years are folded in order and never alone.
 */
function domesticYears(inv: InvestmentFacts): Promise<Map<string, Map<number, DomesticYear>>> {
  let m = domesticMemo.get(inv);
  if (!m) { m = collectDomestic(inv); domesticMemo.set(inv, m); }
  return m;
}

async function collectDomestic(inv: InvestmentFacts): Promise<Map<string, Map<number, DomesticYear>>> {
  const out = new Map<string, Map<number, DomesticYear>>();
  const yearOf = (accountId: string, date: string): DomesticYear => {
    let years = out.get(accountId);
    if (!years) { years = new Map(); out.set(accountId, years); }
    const y = Number(date.slice(0, 4));
    let d = years.get(y);
    if (!d) { d = { share: 0, other: 0, parts: [], problems: new Map(), needs: new Map() }; years.set(y, d); }
    return d;
  };
  const unclassified = (d: DomesticYear, s: TaxSecurityFacts | undefined, id: string, why = "has no confirmed type, so whether its income counts after a fund's partial exemption is not known") => {
    const { cause, need } = needsType(s, id, why);
    withhold(d, cause);
    d.needs.set(`class:${id}`, need);
  };
  /** A fund's amount after its partial exemption, with the step that says so. */
  const exempted = (amount: number, type: FundType, label: string, d: DomesticYear): number => {
    const tf = PARTIAL_EXEMPTION[type];
    if (tf.pct === 0) return amount;
    const after = amount * (1 - tf.pct / 100);
    d.parts.push(`${label}: ${eur(amount)} less the ${tf.pct}% partial exemption (${tf.authority}) is ${eur(after)}`);
    return after;
  };

  for (const p of inv.payments) {
    const a = inv.accounts.get(p.accountId);
    if (!a || !deducts(a, p.date)) continue;
    const d = yearOf(a.id, p.date);
    const s = p.securityId ? inv.securities.get(p.securityId) : undefined;
    const label = p.kind === "interest" ? `Interest on ${p.date}` : `${s?.name ?? p.securityId ?? "a payment"} on ${p.date}`;
    if (a.taxAtSource?.payments !== "gross") {
      withhold(d, netPayments(a));
      continue;
    }
    if (p.amount === null) { withhold(d, noRate(a.name, p.date)); continue; }
    const what: What = p.kind === "interest" ? { fund: false, share: false } : germanKindOf(s);
    if (what.fund === null && p.securityId === null) { withhold(d, noSecurity(a.name, p.date)); continue; }
    if (what.fund === null || (what.fund && !what.type)) { unclassified(d, s, p.securityId!); continue; }
    d.other += what.fund ? exempted(p.amount, what.type!, label, d) : p.amount;
    if (!what.fund) d.parts.push(`${label}: ${eur(p.amount)}`);
  }

  const ledger = inv.ledger;
  if (ledger) {
    for (const x of ledger.disposals) {
      const a = inv.accounts.get(x.accountId);
      if (!a || !deducts(a, x.date)) continue;
      const d = yearOf(a.id, x.date);
      const s = inv.securities.get(x.securityId);
      const what = germanKindOf(s);
      const label = `${s?.name ?? x.securityId}, sold ${x.date}`;
      if (what.fund === null || (what.fund && !what.type)) { unclassified(d, s, x.securityId); continue; }
      const refused = refusalOf(x, what);
      if (refused) { withhold(d, saleRefused(s, x.securityId, a, refused)); continue; }
      let gain = x.proceeds! - x.cost!;
      if (what.fund) {
        const vp = await vorabpauschaleBorne(inv, x);
        if ("withheld" in vp) { withhold(d, { about: asSecurity(s, x.securityId), text: `${label}: ${vp.withheld}.` }); continue; }
        gain -= vp.total;
        d.other += exempted(gain, what.type!, `${label}, less ${eur(vp.total)} of Vorabpauschalen borne`, d);
        continue;
      }
      if (what.share === null) { unclassified(d, s, x.securityId, "is not a fund, and whether it is a share is not known"); continue; }
      if (what.share) d.share += gain; else d.other += gain;
      d.parts.push(`${label}: ${gain >= 0 ? "gain" : "loss"} of ${eur(Math.abs(gain))}${what.share ? " (share)" : ""}`);
    }

    /* A VORABPAUSCHALE is the bank's to tax in the January it is deemed received. */
    const years = [...new Set([...ledger.heldAtYearEnd.keys()])].filter((y) => y >= 2018);
    for (const vpYear of years) {
      const received = deemedReceived(vpYear);
      for (const lot of lotsHeldAt(ledger, vpYear)) {
        const a = inv.accounts.get(lot.accountId);
        if (!a || !deducts(a, received)) continue;
        const s = inv.securities.get(lot.securityId);
        const what = germanKindOf(s);
        if (what.fund === false) continue;
        const d = yearOf(a.id, received);
        if (what.fund === null || !what.type) { unclassified(d, s, lot.securityId); continue; }
        const unit = await vpPerUnit(inv, lot.securityId, vpYear);
        if ("withheld" in unit) { withhold(d, { about: asSecurity(s, lot.securityId), text: `${s?.name ?? lot.securityId}: ${unit.withheld}.` }); continue; }
        if (unit.perUnit === 0) continue;
        const amount = lot.quantity * unit.perUnit * monthFactor(lot.acquired, vpYear);
        d.other += exempted(amount, what.type, `${s?.name ?? lot.securityId}, Vorabpauschale ${vpYear}`, d);
      }
    }
  }
  return out;
}

/**
 * Zeile 7 and 8 for one Tax year, account by account at every German paying
 * agent, folding each account's years in order through its two loss pots.
 */
async function domesticBuckets(inv: InvestmentFacts, year: number): Promise<Map<string, Bucket>> {
  const income = emptyBucket();
  const shares = emptyBucket();
  const taxes = emptyBucket();
  for (const [accountId, years] of await domesticYears(inv)) {
    const a = inv.accounts.get(accountId)!;
    const here = years.get(year);
    if (!here) continue;
    /* THE POTS, carried from the account's first year (§43a Abs. 3 Satz 2 and 3 EStG). */
    let shareCarry = 0, otherCarry = 0;
    const carried: string[] = [];
    /* AN EARLIER YEAR WITH A GAP leaves an unknown loss pot, so this year waits on
       that year's own causes. They are carried in whole, each said as that year's
       and with its own fix and needs, so the reader can fill them from here. It
       was the first problem's text behind "2020: ", which read as a security
       named after a year. */
    const earlier: Array<{ year: number; d: DomesticYear }> = [];
    for (const y of [...years.keys()].sort((x, z) => x - z)) {
      if (y > year) break;
      const d = years.get(y)!;
      if (y < year && d.problems.size) {
        earlier.push({ year: y, d });
        continue;
      }
      const share = d.share + shareCarry;
      const sharePos = Math.max(share, 0);
      const total = sharePos + d.other + otherCarry;
      const result = { z7: Math.max(total, 0), z8: total >= 0 && d.other + otherCarry >= 0 ? sharePos : null, sharePos };
      if (y < year) {
        const sc = Math.min(share, 0), oc = Math.min(total, 0);
        if (sc < 0 || oc < 0) {
          carried.push(`From ${y}: ${[sc < 0 ? `a share loss of ${eur(-sc)}` : null, oc < 0 ? `another loss of ${eur(-oc)}` : null].filter(Boolean).join(" and ")}`);
        }
        shareCarry = sc;
        otherCarry = oc;
        continue;
      }
      /* THE YEAR ITSELF. */
      if (earlier.length) {
        const ys = earlier.map((e) => e.year).join(", ");
        const carriedIn: WithheldCause = {
          about: asAccount(a),
          text: `${a.name}: the loss carried in from ${ys} is not known until ${earlier.length === 1 ? "that year's" : "those years'"} gaps are filled.`,
        };
        for (const b of [income, shares]) {
          withhold(b, carriedIn);
          for (const e of earlier) {
            for (const c of e.d.problems.values()) withhold(b, { ...c, text: `In ${e.year}: ${c.text}` });
            for (const [k, n] of e.d.needs) b.needs.set(k, n);
          }
        }
        continue;
      }
      for (const c of d.problems.values()) { withhold(income, c); withhold(shares, c); }
      for (const [k, n] of d.needs) { income.needs.set(k, n); shares.needs.set(k, n); }
      if (d.problems.size) continue;
      /* A COUNT AND TWO TOTALS, NOT EVERY ROW. One entry per payment and sale was a
         paragraph a hundred clauses long; the rows are in the account's history. */
      const n = d.parts.length;
      note(income, `${a.name}: ${n} ${n === 1 ? "payment or sale" : "payments and sales"} in the year, `
        + `${eur(d.other)} of other income and ${eur(d.share)} of share gains, funds after their partial exemption.`, "§20 InvStG");
      if (carried.length) {
        note(income, `${a.name}: losses carried in from earlier years, as the bank does. ${carried.join("; ")}.`, "§43a Abs. 3 Satz 3 EStG");
        note(income, "If you asked the bank for a loss certificate, that loss left the bank then, and this figure is higher.");
      }
      if (share < 0) {
        note(income, `${a.name}: a share loss of ${eur(-share)} offsets only share gains. It is carried to next year, not counted here.`,
          "§20 Abs. 6 Satz 4 EStG", "§43a Abs. 3 Satz 3 EStG");
      }
      if (total < 0) {
        note(income, `${a.name}: a loss of ${eur(-total)} is left after offsetting. The figure is 0 and the loss is carried to next year.`, "§43a Abs. 3 Satz 3 EStG");
      }
      income.items.push({ label: `${a.name}, after the bank's loss offsetting`, amount: result.z7, account: a });
      /* ZEILE 8 IS SHOWN FOR EVERY YEAR AT A GERMAN BANK, a zero included. It is a
         certificate line, so Khipu's sum only checks it; a line that vanished when
         that sum found no share gain hid one the certificate itself may fill. */
      if (result.z8 === null && sharePos > 0) {
        /* No fix of its own: copying the certificate is already the line's one ask. */
        withhold(shares, {
          about: asAccount(a),
          text: `${a.name}: a loss other than on shares offset part of the year, and how much of the share gain survives it is not settled here.`,
        });
      } else {
        shares.items.push({ label: `${a.name}, share gains after share losses`, amount: result.z8 ?? 0, account: a });
      }
      /* THE TAX THE BANK TOOK, which only the Source's breakdown could split by kind. */
      withhold(taxes, {
        about: asAccount(a),
        text: a.taxAtSource?.breakdown === "lump"
          ? `${a.name} reports its tax as one figure per payment, so the Kapitalertragsteuer, Solidaritätszuschlag and church tax in it are not known.`
          : `${a.name}'s tax rows do not say which were Kapitalertragsteuer, Solidaritätszuschlag or church tax.`,
        group: "Tax the bank took, not split by kind",
      });
    }
  }
  if (income.items.length) {
    note(income, "Needed on the return only for the Günstigerprüfung, a review of the tax withheld (Zeilen 4 and 5), or church tax the bank did not take (Zeile 6).");
  }
  const out = new Map<string, Bucket>([[KEYS.domesticIncome, income], [KEYS.domesticShareGains, shares]]);
  for (const k of KEYS.domesticTax) out.set(k, taxes);
  return out;
}

/* --------------------------------- lines -------------------------------- */

function allKeys(): string[] {
  return [
    KEYS.foreignIncome, KEYS.shareGains, KEYS.otherLosses, KEYS.shareLosses, KEYS.foreignTax,
    ...FUND_TYPES.flatMap((f) => [KEYS.dist(f.type), KEYS.vp(f.type), KEYS.gain(f.type)]),
  ];
}

/** A bucket as a Form input: withheld while anything in it is unknown, absent when it holds nothing. */
export function inputOf(b: Bucket | undefined): FormInput {
  if (!b || (!b.items.length && !b.problems.size)) return { kind: "absent" };
  const shares = new Map<string, FormNeed>();
  for (const i of b.items) {
    if (i.account.share.basis === "WHOLE") continue;
    shares.set(i.account.id, {
      kind: "ownership-share", accountId: i.account.id, account: i.account.name,
      share: i.account.share.share, basis: i.account.share.basis, authority: i.account.share.authority,
    });
  }
  if (b.problems.size) {
    return { kind: "withheld", causes: [...b.problems.values()], needs: [...b.needs.values(), ...shares.values()] };
  }
  const value = round2(b.items.reduce((s, i) => s + i.amount * i.account.share.share, 0));
  /* ONE PRESENTATION. The rows are the sources, each after its account's share;
     the workings are what applies to them. Listing every row as text as well was
     the same table twice. */
  const workings = [
    ...[...new Set(b.items.map((i) => shareWorking(i.account.name, i.account.share)).filter((w): w is string => w !== null))],
    ...b.notes,
  ];
  return {
    kind: "known", value, workings,
    ...(b.cites.size ? { authorities: [...b.cites] } : {}),
    sources: b.items.map((i) => ({ label: i.label, amount: round2(i.amount * i.account.share.share) })),
    ...(shares.size ? { needs: [...shares.values()] } : {}),
  };
}

function rule(authority: string, key: string): FormRule {
  return {
    authority,
    derive: async (facts) => inputOf((await analysis(await facts.investments(), facts)).get(key)),
  };
}

/* Every line here but the taxes (Zeilen 37 to 41, which the form prints with cents)
   takes whole euros: an income or a net gain rounds down, a loss entered as a
   positive amount rounds up, each in the filer's favour. */
const kap = (key: string, plain: string, explanation: string, kind: string, authority: string, rounding: "down" | "up" = "down"): FormLine =>
  ({ key, form: "KAP", plain, explanation, kind, rule: rule(authority, key), rounding });
const inv = (key: string, plain: string, explanation: string, kind: string, authority: string): FormLine =>
  ({ key, form: "KAP-INV", plain, explanation, kind, rule: rule(authority, key), rounding: "down" });


export const INVESTMENT_LINES: FormLine[] = [
  /* --- #43 certificate lines: copied from the bank's Tax certificate, checked by Khipu's sum --- */
  { ...kap(KEYS.domesticIncome, "Capital income a German bank already taxed",
    "Everything a German bank taxed for you in the year, after it offset your losses and before the allowance. Copy it from the bank's Tax certificate; Khipu's own sum checks it.",
    "capital-income-domestic", "§20 EStG; §43a Abs. 3 EStG; BMF 16.05.2025 Rn. 26"), figureFrom: BANK_CERTIFICATE },
  { ...kap(KEYS.domesticShareGains, "Of which: gains on sales of shares, at a German bank",
    "The share gains inside the figure above, after share losses at the same bank. Copy it from the bank's Tax certificate; Khipu's own sum checks it.",
    "capital-income-domestic", "§20 Abs. 2 Satz 1 Nr. 1, Abs. 6 Satz 4 EStG"), figureFrom: BANK_CERTIFICATE },
  ...([
    ["kap-domestic-capital-gains-tax", "Kapitalertragsteuer a German bank took", "§43 Abs. 1, §43a Abs. 1 EStG"],
    ["kap-domestic-solidarity", "Solidarity surcharge a German bank took", "§3 Abs. 1 Nr. 5 SolZG"],
    ["kap-domestic-church-tax", "Church tax a German bank took", "§51a Abs. 2b EStG"],
  ] as const).map(([key, plain, authority]): FormLine => ({
    key, form: "KAP", plain, kind: "capital-income-domestic",
    explanation: "Tax the bank took from the income above, which is credited against your tax. Copy it from the bank's Tax certificate.",
    rule: rule(authority, key), figureFrom: BANK_CERTIFICATE,
  })),
  /* --- end #43 certificate lines --- */
  kap(KEYS.foreignIncome, "Capital income at foreign brokers",
    "Dividends, interest and the net gain or loss on sales, at brokers that took no German tax, other than funds.",
    "capital-income-foreign", "§20 Abs. 1, 2 EStG; §32d Abs. 3 EStG"),
  kap(KEYS.shareGains, "Of which: gains on sales of shares",
    "The gains on selling shares that are inside the total above, which only share losses may offset.",
    "capital-income-foreign", "§20 Abs. 2 Satz 1 Nr. 1 EStG; §20 Abs. 6 Satz 4 EStG"),
  kap(KEYS.otherLosses, "Of which: losses other than on shares",
    "Losses inside the total above that did not come from selling shares, entered as a positive amount.",
    "capital-income-foreign", "§20 Abs. 6 EStG", "up"),
  kap(KEYS.shareLosses, "Of which: losses on sales of shares",
    "Losses on selling shares inside the total above, entered as a positive amount; they offset only share gains.",
    "capital-income-foreign", "§20 Abs. 6 Satz 4 EStG", "up"),
  { ...kap(KEYS.foreignTax, "Foreign tax to credit",
    "Tax a foreign country took from dividends paid to you, up to 25% of each payment, which your German tax is reduced by.",
    "foreign-tax", "§32d Abs. 5 EStG"), rounding: undefined },
  ...FUND_TYPES.map((f) => inv(KEYS.dist(f.type), `Distributions from ${f.plain}`,
    "What the funds paid out in the year, before the partial exemption and including any foreign tax taken from it.",
    "fund-income", "§2 Abs. 11, §16 Abs. 1 Nr. 1 InvStG")),
  ...FUND_TYPES.map((f) => inv(KEYS.vp(f.type), `Vorabpauschale from ${f.plain}`,
    "A minimum yearly taxable amount for funds that paid out less than a base return; last year's counts this year.",
    "fund-vorabpauschale", "§16 Abs. 1 Nr. 2, §18 InvStG")),
  ...FUND_TYPES.map((f) => inv(KEYS.gain(f.type), `Gains and losses on selling ${f.plain}`,
    "Proceeds less cost per sale, first-in first-out per account, less the Vorabpauschalen the units already bore.",
    "fund-gains", "§16 Abs. 1 Nr. 3, §19 InvStG; §20 Abs. 4 Satz 7 EStG")),
];

/* The line numbers, read from the official 2024 and 2025 forms (identical for
   these lines, apart from Zeile 19's label). 2026's forms are not published. */
const KAP_INV_PLACEMENTS: Record<string, LinePlacement> = Object.fromEntries(FUND_TYPES.flatMap((f) => [
  [KEYS.dist(f.type), { line: 4 + f.offset, official: `Ausschüttungen nach § 2 Abs. 11 InvStG (einschließlich des ausländischen Steuerabzugs auf den Kapitalertrag) aus ${f.official}` }],
  [KEYS.vp(f.type), { line: 9 + f.offset, official: `Vorabpauschalen nach § 18 InvStG aus ${f.official}` }],
  [KEYS.gain(f.type), { line: 14 + 3 * f.offset, official: `Gewinne und Verluste aus der Veräußerung von ${f.official}` }],
]));

const KAP_COMMON: Record<string, LinePlacement> = {
  [KEYS.shareGains]: { line: 20, official: "In den Zeilen 18 und 19 enthaltene Gewinne aus Aktienveräußerungen i. S. d. § 20 Abs. 2 Satz 1 Nr. 1 EStG" },
  [KEYS.otherLosses]: { line: 22, official: "In den Zeilen 18 und 19 enthaltene Verluste ohne Verluste aus der Veräußerung von Aktien" },
  [KEYS.shareLosses]: { line: 23, official: "In den Zeilen 18 und 19 enthaltene Verluste aus der Veräußerung von Aktien i. S. d. § 20 Abs. 2 Satz 1 Nr. 1 EStG" },
  [KEYS.foreignTax]: { line: 41, official: "Anrechenbare noch nicht angerechnete ausländische Steuern" },
};

/* Zeilen 7, 8 and 37 to 39 as the official Anlage KAP 2025 prints them
   (2025AnlKAP051NET and 053NET, October 2025). 2024's numbering for them was not
   read, so 2024 shows them without a number rather than under 2025's. */
const KAP_DOMESTIC_2025: Record<string, LinePlacement> = {
  [KEYS.domesticIncome]: { line: 7, official: "Kapitalerträge, die dem inländischen Steuerabzug unterlegen haben: Kapitalerträge" },
  [KEYS.domesticShareGains]: { line: 8, official: "In Zeile 7 enthaltene Gewinne aus Aktienveräußerungen" },
  "kap-domestic-capital-gains-tax": { line: 37, official: "Kapitalertragsteuer" },
  "kap-domestic-solidarity": { line: 38, official: "Solidaritätszuschlag" },
  "kap-domestic-church-tax": { line: 39, official: "Kirchensteuer zur Kapitalertragsteuer" },
};

export const INVESTMENT_LINE_MAPS: Record<number, Record<string, LinePlacement>> = {
  2024: {
    [KEYS.foreignIncome]: { line: 19, official: "Ausländische Kapitalerträge (ohne Beträge laut den Zeilen 24, 25, 26a und 52)" },
    ...KAP_COMMON, ...KAP_INV_PLACEMENTS,
  },
  2025: {
    ...KAP_DOMESTIC_2025,
    [KEYS.foreignIncome]: { line: 19, official: "Ausländische Kapitalerträge (ohne Beträge laut den Zeilen 26a und 52)" },
    ...KAP_COMMON, ...KAP_INV_PLACEMENTS,
  },
};

export const INVESTMENT_DOCUMENTS: Record<string, TaxDocument[]> = {
  "capital-income-domestic": [
    { key: BANK_CERTIFICATE, label: "Each German bank's Tax certificate (Steuerbescheinigung)",
      why: "Zeilen 7, 8 and 37 to 39 are copied from it, and Khipu's own sum checks them." },
  ],
  "capital-income-foreign": [
    { key: "broker-annual-statements", label: "Each foreign broker's annual statement of income and sales",
      why: "The tax office may ask for it; it is what the figures here should agree with." },
  ],
  "foreign-tax": [
    { key: "broker-annual-statements", label: "Each foreign broker's annual statement of income and sales",
      why: "It shows the foreign tax taken from each dividend." },
  ],
  "fund-income": [
    { key: "broker-annual-statements", label: "Each foreign broker's annual statement of income and sales",
      why: "It shows each fund's distributions." },
    { key: "fund-classification", label: "Each fund's type from its terms or factsheet",
      why: "The type decides the line and the partial exemption." },
  ],
  "fund-vorabpauschale": [
    { key: "fund-prices", label: "Each fund's first and last price of the previous year",
      why: "The Vorabpauschale is computed from them." },
    { key: "fund-classification", label: "Each fund's type from its terms or factsheet",
      why: "The type decides the line and the partial exemption." },
  ],
  "fund-gains": [
    { key: "broker-annual-statements", label: "Each foreign broker's annual statement of income and sales",
      why: "It shows each sale's proceeds." },
    { key: "fund-classification", label: "Each fund's type from its terms or factsheet",
      why: "The type decides the line and the partial exemption." },
  ],
};
