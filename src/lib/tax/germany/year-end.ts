/* ---------------------------------------------------------------------------
   GERMANY'S YEAR-END FINDINGS (#50, ADR-0036): four dated things worth doing
   before a date, each a pure rule over `YearEndFacts`. Sources:
   docs/research/tax-germany-research.md § Year-end, and the statute's own text
   for the two sections cited below (read at gesetze-im-internet.de).

   ONLY WHAT A DATE AND A CONDITION CAN BE ESTABLISHED FOR FROM WHAT KHIPU HOLDS.
   Three of the research's four year-end items qualify. The fourth, 31 December
   for Rürup contributions and deductible costs meant to count this year, does
   not: Khipu holds no pension-contribution or payroll data, so a finding would
   be a reminder with no condition behind it, which is exactly the nagging
   `lib/equity-signal.ts` refuses.

   A FUND WITH NO TAX CLASSIFICATION (spec #43, #50) is the fourth rule, and its
   date is the end of the Tax year, not a statutory deadline: it is the day the
   year's pack stops being provisional and starts withholding that fund's lines.
   No law makes classifying late cost anything, so the finding says when the
   lines are withheld and stops, and it is low severity so it never reaches the
   overview. It is gone on 1 January because the pack names the fund from then on.

   NO FINDING STATES WHAT ANYTHING SAVES, and none carries an annual value. What
   a loss certificate or a split of the allowance is worth depends on the filer's
   whole return, which Khipu never holds (ADR-0036). Figures that appear are
   facts the ledger established (a loss, an income), named as the ledger's, and
   a figure that could not be established (a sale refused for its cost, a payment
   with no rate on its date) silences the finding instead of being left out.
--------------------------------------------------------------------------- */

import { round2 } from "@/lib/utils";
import { daysUntil, periodPassesOn } from "@/lib/holding-period";
import { coinUnits, money } from "@/lib/format";
import { dayBefore, urgency } from "../year-end";
import type { InvestmentFacts, TaxAccountFacts, YearEndFacts, YearEndFinding, YearEndRule } from "../types";
import { lotsHeldAt } from "../ledger";
import { deducts, germanKindOf } from "./investments";

/** What one account's year to date amounts to, at the reader's share of it. */
type AccountYear = {
  account: TaxAccountFacts;
  /** Gains less losses on sales matched in the year, per the pack's ledger. */
  net: number;
  /** Dividends and interest paid in the year. */
  income: number;
  /** A sale or payment that could not be put in figures: no statement is made about this account. */
  unknown: boolean;
};

/**
 * Every account's year to date. A sale the ledger refused, or a payment with no
 * rate on its date, marks the account unknown rather than being skipped: a loss
 * with a refused sale beside it is not a loss anyone can state.
 */
function yearToDate(inv: InvestmentFacts, f: YearEndFacts): AccountYear[] {
  const from = `${f.year}-01-01`;
  const within = (d: string) => d >= from && d <= f.asOf;
  const rows = new Map<string, AccountYear>([...inv.accounts.values()].map((a) =>
    [a.id, { account: a, net: 0, income: 0, unknown: false }]));
  for (const d of inv.ledger?.disposals ?? []) {
    const row = rows.get(d.accountId);
    if (!row || !within(d.date)) continue;
    if (d.refused || d.proceeds === null || d.cost === null) { row.unknown = true; continue; }
    row.net += (d.proceeds - d.cost) * row.account.share.share;
  }
  for (const p of inv.payments) {
    const row = rows.get(p.accountId);
    if (!row || !within(p.date)) continue;
    if (p.amount === null) { row.unknown = true; continue; }
    row.income += p.amount * row.account.share.share;
  }
  return [...rows.values()];
}

/* -------------------- the loss certificate, by 15 December -------------------- */

