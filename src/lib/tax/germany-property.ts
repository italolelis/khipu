/* ---------------------------------------------------------------------------
   ANLAGE V, THE GERMAN PACK'S LETTING LINES (#48, ADR-0036).

   Pure: facts in, Form inputs out. The Tax service reads a Property's costs and
   Loans once (`PropertyTaxFact`) and every rule here is arithmetic over that.
   Sources for each statute are in docs/research/tax-germany-research.md
   § Anlage V, with what was read and what is still open.

   WHAT THE FORM ASKS AND WHAT THIS DECLINES TO DECIDE.

   - INTEREST IS WHAT WAS PAID (§9 Abs. 1 Nr. 1, §11 Abs. 2 EStG), so the figure
     is the interest debits the reader recorded against the property. The Loan's
     schedule is a cross-check, and a disagreement is printed in the workings
     rather than resolved, because it means a debit is missing or a rate is wrong
     and picking either hides it. With nothing recorded the schedule's figure is
     used and SAYS it is derived from the loan terms: a plan is not a payment.
   - DEPRECIATION OPTIONS ARE LINES OF THEIR OWN, and none is chosen. Straight
     line (§7 Abs. 4), declining balance (§7 Abs. 5a) and the special
     depreciation of §7b are the reader's election; each is its own Form line
     with its own figure so the reader sees both and the pack picks neither.
   - A LINE THE LAW DOES NOT OFFER IS ABSENT, NOT WITHHELD. Declining balance in
     a third state, or outside its window, is not a gap in the data: showing it
     as one would invite a reader to "fill" something they cannot claim.
   - §7b IS WITHHELD, NEVER COMPUTED. The text of §7b Abs. 5 Satz 2 limits only
     the de minimis proof to business income, so a private landlord can claim it
     (settled; see the research note). But the conditions (the building permit
     date, an Effizienzhaus 40 certificate with QNG, the construction cost per
     square metre) are facts Khipu does not hold, so a figure would be a guess
     about eligibility. The line says what would fill it.
   - ONE ANLAGE V PER PROPERTY (`per: "property"` on the form). Anlage V is filed
     once per property, so every rule here reads the one property the instance is
     for (`TaxFacts.subject`) and nothing else: one flat's missing exchange rate
     withholds that flat's lines and never another's. An earlier version summed
     every letting into one line and asked the reader to split it back by hand.
   - A THIRD STATE'S LOSS STAYS IN ITS STATE (§2a Abs. 1 Satz 1 Nr. 6 Buchst. a
     EStG). Khipu states no rent, so it states no loss either; what it can state
     is which of the reader's other lettings such a loss may be set against, and
     it does, on every line of that property's form (`lossSetOff`). It used to be
     one generic sentence, which left the reader to work out that their flat in
     the same country counts and their flat at home does not.
--------------------------------------------------------------------------- */

import { round2 } from "@/lib/utils";
import { purposeOf } from "@/lib/property/kinds";
import { countryNameOf, geographyOf, meetsCondition, treatyNoticeFor } from "./geography";
import type {
  CauseFix, FormInput, FormLine, FormNeed, FormRule, GeographicCondition, LinePlacement, PropertyTaxFact, TaxDocument, TaxFacts,
  WithheldCause,
} from "./types";

const yearOf = (d: string) => Number(d.slice(0, 4));
const monthOf = (d: string) => Number(d.slice(5, 7));
const pct = (fraction: number) => `${round2(fraction * 100)}%`;
const eur = (n: number) => n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* ============================== statute, pure ============================== */

/** The straight-line rate of a residential building by its completion date (§7 Abs. 4 Nr. 2 EStG). */
export function straightLineRate(completionDate: string): { pct: number; authority: string } {
  if (completionDate > "2022-12-31") return { pct: 3, authority: "§7 Abs. 4 Satz 1 Nr. 2 Buchst. a EStG" };
  if (completionDate >= "1925-01-01") return { pct: 2, authority: "§7 Abs. 4 Satz 1 Nr. 2 Buchst. b EStG" };
  return { pct: 2.5, authority: "§7 Abs. 4 Satz 1 Nr. 2 Buchst. c EStG" };
}

