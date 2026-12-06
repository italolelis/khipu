/* ---------------------------------------------------------------------------
   ANLAGE KAP AND KAP-INV, FROM THE READER'S INVESTMENTS (#47, ADR-0036).

   WHAT THESE LINES ARE FOR. Both forms ask only for income that "nicht dem
   inländischen Steuerabzug unterlegen" has, which is income at a broker that is
   not a German paying agent. Income at one that is (a Source declaring it
   deducts German tax, `TaxAtSource.deductsFor`) is already on that bank's Tax
   certificate, and is left out of every line here and named in its workings,
   never added twice. Sources for every line and number:
   docs/research/tax-germany-research.md § Anlage KAP, § Anlage KAP-INV.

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

import { lotsHeldAt, type TaxDisposal } from "../ledger";
import { shareWorking } from "../share";
import type {
  ClassificationValue, DatedRate, FormInput, FormLine, FormNeed, FormRule, InvestmentFacts,
  LinePlacement, TaxAccountFacts, TaxDocument, TaxFacts, TaxSecurityFacts,
} from "../types";
import { deemedReceived, monthFactor, vorabpauschalePerUnit } from "./vorabpauschale";

const HOME = "DE";
const round2 = (n: number) => Math.round(n * 100) / 100;
const eur = (n: number) => round2(n).toFixed(2);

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
export type Bucket = { items: Item[]; problems: Set<string>; needs: Map<string, FormNeed>; notes: Set<string> };

const KEYS = {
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
  if (!a) { a = analyse(inv, facts); byYear.set(facts.year, a); }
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
    if (!b) { b = { items: [], problems: new Set(), needs: new Map(), notes: new Set() }; buckets.set(key, b); }
    return b;
  };
  const inYear = (d: string) => d >= facts.from && d <= facts.to;
  const securityName = (id: string | null) => (id ? inv.securities.get(id)?.name ?? id : "an unnamed security");
  const covered = new Set<string>();

  /** Mark every line a not-yet-classified security could belong to, and say what fills it. */
  const unclassified = (keys: string[], s: TaxSecurityFacts | undefined, id: string) => {
    for (const k of keys) {
      const b = bucket(k);
      b.problems.add(`${s?.name ?? id} is not classified, so Khipu cannot tell which line its income belongs on`);
      b.needs.set(`class:${id}`, {
        kind: "tax-classification", securityId: id, name: s?.name ?? id, isin: s?.isin ?? null, proposal: s?.proposal ?? null,
        choices: GERMAN_CLASSIFICATIONS,
      });
    }
  };
  const allOf = (kind: "dist" | "vp" | "gain") => FUND_TYPES.map((f) => KEYS[kind](f.type));
  /** An account the forms cannot read: says nothing about tax, or could not be converted. */
  const declared = (a: TaxAccountFacts, keys: string[]): boolean => {
    if (a.taxAtSource) return true;
    for (const k of keys) {
      bucket(k).problems.add(`${a.name} comes from a Source that does not say whether it deducts German tax or reports payments gross`);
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
      bucket(KEYS.foreignIncome).notes.add(
        "Dividends of German companies are left out: the German paying agent takes their tax at source whichever broker holds them, and its certificate is what the form wants",
      );
      continue;
    }
    if (what.fund === null) {
      unclassified([KEYS.foreignIncome, ...allOf("dist")], s, p.securityId ?? "unknown");
      continue;
    }
    const target = what.fund
      ? (what.type ? KEYS.dist(what.type) : null)
      : KEYS.foreignIncome;
    if (target === null) { unclassified(allOf("dist"), s, p.securityId!); continue; }
    if (!declared(a, [target, KEYS.foreignTax])) continue;
    const label = p.kind === "interest" ? `Interest, ${a.name}` : `${securityName(p.securityId)}, ${a.name}`;

    if (a.taxAtSource!.payments === "net") {
      const why = `${a.name} records each payment as the cash received and says nothing of the tax taken, so the gross the form asks for is not known`;
      bucket(target).problems.add(why);
      if (p.kind === "dividend") bucket(KEYS.foreignTax).problems.add(why);
      continue;
    }
    if (p.amount === null) {
      bucket(target).problems.add(`A payment to ${a.name} on ${p.date} has no exchange rate on its date`);
      continue;
    }
    bucket(target).items.push({ label, amount: p.amount, account: a });

    /* FOREIGN TAX, credited at most 25% of the payment it was taken from (§32d Abs. 5 EStG). */
    if (!p.taxes.length) continue;
    if (a.taxAtSource!.breakdown === "lump") {
      bucket(KEYS.foreignTax).problems.add(`${a.name} reports its tax as one figure per payment, which does not say how much of it was foreign`);
      continue;
    }
    let foreign = 0;
    for (const t of p.taxes) {
      const country = t.country ?? issuerCountry(s);
      if (country === HOME) continue;
      if (t.amount === null) { bucket(KEYS.foreignTax).problems.add(`Tax taken in ${a.name} on ${p.date} has no exchange rate on its date`); continue; }
      if (country === null) { bucket(KEYS.foreignTax).problems.add(`Tax taken in ${a.name} on ${p.date} names no country`); continue; }
      foreign += t.amount;
    }
    if (foreign <= 0) continue;
    const cap = 0.25 * p.amount;
    const creditable = Math.min(foreign, Math.max(cap, 0));
    if (creditable < foreign) {
      bucket(KEYS.foreignTax).notes.add(`Tax above 25% of a payment is not credited here (§32d Abs. 5 EStG); the rest may be reclaimable in the paying country`);
    }
    bucket(KEYS.foreignTax).items.push({ label, amount: creditable, account: a });
  }

  for (const t of inv.strayTaxes) {
    if (!inYear(t.date)) continue;
    const a = inv.accounts.get(t.accountId);
    if (!a || deducts(a, t.date)) continue;
    bucket(KEYS.foreignTax).problems.add(`A tax in ${a.name} on ${t.date} ("${t.description}") is tied to no payment`);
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
      if (refused) { for (const k of keys) bucket(k).problems.add(`${s?.name ?? d.securityId} in ${a.name}: ${refused}`); continue; }
      let gain = d.proceeds! - d.cost!;
      const label = `${s?.name ?? d.securityId}, sold ${d.date}, ${a.name}`;
      if (what.fund) {
        const vp = await vorabpauschaleBorne(inv, d);
        if ("withheld" in vp) { bucket(KEYS.gain(what.type!)).problems.add(`${label}: ${vp.withheld}`); continue; }
        if (vp.total > 0) bucket(KEYS.gain(what.type!)).notes.add(`${label}: reduced by the Vorabpauschalen its units already bore, ${eur(vp.total)} (§19 Abs. 1 Satz 3 InvStG)`);
        gain -= vp.total;
        bucket(KEYS.gain(what.type!)).items.push({ label, amount: gain, account: a });
        continue;
      }
      bucket(KEYS.foreignIncome).items.push({ label, amount: gain, account: a });
      if (what.share === null) {
        bucket(KEYS.shareGains).problems.add(`${s?.name ?? d.securityId} is not a fund, and Khipu does not know whether it is a share`);
        bucket(KEYS.shareLosses).problems.add(`${s?.name ?? d.securityId} is not a fund, and Khipu does not know whether it is a share`);
        bucket(KEYS.otherLosses).problems.add(`${s?.name ?? d.securityId} is not a fund, and Khipu does not know whether it is a share`);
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
        if ("withheld" in unit) { bucket(key).problems.add(`${s?.name ?? lot.securityId}: ${unit.withheld}`); continue; }
        if (unit.perUnit === 0) continue;
        const factor = monthFactor(lot.acquired, vpYear);
        const amount = lot.quantity * unit.perUnit * factor;
        bucket(key).items.push({ label: `${s?.name ?? lot.securityId}, ${round2(lot.quantity)} units, ${a.name}`, amount, account: a });
        for (const w of unit.workings) bucket(key).notes.add(`${s?.name ?? lot.securityId} ${vpYear}: ${w}`);
        if (factor < 1) bucket(key).notes.add(`${s?.name ?? lot.securityId}: units bought on ${lot.acquired} bear ${round2(factor * 12)}/12 of it (§18 Abs. 2 InvStG)`);
      }
    }
  }

  if (covered.size) {
    for (const key of allKeys()) {
      bucket(key).notes.add(`Not included: income at ${[...covered].sort().join(", ")}, which deducts German tax itself and reports it on its own Tax certificate`);
    }
  }
  return buckets;
}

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
    const problems = [...b.problems];
    const classify = [...b.needs.values()].some((n) => n.kind === "tax-classification");
    return {
      kind: "withheld",
      reason: problems.length > 3 ? `${problems.slice(0, 3).join("; ")}; and ${problems.length - 3} more` : problems.join("; "),
      ...(classify ? { fix: "Classify the securities named here; proposals can be confirmed for all of them at once." } : {}),
      needs: [...b.needs.values(), ...shares.values()],
    };
  }
  const value = round2(b.items.reduce((s, i) => s + i.amount * i.account.share.share, 0));
  const workings = [
    ...b.items.map((i) => `${i.label}: ${eur(i.amount)}${i.account.share.share === 1 ? "" : ` x ${round2(i.account.share.share * 100)}% = ${eur(i.amount * i.account.share.share)}`}`),
    ...[...new Set(b.items.map((i) => shareWorking(i.account.name, i.account.share)).filter((w): w is string => w !== null))],
    ...b.notes,
  ];
  return {
    kind: "known", value, workings,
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

const kap = (key: string, plain: string, explanation: string, kind: string, authority: string): FormLine =>
  ({ key, form: "KAP", plain, explanation, kind, rule: rule(authority, key) });
const inv = (key: string, plain: string, explanation: string, kind: string, authority: string): FormLine =>
  ({ key, form: "KAP-INV", plain, explanation, kind, rule: rule(authority, key) });

export const INVESTMENT_LINES: FormLine[] = [
  kap(KEYS.foreignIncome, "Capital income at foreign brokers",
    "Dividends, interest and the net gain or loss on sales, at brokers that took no German tax, other than funds.",
    "capital-income-foreign", "§20 Abs. 1, 2 EStG; §32d Abs. 3 EStG"),
  kap(KEYS.shareGains, "Of which: gains on sales of shares",
    "The gains on selling shares that are inside the total above, which only share losses may offset.",
    "capital-income-foreign", "§20 Abs. 2 Satz 1 Nr. 1 EStG; §20 Abs. 6 Satz 4 EStG"),
  kap(KEYS.otherLosses, "Of which: losses other than on shares",
    "Losses inside the total above that did not come from selling shares, entered as a positive amount.",
    "capital-income-foreign", "§20 Abs. 6 EStG"),
  kap(KEYS.shareLosses, "Of which: losses on sales of shares",
    "Losses on selling shares inside the total above, entered as a positive amount; they offset only share gains.",
    "capital-income-foreign", "§20 Abs. 6 Satz 4 EStG"),
  kap(KEYS.foreignTax, "Foreign tax to credit",
    "Tax a foreign country took from dividends paid to you, up to 25% of each payment, which your German tax is reduced by.",
    "foreign-tax", "§32d Abs. 5 EStG"),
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

export const INVESTMENT_LINE_MAPS: Record<number, Record<string, LinePlacement>> = {
  2024: {
    [KEYS.foreignIncome]: { line: 19, official: "Ausländische Kapitalerträge (ohne Beträge laut den Zeilen 24, 25, 26a und 52)" },
    ...KAP_COMMON, ...KAP_INV_PLACEMENTS,
  },
  2025: {
    [KEYS.foreignIncome]: { line: 19, official: "Ausländische Kapitalerträge (ohne Beträge laut den Zeilen 26a und 52)" },
    ...KAP_COMMON, ...KAP_INV_PLACEMENTS,
  },
};

export const INVESTMENT_DOCUMENTS: Record<string, TaxDocument[]> = {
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