/**
 * §43a Abs. 3 Satz 4 and 5 EStG: a paying agent nets losses only against its own
 * capital income, and on the reader's request certifies a loss it could not
 * balance, so it can be set against gains elsewhere in the return. The request
 * is irrevocable and must reach the bank by 15 December of the year (Satz 5);
 * with a certificate, the bank's own carry-forward falls away (Satz 4).
 *
 * CONDITION. A domestic paying agent (a Source that deducts German tax) where
 * the ledger shows a realised loss on sales this year, AND realised gains or
 * income at another account. Without gains elsewhere there is nothing for the
 * certificate to offset, and the bank carries the loss forward on its own.
 *
 * WHAT IT CANNOT KNOW, and says in the action: whether the loss is of shares or
 * of something else, which decides what it may offset (§20 Abs. 6 Satz 4 EStG
 * keeps a share loss for share gains), and how much of it the bank itself has
 * balanced. So the finding names the realised loss, not an "unbalanced" one.
 */
const LOSS_CERTIFICATE: YearEndRule = {
  key: "loss-certificate",
  authority: "§43a Abs. 3 Satz 4-5 EStG",
  due: "12-15",
  horizonDays: 45,
  async derive(f) {
    const inv = await f.investments();
    if (!inv.ledger) return [];
    const years = yearToDate(inv, f);
    const out: YearEndFinding[] = [];
    for (const a of years) {
      if (a.unknown || !deducts(a.account, f.asOf) || round2(a.net) >= 0) continue;
      const elsewhere = years.filter((b) => b.account.id !== a.account.id && !b.unknown)
        .map((b) => ({ name: b.account.name, amount: round2(Math.max(0, b.net) + b.income) }))
        .filter((b) => b.amount > 0);
      if (!elsewhere.length) continue;
      const left = daysUntil(`${f.year}-12-15`, f.asOf);
      out.push({
        id: `tax-loss-certificate-${a.account.id}`,
        title: `Loss certificate request for ${a.account.name} due ${f.year}-12-15`,
        detail:
          `Your ledger shows a net realised loss of ${money(-a.net, f.currency)} on sales at ${a.account.name} ` +
          `this year, and gains or income at ${elsewhere.map((b) => b.name).join(", ")}. A bank nets a loss only ` +
          `against its own income. A loss certificate lets one that is still unbalanced there be set against ` +
          `gains elsewhere in your return; the request has to reach the bank by ${f.year}-12-15, cannot be ` +
          `withdrawn, and replaces the bank's own carry-forward of that loss.`,
        action:
          "Ask the bank for the certificate if the loss is one you want in your return. A loss on shares " +
          "offsets only gains on shares, which this figure does not separate.",
        severity: urgency(left),
        basedOn: [
          `${a.account.name} realised result ${money(a.net, f.currency)} to ${f.asOf}`,
          ...elsewhere.map((b) => `${b.name} gains and income ${money(b.amount, f.currency)}`),
        ],
      });
    }
    return out;
  },
};

/* ---------- next year's allowance across domestic banks, by 31 December ---------- */

/**
 * §44a Abs. 1 Satz 1 and Abs. 2 Satz 1 Nr. 1 EStG: a paying agent takes no tax
 * from capital income up to the Sparer-Pauschbetrag (§20 Abs. 9 EStG) where the
 * reader has given it a Freistellungsauftrag. The allowance is one per person,
 * not per bank, so with several domestic banks the orders must add up to it, and
 * a split that follows where income arises keeps tax from being taken at one
 * bank while allowance sits unused at another.
 *
 * CONDITION. Two or more domestic paying agents and income at them this year.
 * THE SPLIT IS IN PERCENT, NOT EURO: the allowance doubles for a jointly
 * assessed couple, which Khipu is not told, so a euro figure would be right for
 * one reader and half of what another may give. The pack's amount is named as
 * "per person" beside it. Where this year's income cannot all be put in figures,
 * there is no split to suggest and the rule says nothing.
 *
 * IT DOES NOT KNOW WHAT ORDERS ARE ALREADY FILED, and does not guess: the action
 * is to compare them with this split.
 */
/** The `Allowance.key` Germany's pack declares the Sparer-Pauschbetrag under (`jurisdictions.ts`). */
const SPARER_PAUSCHBETRAG = "sparer-pauschbetrag";