/**
 * How many of a year's twelve months a building is depreciated.
 *
 * §7 Abs. 1 Satz 4 EStG: in the year of acquisition the annual amount is cut by
 * one twelfth for each FULL month before the month of acquisition, so the month
 * of acquisition itself counts whole. A year before acquisition is none, a year
 * after it is all twelve. A sale year is the caller's to refuse (the statute is
 * silent and the practice for the month of sale is not settled here).
 */
export function depreciationMonths(year: number, acquiredOn: string): number {
  const y = yearOf(acquiredOn);
  if (year < y) return 0;
  if (year > y) return 12;
  return 12 - (monthOf(acquiredOn) - 1);
}

const DECLINING_RATE_PCT = 5;

/**
 * Declining-balance depreciation for one year, 5% of the book value (§7 Abs. 5a
 * EStG), the year's months applied in the acquisition year.
 *
 * Each year rounds to cents, as a schedule does, so a later year's book value is
 * what the earlier years actually took. Built from the acquisition year, because
 * the book value of year N depends on every year before it.
 */
export function decliningBalanceAmount(base: number, acquiredOn: string, year: number): number {
  let book = base;
  let amount = 0;
  for (let y = yearOf(acquiredOn); y <= year; y++) {
    amount = round2(book * (DECLINING_RATE_PCT / 100) * (depreciationMonths(y, acquiredOn) / 12));
    book = round2(book - amount);
  }
  return amount;
}

export type Offered = { offered: true } | { offered: false; why: string };

/**
 * Whether declining balance is on offer for a building (§7 Abs. 5a EStG).
 *
 * Only as an alternative to the 3% band (completed after 2022), for a residential
 * building in the EU or EEA, where the construction began, or the purchase
 * contract was concluded, after 30 September 2023 and before 1 October 2029, and
 * a bought building is acquired by the end of the year of completion. Khipu
 * records the purchase contract and not a building permit, so only the purchase
 * path is read; a self-built property is not offered it by this rule.
 */
export function decliningBalanceOffered(p: {
  countryCode: string | null; completionDate: string; contractDate: string | null; acquiredOn: string;
}): Offered {
  if (geographyOf(p.countryCode) === "THIRD") return { offered: false, why: "the building is not in the EU or the EEA" };
  if (p.completionDate <= "2022-12-31") return { offered: false, why: "declining balance replaces the 3% band, which is for buildings completed after 2022" };
  if (!p.contractDate) return { offered: false, why: "the purchase contract date is not recorded" };
  if (!(p.contractDate > "2023-09-30" && p.contractDate < "2029-10-01")) {
    return { offered: false, why: "the purchase contract is outside 1 October 2023 to 30 September 2029" };
  }
  if (yearOf(p.acquiredOn) > yearOf(p.completionDate)) {
    return { offered: false, why: "the building was acquired after the end of its year of completion" };
  }
  return { offered: true };
}

/**
 * Whether the special depreciation of §7b EStG could be on offer, so the line
 * is shown and says what it needs.
 *
 * §7b Abs. 1 names a building in an EU MEMBER STATE (not the whole EEA), acquired
 * by the end of the year of completion, and the allowance runs in the year of
 * acquisition and the three after it. Its two permit windows (after 31 August
 * 2018 and before 1 January 2022; after 31 December 2022 and before 1 October
 * 2029) turn on a building permit date Khipu does not hold, so completion from
 * 2019 on is the earliest a building could qualify and is as far as this goes.
 */
export function specialDepreciationPossible(p: {
  countryCode: string | null; completionDate: string; acquiredOn: string;
}, year: number): Offered {
  if (geographyOf(p.countryCode) !== "EU") return { offered: false, why: "the building is not in an EU member state" };
  if (p.completionDate < "2019-01-01") return { offered: false, why: "the building was completed before the first §7b permit window could produce it" };
  if (yearOf(p.acquiredOn) > yearOf(p.completionDate)) return { offered: false, why: "the building was acquired after the end of its year of completion" };
  if (year > yearOf(p.acquiredOn) + 3) return { offered: false, why: "the allowance runs for the year of acquisition and the three after it" };
  return { offered: true };
}

/* ========================= per-property arithmetic ========================= */

type Part =
  | { kind: "figure"; amount: number; steps: string[]; needs?: FormNeed[] }
  | { kind: "withheld"; causes: WithheldCause[]; needs?: FormNeed[] }
  | { kind: "none" };

const none: Part = { kind: "none" };
/** One cause, about the property it is said of. A sentence ends in a full stop; the caller writes it whole. */
const withheld = (p: Pick<PropertyTaxFact, "id" | "name">, text: string, fix?: CauseFix): Part =>
  ({ kind: "withheld", causes: [{ about: { kind: "property", id: String(p.id), name: p.name }, text, ...(fix ? { fix } : {}) }] });
/** Enter something on the property's own page, where its dates and price live. */
const onProperty = (p: Pick<PropertyTaxFact, "id">, label: string): CauseFix => ({ kind: "link", href: `/property/${p.id}`, label });

/** Whether a property takes part in Anlage V for a Tax year at all. */
function inScope(p: PropertyTaxFact, facts: TaxFacts): boolean {
  if (p.use === "home") return false;
  const acquiredBy = [p.contractDate, p.handoverDate].filter((d): d is string => d !== null).sort()[0] ?? null;
  if (acquiredBy && acquiredBy > facts.to) return false;
  if (p.soldDate && p.soldDate < facts.from) return false;
  return true;
}

/** A cost before the first letting: paid before possession passed, or with no possession recorded. */
function beforeLetting(p: PropertyTaxFact, paidOn: string): boolean {
  return !p.handoverDate || paidOn < p.handoverDate;
}

function shareStep(p: PropertyTaxFact, amount: number): string[] {
  return p.ownershipShare === 1
    ? []
    : [`Ownership share applied: ${pct(p.ownershipShare)} of ${eur(amount)} is ${eur(round2(amount * p.ownershipShare))}.`];
}

function figure(p: PropertyTaxFact, whole: number, steps: string[]): Extract<Part, { kind: "figure" }> {
  return { kind: "figure", amount: round2(whole * p.ownershipShare), steps: [...steps, ...shareStep(p, whole)] };
}

const KINDS_BEFORE = ["repair", "property-tax", "service-charge"];

function paidIn(p: PropertyTaxFact, kinds: string[], letting: "before" | "after") {
  return p.paidCosts.filter((c) => kinds.includes(c.kind) && (beforeLetting(p, c.paidOn) === (letting === "before")));
}

function costLine(p: PropertyTaxFact, kind: string, caveat: string[] = []): Part {
  const rows = paidIn(p, [kind], "after");
  if (!rows.length) return none;
  const whole = round2(rows.reduce((n, c) => n + c.amount, 0));
  return figure(p, whole, [`${rows.length} payment${rows.length === 1 ? "" : "s"} of ${rows[0].label.toLowerCase()} paid in the year, ${eur(whole)} in all (paid, per §11 Abs. 2 EStG).`, ...caveat]);
}

/** Confirming found debits records them as the property's loan interest, through the property Service. */
const CONFIRM_FOUND: CauseFix = { kind: "need", need: "cost-proposals", label: "Confirm them as loan interest" };

/** The found debits as the one need that confirms them, or null when there are none. */
function foundInterest(p: PropertyTaxFact): { need: FormNeed; text: string } | null {
  const found = p.interest.found;
  if (!found.length) return null;
  const total = round2(found.reduce((n, f) => n + f.amount, 0));
  return {
    need: {
      kind: "cost-proposals", propertyId: p.id, costKind: "loan-interest", label: "loan interest",
      proposals: found.map((f) => ({ key: f.key, date: f.paidOn, amount: f.amount, description: f.description })),
      total, currency: "EUR",
    },
    text: `Found ${found.length} interest debit${found.length === 1 ? "" : "s"} in your transactions, EUR ${eur(total)} in all, `
      + `not yet recorded as costs of ${p.name}.`,
  };
}