const ALLOWANCE_SPLIT: YearEndRule = {
  key: "allowance-split",
  authority: "§44a Abs. 1 Satz 1, Abs. 2 Satz 1 Nr. 1 EStG",
  due: "12-31",
  horizonDays: 45,
  async derive(f) {
    const allowance = f.allowance(SPARER_PAUSCHBETRAG);
    if (!allowance) return [];
    const inv = await f.investments();
    const banks = yearToDate(inv, f).filter((a) => deducts(a.account, f.asOf));
    if (banks.length < 2 || banks.some((a) => a.unknown)) return [];
    const arising = banks.map((a) => ({ name: a.account.name, amount: round2(Math.max(0, a.net) + a.income) }));
    const total = arising.reduce((s, a) => s + a.amount, 0);
    if (total <= 0) return [];

    /* WHOLE PERCENTS THAT ADD TO 100: round down, then hand the remainder to the
       largest fractions, so the split never reads 99 or 101. */
    const exact = arising.map((a) => (a.amount / total) * 100);
    const pct = exact.map(Math.floor);
    let rest = 100 - pct.reduce((s, p) => s + p, 0);
    [...exact.keys()].sort((x, y) => (exact[y]! - pct[y]!) - (exact[x]! - pct[x]!) || x - y)
      .forEach((i) => { if (rest > 0) { pct[i]!++; rest--; } });

    const split = arising.map((a, i) => `${a.name} ${pct[i]}%`);
    const left = daysUntil(`${f.year}-12-31`, f.asOf);
    return [{
      id: "tax-allowance-split",
      title: `Check next year's allowance split across ${banks.length} banks by ${f.year}-12-31`,
      detail:
        `Income this year arose at ${arising.filter((a) => a.amount > 0).map((a) => a.name).join(", ")}. ` +
        `The ${allowance.localName ?? allowance.label} of ${money(allowance.amount, f.currency)} is one per ` +
        `person, shared by every bank's Freistellungsauftrag. Following where income arose this year, ` +
        `the split would be ${split.join(", ")}.`,
      action:
        "Compare it with the orders you have filed and change them if they differ. A jointly assessed " +
        "couple has twice the amount, in the same proportions. Next year's income may arise elsewhere.",
      severity: urgency(left),
      basedOn: [
        ...arising.map((a) => `${a.name} income this year ${money(a.amount, f.currency)}`),
        `allowance ${money(allowance.amount, f.currency)} per person`,
      ],
    }];
  },
};

/* ------------------ coin lots about to pass their one-year mark ------------------ */

/**
 * §23 Abs. 1 Satz 1 Nr. 2 EStG, as the pack states it in `cryptoHoldingPeriod`
 * (§23 EStG, one year from ACQUISITION): a private disposal of a coin inside the
 * period is a private sale, and outside it is generally outside income tax. The
 * date comes from `periodPassesOn`, the one place §187/§188 BGB day counting
 * lives, so this cannot disagree with the Crypto reading about it.
 *
 * ONE FINDING PER COIN, for its NEXT date: the lots that pass on the earliest
 * date inside the horizon. When that date has gone the finding is gone, and the
 * next date's takes its place, so a coin bought in instalments never shows a
 * wall of findings. It is shown through the day BEFORE the period passes, because
 * on the date itself the Crypto reading already calls the period passed.
 *
 * A DATE, NOT A RECOMMENDATION. What a sale on either side of it costs depends
 * on the sale's price and the reader's whole return, and staking or lending can
 * change what applies at all (the pack's own note), so the finding says when and
 * stops. The lots are the pack's crypto ledger, matched per wallet (`coinLots`).
 */