function interestPart(p: PropertyTaxFact): Part {
  const claimed = p.interest.claimed;
  const schedule = p.interest.schedule;
  /* DEBITS FOUND IN THE TRANSACTIONS ARE OFFERED WHATEVER THE SCHEDULE SAYS. A
     loan with nothing drawn has no schedule, and the line used to answer "record
     the debits" about debits Khipu already had in hand. They count only once
     confirmed (ADR-0031): until then the line waits on them rather than on the
     loan's terms, because the form asks for interest paid. */
  const offer = foundInterest(p);
  if (claimed.length) {
    const whole = round2(claimed.reduce((n, c) => n + c.amount, 0));
    const linked = claimed.filter((c) => c.linked).length;
    const steps = [
      `${claimed.length} interest debit${claimed.length === 1 ? "" : "s"} claimed as paid in the year, ${eur(whole)} in all `
        + `(${linked} of ${claimed.length} linked to a bank transaction; paid, per §11 Abs. 2 EStG).`,
    ];
    if (schedule && "amount" in schedule) {
      const diff = round2(whole - schedule.amount);
      steps.push(Math.abs(diff) > 1
        ? `Disagreement: the schedule of ${schedule.loans.join(", ")} says ${eur(schedule.amount)} fell due in the year, `
          + `the claimed debits say ${eur(whole)} (a difference of ${eur(Math.abs(diff))}). `
          + "A debit may be missing or the loan's terms may be wrong; Khipu keeps the debits."
        : `Cross-check: the schedule of ${schedule.loans.join(", ")} says ${eur(schedule.amount)}, which agrees.`);
    } else if (schedule) {
      steps.push(`Cross-check not possible: ${schedule.withheld}.`);
    }
    if (!offer) return figure(p, whole, steps);
    return { ...figure(p, whole, [...steps, `${offer.text} They are not counted until you confirm them.`]), needs: [offer.need] };
  }
  if (offer) {
    const due = schedule && "amount" in schedule && schedule.amount > 0
      ? ` The loan's schedule says EUR ${eur(schedule.amount)} fell due in the year.` : "";
    return { kind: "withheld", causes: [{ about: { kind: "property", id: String(p.id), name: p.name }, text: offer.text + due, fix: CONFIRM_FOUND }], needs: [offer.need] };
  }
  if (!schedule) return none;
  if ("withheld" in schedule) {
    return withheld(p,
      `No interest debit is recorded, and the loan's schedule cannot stand in: ${schedule.withheld}.`,
      { kind: "link", href: `/property/${p.id}/costs`, label: "Record the interest debits as costs of the property" },
    );
  }
  if (schedule.amount === 0) return none;
  return figure(p, schedule.amount, [
    `No interest debit is claimed for the year, so this is DERIVED FROM THE LOAN TERMS (${schedule.loans.join(", ")}), `
      + "not from payments. The form asks for interest paid: record the debits to replace it.",
  ]);
}

function financingPart(p: PropertyTaxFact): Part {
  const rows = p.paidCosts.filter((c) => purposeOf(c.kind) === "financing" && c.kind !== "loan-interest");
  if (!rows.length) return none;
  const whole = round2(rows.reduce((n, c) => n + c.amount, 0));
  const names = [...new Set(rows.map((c) => c.label))].join(", ");
  return figure(p, whole, [`Costs of borrowing paid in the year (${names}), ${eur(whole)} in all, distinguished by Cost kind from what bought the property.`]);
}

const LAND_SOURCE_LABEL: Record<string, string> = {
  contract: "the purchase contract", authority: "a tax authority's method",
  valuation: "a valuation", estimate: "your own estimate",
};

type Base = { ok: true; building: number; acquiredOn: string; completionDate: string; steps: string[] } | { ok: false; part: Part };

/** The depreciable building cost of a property, or what stops it being known. */
function buildingBase(p: PropertyTaxFact, facts: TaxFacts): Base {
  if (p.purchasePrice === null) return { ok: false, part: withheld(p, `${p.name} has no purchase price.`, onProperty(p, "Enter the purchase price on the property")) };
  if (p.landSharePct === null) {
    return { ok: false, part: withheld(p, `${p.name} has no land share, and only the building depreciates.`, onProperty(p, "Enter the land share on the property")) };
  }
  if (!p.completionDate) {
    return { ok: false, part: withheld(p, `${p.name} has no completion date, which decides the rate.`, onProperty(p, "Enter the completion date on the property")) };
  }
  if (!p.handoverDate) {
    return { ok: false, part: withheld(p, `${p.name} has no handover date, and depreciation starts when possession passed.`, onProperty(p, "Enter the handover date on the property")) };
  }
  if (yearOf(p.handoverDate) > facts.year) return { ok: false, part: none };
  if (p.soldDate && yearOf(p.soldDate) === facts.year) {
    return { ok: false, part: withheld(p, `${p.name} was sold in the year, and the months depreciated in its last year are not decided here.`, { kind: "override", label: "Enter the figure your adviser works out as your own" }) };
  }
  const cost = round2(p.purchasePrice + p.acquisitionCosts);
  const building = round2(cost * (1 - p.landSharePct / 100));
  const source = p.landShareSource ? ` (source: ${LAND_SOURCE_LABEL[p.landShareSource] ?? p.landShareSource})` : " (no source recorded)";
  return {
    ok: true, building, acquiredOn: p.handoverDate, completionDate: p.completionDate,
    steps: [
      `Cost base ${eur(cost)}: purchase price ${eur(p.purchasePrice)} plus ${eur(p.acquisitionCosts)} of acquisition costs paid to the end of ${facts.year}.`,
      `Building share ${eur(building)}: land is ${p.landSharePct}% of it${source}.`,
    ],
  };
}

function straightLinePart(p: PropertyTaxFact, facts: TaxFacts): Part {
  const b = buildingBase(p, facts);
  if (!b.ok) return b.part;
  const rate = straightLineRate(b.completionDate);
  const months = depreciationMonths(facts.year, b.acquiredOn);
  const whole = round2(b.building * (rate.pct / 100) * (months / 12));
  return figure(p, whole, [
    ...b.steps,
    `Straight line at ${rate.pct}% for a building completed ${b.completionDate} (${rate.authority}).`,
    `${months} of 12 months from acquisition on ${b.acquiredOn}: ${eur(b.building)} x ${rate.pct}% x ${months}/12 = ${eur(whole)}.`,
  ]);
}

function decliningPart(p: PropertyTaxFact, facts: TaxFacts): Part {
  const b = buildingBase(p, facts);
  if (!b.ok) return b.part.kind === "withheld" ? b.part : none;
  const offered = decliningBalanceOffered({
    countryCode: p.countryCode, completionDate: b.completionDate, contractDate: p.contractDate, acquiredOn: b.acquiredOn,
  });
  if (!offered.offered) return none;
  const whole = decliningBalanceAmount(b.building, b.acquiredOn, facts.year);
  return figure(p, whole, [
    ...b.steps,
    `Declining balance at ${DECLINING_RATE_PCT}% of the book value each year from acquisition on ${b.acquiredOn} (§7 Abs. 5a EStG), `
      + `the first year at ${depreciationMonths(yearOf(b.acquiredOn), b.acquiredOn)}/12: ${eur(whole)} for ${facts.year}.`,
    "It is an alternative to the straight-line line, never added to it. The cost base is taken as it stands today for every year.",
  ]);
}

function specialPart(p: PropertyTaxFact, facts: TaxFacts): Part {
  if (!p.completionDate || !p.handoverDate) return none;
  const offered = specialDepreciationPossible({ countryCode: p.countryCode, completionDate: p.completionDate, acquiredOn: p.handoverDate }, facts.year);
  if (!offered.offered) return none;
  return withheld(p,
    "This allowance may apply. It rests on the building permit date, an Effizienzhaus 40 certificate with the QNG seal, "
      + "the construction cost per square metre and the letting period, and Khipu holds none of them.",
    { kind: "override", label: "If the conditions are met, enter the allowance as your own figure" },
  );
}