const CRYPTO_ONE_YEAR: YearEndRule = {
  key: "crypto-one-year",
  authority: "§23 Abs. 1 Satz 1 Nr. 2 EStG",
  horizonDays: 60,
  async derive(f) {
    const rule = f.cryptoHolding;
    if (!rule) return [];
    const byCoin = new Map<string, Array<{ name: string; acquired: string; quantity: number; passesOn: string }>>();
    for (const l of await f.cryptoLots()) {
      const passesOn = periodPassesOn(l.acquired, rule.years);
      if (!passesOn || dayBefore(passesOn) < f.asOf) continue;
      const at = byCoin.get(l.securityId) ?? [];
      at.push({ name: l.name, acquired: l.acquired, quantity: l.quantity, passesOn });
      byCoin.set(l.securityId, at);
    }
    const out: YearEndFinding[] = [];
    for (const [securityId, lots] of byCoin) {
      const next = lots.map((l) => l.passesOn).sort()[0]!;
      const crossing = lots.filter((l) => l.passesOn === next);
      const units = crossing.reduce((s, l) => s + l.quantity, 0);
      const name = crossing[0]!.name;
      out.push({
        id: `tax-crypto-one-year-${securityId}-${next}`,
        title: `${name} lots pass their ${rule.years}-year mark on ${next}`,
        detail:
          `${coinUnits(units)} ${name} acquired ${[...new Set(crossing.map((l) => l.acquired))].join(", ")} ` +
          `pass the ${rule.years}-year holding period on ${next}. Until the day before, a sale is inside it; ` +
          `from ${next} it is outside. This is a date, not a conclusion about a sale: staking or lending a ` +
          `coin can change what applies.`,
        action: "Nothing to do unless you were planning to sell; the date is when timing starts to matter.",
        severity: "low",
        basedOn: crossing.map((l) => `${coinUnits(l.quantity)} ${l.name} acquired ${l.acquired}`),
        date: next,
        until: dayBefore(next),
      });
    }
    return out;
  },
};

/* -------------------- a fund the forms still need a type for -------------------- */

/**
 * The year's Anlage KAP-INV lines split by fund type, which decides the partial
 * exemption (§2 Abs. 6-9, §20 InvStG). A security the pack cannot place, a fund
 * with no confirmed type or a thing whose kind nothing states, withholds every
 * line it could belong on (`germany/investments.ts`). This names them before the
 * year closes.
 *
 * WHICH SECURITIES: those the year's lines read, so the same set the pack would
 * withhold for. Held at the end of the year as the ledger stands now (the units a
 * Vorabpauschale is reckoned on), sold this year, or paying out this year. A fund
 * held only in an earlier year is that year's pack's business, not this one's.
 * A share or bond the Source says is one, a coin, and a confirmed type are all
 * placed already and stay silent.
 */
const UNCLASSIFIED_FUNDS: YearEndRule = {
  key: "fund-classification",
  authority: "§2 Abs. 6-9, §20 InvStG",
  due: "12-31",
  horizonDays: 45,
  async derive(f) {
    const inv = await f.investments();
    const from = `${f.year}-01-01`;
    const inYear = (d: string) => d >= from && d <= f.asOf;
    const read = new Set<string>();
    if (inv.ledger) {
      for (const l of lotsHeldAt(inv.ledger, f.year)) read.add(l.securityId);
      for (const d of inv.ledger.disposals) if (inYear(d.date)) read.add(d.securityId);
    }
    for (const p of inv.payments) if (p.securityId && inYear(p.date)) read.add(p.securityId);

    const missing = [...read]
      .map((id) => inv.securities.get(id))
      .filter((s): s is NonNullable<typeof s> => !!s && !s.coin)
      .map((s) => ({ s, what: germanKindOf(s) }))
      .filter(({ what }) => what.fund === null || (what.fund && !what.type))
      .sort((a, b) => a.s.name.localeCompare(b.s.name));
    if (missing.length === 0) return [];

    const funds = missing.every(({ what }) => what.fund === true);
    const noun = funds ? (missing.length === 1 ? "fund" : "funds") : (missing.length === 1 ? "security" : "securities");
    const names = missing.map(({ s }) => s.name).join(", ");
    return [{
      id: `tax-fund-classification-${f.year}`,
      title: `${missing.length} ${noun} ${missing.length === 1 ? "has" : "have"} no tax classification for ${f.year}`,
      detail:
        `${names} ${missing.length === 1 ? "has" : "have"} no confirmed fund type. Anlage KAP-INV splits ` +
        `every figure by fund type, so from ${f.year}-12-31 the ${f.year} pack keeps their lines withheld ` +
        `until each is classified.`,
      action: "Classify them on the tax page, or confirm a proposal there, before the year closes.",
      severity: "low",
      basedOn: missing.map(({ s }) => `${s.name}: ${s.proposal ? `proposed ${s.proposal.value}, not confirmed` : "no classification"}`),
    }];
  },
};

export const GERMAN_YEAR_END: YearEndRule[] = [LOSS_CERTIFICATE, ALLOWANCE_SPLIT, CRYPTO_ONE_YEAR, UNCLASSIFIED_FUNDS];