function preLettingPart(p: PropertyTaxFact): Part {
  const rows = paidIn(p, KINDS_BEFORE, "before");
  if (!rows.length) return none;
  const whole = round2(rows.reduce((n, c) => n + c.amount, 0));
  const when = p.handoverDate ? `before possession passed on ${p.handoverDate}` : "with no handover date recorded, so no letting has begun";
  return figure(p, whole, [
    `${rows.length} cost${rows.length === 1 ? "" : "s"} paid ${when}, ${eur(whole)} in all, with no rent against them.`,
    "Deductible only with proof you meant to let (BFH IX R 47/99): the checklist names the evidence. "
      + "Enter each cost on the line of its kind; they are kept apart here so the evidence is gathered.",
  ]);
}

/**
 * Which of the reader's other lettings a loss on this one may be set against.
 *
 * §2a Abs. 1 Satz 1 Nr. 6 Buchst. a EStG (read on gesetze-im-internet.de, December
 * 2026): negative income from letting immovable property "in einem Drittstaat"
 * may be set only against positive income "der jeweils selben Art ... aus
 * demselben Staat"; what is left reduces that state's positive income of the
 * same kind in later years (Satz 3). A third state is one outside the EU (Abs. 2a
 * Satz 1 Nr. 1), and the EEA is treated as inside under an information-exchange
 * condition (Abs. 2a Satz 2) that `geography.ts` does not test.
 *
 * A property with no country recorded is a third state (`geographyOf`), and two
 * of them are never "the same state": relief is not granted on a guess. Any other
 * property's loss meets every letting, the restriction being the third state's.
 */
export function lossSetOff(
  p: Pick<PropertyTaxFact, "id" | "countryCode">,
  lettings: Array<Pick<PropertyTaxFact, "id" | "name" | "countryCode">>,
): { restricted: boolean; against: string[]; authority: string } {
  const authority = "§2a Abs. 1 Satz 1 Nr. 6 Buchst. a EStG";
  const others = lettings.filter((x) => x.id !== p.id);
  if (geographyOf(p.countryCode) !== "THIRD") return { restricted: false, against: others.map((x) => x.name), authority };
  const state = p.countryCode?.trim().toUpperCase() || null;
  const same = state === null ? [] : others.filter((x) => x.countryCode?.trim().toUpperCase() === state);
  return { restricted: true, against: same.map((x) => x.name), authority };
}

/* ============================ assembling a line ============================ */

function treatySteps(p: PropertyTaxFact, residence: string, lettings: PropertyTaxFact[]): string[] {
  const abroad = p.countryCode?.toUpperCase() ?? null;
  const steps: string[] = [];
  if (abroad && abroad !== residence.toUpperCase()) {
    steps.push(`${treatyNoticeFor(residence, abroad)}: the figure below is what Anlage V asks of a resident, `
      + `and income from ${countryNameOf(abroad)} may instead belong on Anlage AUS (tax-free under a treaty, or with a credit for tax paid there), which Khipu does not prepare.`);
  }
  const set = lossSetOff(p, lettings);
  if (set.restricted) {
    const where = abroad ? countryNameOf(abroad) : "the state this property is in, which is not recorded";
    steps.push(set.against.length
      ? `A loss on this letting may be set only against rental income from ${where}: ${set.against.join(", ")} (${set.authority}).`
      : `A loss on this letting may be set only against rental income from ${where}, and there is no other letting in ${where} this year: `
        + `it reduces later years' rental income from there (${set.authority}, Satz 3).`);
  }
  return steps;
}

/** The one property this Anlage V is for, run through a line's part. Absent with no property, or one out of the line's reach. */
async function forProperty(
  facts: TaxFacts, where: GeographicCondition | undefined, part: (p: PropertyTaxFact) => Part,
): Promise<FormInput> {
  const subject = facts.subject;
  if (subject?.kind !== "property") return { kind: "absent" };
  const all = await facts.properties();
  const p = all.find((x) => String(x.id) === subject.id);
  if (!p || !inScope(p, facts) || !meetsCondition(where, p.countryCode)) return { kind: "absent" };
  let r: Part = part(p);
  if (r.kind === "none") return { kind: "absent" };
  if (p.fxGap) r = withheld(p, `${p.fxGap.charAt(0).toUpperCase()}${p.fxGap.slice(1)}.`);
  else if (p.use === "mixed") {
    r = withheld(p, `${p.name} is partly lived in, and Anlage V takes only the let part of its costs, which Khipu holds no split for.`,
      { kind: "override", label: "Enter the let part as your own figure" });
  }
  if (r.kind === "withheld") return { kind: "withheld", causes: r.causes, ...(r.needs ? { needs: r.needs } : {}) };
  if (r.kind !== "figure") return { kind: "absent" };
  return {
    kind: "known", value: r.amount, workings: [...r.steps, ...treatySteps(p, facts.residence, all.filter((x) => inScope(x, facts)))],
    sources: [{ label: p.ownershipShare === 1 ? p.name : `${p.name} (${pct(p.ownershipShare)} share)`, amount: r.amount }],
    ...(r.needs ? { needs: r.needs } : {}),
  };
}

function rule(authority: string, part: (p: PropertyTaxFact, facts: TaxFacts) => Part, where?: GeographicCondition): FormRule {
  return { authority, ...(where ? { where } : {}), derive: (facts) => forProperty(facts, where, (p) => part(p, facts)) };
}

/* ================================= the pack ================================ */

/* Every Anlage V line here is a cost the 2025 form takes in whole euros, so each rounds up, in the filer's favour. */
const line = (
  key: string, plain: string, explanation: string, kind: string, r: FormRule,
): FormLine => ({ key, form: "V", plain, explanation, kind, rule: r, rounding: "up" });

export const ANLAGE_V_LINES: FormLine[] = [
  line("v-interest", "Loan interest paid on the property",
    "Interest the lender charged and you paid in the year, never the repayment of the loan itself.",
    "letting-interest", rule("§9 Abs. 1 Satz 3 Nr. 1, §11 Abs. 2 EStG", (p) => interestPart(p))),
  line("v-financing-costs", "Costs of arranging the loan",
    "Fees for the borrowing itself, such as the lender's charge in the land register, that bought no part of the property.",
    "letting-costs", rule("§9 Abs. 1 Satz 3 Nr. 1 EStG", (p) => financingPart(p))),
  line("v-afa-linear", "Depreciation, straight line (option)",
    "The yearly share of the building's cost you may write off, in equal parts. An alternative to the declining-balance line: pick one.",
    "letting-depreciation", rule("§7 Abs. 4 Satz 1 Nr. 2 EStG", (p, f) => straightLinePart(p, f))),
  line("v-afa-declining", "Depreciation, declining balance (option)",
    "A fixed percentage of what is left of the building's value each year, offered for new homes in the EU and EEA. An alternative to the straight-line line: pick one.",
    "letting-depreciation", rule("§7 Abs. 5a EStG", (p, f) => decliningPart(p, f), "EU_EEA")),
  line("v-afa-special", "Special depreciation for new rental flats",
    "An extra yearly write-off for new rental flats that meet an energy standard and a cost cap, on top of the ordinary depreciation.",
    "letting-special", rule("§7b EStG", (p, f) => specialPart(p, f), "EU_EEA")),
  line("v-maintenance", "Repairs and maintenance paid in the year",
    "Work that keeps the property as it was, deducted in the year it was paid.",
    "letting-costs", rule("§9 Abs. 1 Satz 1 EStG, §11 Abs. 2 EStG", (p) => costLine(p, "repair", [
      "Work within three years of purchase that comes to more than 15% of the building cost is capitalised instead (§6 Abs. 1 Nr. 1a EStG); Khipu does not test it.",
    ]))),
  line("v-property-tax", "Property tax (Grundsteuer)",
    "The yearly public charge on owning the property.",
    "letting-costs", rule("§9 Abs. 1 Satz 3 Nr. 2 EStG, §11 Abs. 2 EStG", (p) => costLine(p, "property-tax"))),
  line("v-service-charges", "Service charges and management costs",
    "What you pay the owners' association or a manager to run the building, other than the part you pass on to tenants.",
    "letting-costs", rule("§9 Abs. 1 Satz 1 EStG, §11 Abs. 2 EStG", (p) => costLine(p, "service-charge", [
      "The share paid into the building's reserve counts only when it is spent (BFH IX R 19/24); Khipu cannot see the split, so remove it with a Line override.",
      "A part you pass on to tenants belongs on the form's line for passed-on costs instead.",
    ]))),
  line("v-prelet-costs", "Costs before the first letting",
    "Costs paid for a property you have not yet let, deductible when you can show you meant to let it.",
    "letting-prelet", rule("§9 Abs. 1 Satz 1 EStG; BFH IX R 47/99", (p) => preLettingPart(p))),
];

/** Where each line sits on the 2025 form, read from the official Anlage V (2025). Other years are not declared. */
export const ANLAGE_V_2025: Record<string, LinePlacement> = {
  "v-interest": { line: 46, official: "Schuldzinsen (ohne Tilgungsbeträge), durch direkte Zuordnung ermittelt" },
  "v-financing-costs": { line: 49, official: "Geldbeschaffungskosten, durch direkte Zuordnung ermittelt" },
  "v-afa-linear": { line: 33, official: "Absetzung für Abnutzung für Gebäude, durch direkte Zuordnung ermittelt: 1 = linear" },
  "v-afa-declining": { line: 33, official: "Absetzung für Abnutzung für Gebäude, durch direkte Zuordnung ermittelt: 2 = degressiv" },
  "v-afa-special": { line: 36, official: "Sonderabschreibung für Mietwohnungsneubau nach § 7b EStG, durch direkte Zuordnung ermittelt" },
  "v-maintenance": { line: 55, official: "2025 voll abzuziehende Erhaltungsaufwendungen, durch direkte Zuordnung ermittelt" },
  "v-property-tax": { line: 73, official: "Umgelegte Kosten (z. B. Grundsteuer ...), durch direkte Zuordnung ermittelt" },
  "v-service-charges": { line: 76, official: "Nicht umgelegte Kosten (z. B. Verwaltungskosten ...), durch direkte Zuordnung ermittelt" },
};

export const ANLAGE_V_DOCUMENTS: Record<string, TaxDocument[]> = {
  "letting-interest": [
    { key: "loan-interest-statement", label: "The lender's annual statement of interest paid",
      why: "Checks the interest debits you recorded against what the lender says it charged." },
  ],
  "letting-costs": [
    { key: "cost-invoices", label: "Invoices and proof of payment for the year's costs",
      why: "A cost counts in the year it was paid, and the tax office may ask for the invoice and the debit." },
  ],
  "letting-depreciation": [
    { key: "purchase-contract", label: "The purchase contract with its land and building split",
      why: "Only the building depreciates, and the contract's allocation is the strongest evidence of the split." },
    { key: "completion-evidence", label: "Evidence of when the building was completed",
      why: "The completion date decides the straight-line rate and whether declining balance is offered." },
  ],
  "letting-special": [
    { key: "special-depreciation-evidence", label: "Building permit, efficiency-house certificate and cost statement",
      why: "§7b needs the permit date, an Effizienzhaus 40 certificate with the QNG seal and the construction cost per square metre." },
  ],
  "letting-prelet": [
    { key: "cost-invoices", label: "Invoices and proof of payment for the year's costs",
      why: "A cost counts in the year it was paid, and the tax office may ask for the invoice and the debit." },
    { key: "intent-to-let", label: "Evidence you meant to let before the first tenant",
      why: "Costs before the first letting are deductible only with provable intent to let: adverts, an agent's mandate, viewings, correspondence with prospects." },
  ],
};
