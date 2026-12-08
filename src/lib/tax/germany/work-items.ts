/* ---------------------------------------------------------------------------
   ANLAGE N'S WORK-ITEM LINES, THE GERMAN PACK'S EMPLOYMENT READING (#60,
   ADR-0037, spec #55 with its amendment). Pure: facts in, Form inputs out. The
   Tax service reads the reader's confirmed Work expenses once (`WorkExpenseFact`,
   converted at each purchase's own date) and every rule here is arithmetic over
   them. The rules are the dated, cited parameters of `work-expenses.ts` (#56);
   where one of them is not verified, THIS FILE WITHHOLDS rather than assume.

   WHAT A WORK ITEM IS, IN THREE STEPS, each a statute or a letter, never a habit:

   1. THE LIMIT IS TESTED ON THE PRICE WITHOUT VAT AND THE DEDUCTION IS WHAT WAS
      PAID (R 9.12 Satz 1 LStR). At or under the limit of the purchase year (800
      euros, 410 for 2017) the whole cost is taken in the year bought. The limit is
      tested on the WHOLE price before the work share, because §6 Abs. 2 Satz 1
      speaks of the cost of the asset and the share only decides how much of the
      cost is deductible; the sources read say nothing about a share lowering the
      price tested, and that reading is the statute's own words.
   2. A COMPUTER ITEM ABOVE THE LIMIT HAS A VERIFIED ONE-YEAR LIFE (BMF
      22.02.2022, Rz. 1, 3 and 7, from the Tax year 2021), taken in full in the
      purchase year with no one-twelfth cut (Rz. 1.4, a non-objection). It covers
      the computer kinds only: hardware, peripherals and software.
   3. ANYTHING ELSE ABOVE THE LIMIT IS SPREAD over its useful life in equal annual
      amounts, the purchase year cut by one twelfth for each full month before the
      month of purchase (§7 Abs. 1 Sätze 1 and 4 EStG). The useful life of those
      kinds is NOT verified, so it comes from the reader (`usefulLifeYears`) or the
      line is withheld naming the item.

   THE VAT RATE ONLY MATTERS IN A BAND. A price at or under the limit passes on
   the limit alone (net is never above gross), and one over the limit plus the
   standard VAT is over it whatever the rate. Between the two the net price
   decides, and Khipu does not hold it: it takes the STANDARD rate in force on the
   purchase date (`standardVatRateOn`, verified), SAYS it assumed the price carried
   VAT at that rate, and withholds a kind whose goods usually carry the reduced
   rate (books), because there the standard rate does not decide.

   A PERIPHERAL AND SOFTWARE SKIP THE LIMIT. Whether a peripheral can be a
   low-value good on its own is unverified (`peripheral-as-low-value-good`), and
   software is no movable asset in the statute's sense, so neither is tested
   against the limit. From 2021 the one-year life gives the same figure at every
   price, and before 2021 they are withheld: the unverified step is never taken.

   ONE WITHHELD ITEM WITHHOLDS THE LINE IT WOULD BE SUMMED ON. A total of the
   items Khipu could price, shown as the line's figure, is the confident partial
   sum the product exists to refuse (the portfolio does the same with an unpriced
   position). The cause names the item, and the receipt of every item the line
   rests on is listed whether or not its figure is known yet.

   WHAT IS NOT HERE: the form's line numbers (the 2025 Anlage N was not read, and
   a year's numbers are never lent), whether the form takes cents on these lines,
   a statement of tax saved (ADR-0036), and any model: a model proposed the item
   kind, and the reader confirmed it.
--------------------------------------------------------------------------- */

import { money } from "@/lib/format";
import { round2 } from "@/lib/utils";
import {
  GERMAN_WORK_EXPENSE_RULES, standardVatRateOn, workItemLimitFor,
} from "./work-expenses";
import type {
  FormInput, FormLine, FormRule, TaxDocument, TaxFacts, WithheldCause, WorkExpenseFact, WorkItemKind,
} from "../types";

export { standardVatRateOn };

const eur = (n: number) => money(n, "EUR", { decimals: true });
const pct = (fraction: number) => `${round2(fraction * 100)}%`;
const yearOf = (d: string) => Number(d.slice(0, 4));
const monthOf = (d: string) => Number(d.slice(5, 7));

/* ============================== the parameters ============================== */

/** The verified one-year life and the first Tax year it applies from, read off the #56 rows so nothing is declared twice. */
const lifeRule = GERMAN_WORK_EXPENSE_RULES.find((r) => r.key === "computer-useful-life-years");
const COMPUTER_LIFE_YEARS = typeof lifeRule?.value === "number" && lifeRule.status === "verified" ? lifeRule.value : null;
const COMPUTER_LIFE_FROM = Number(lifeRule?.effectiveFrom ?? Number.NaN);
const BMF_LETTER = "BMF letter of 22.02.2022 (BStBl I S. 187), Rz. 1 and 7";
const BMF_NON_OBJECTION = "BMF letter of 22.02.2022, Rz. 1.4";
const R_9_12 = "R 9.12 Satz 1 LStR";

/**
 * The closed list a reader and a model pick an item kind from. A life is declared only where a primary
 * source gave it (`computer-useful-life-years`); every other kind is `null`, so an item of it above the limit is
 * withheld until the reader gives a life (`other-item-kind-useful-lives`).
 */
export const GERMAN_WORK_ITEM_KINDS: WorkItemKind[] = [
  { key: "computer-hardware", label: "Computer hardware", hint: "notebook, desktop computer, workstation, docking station, external drive", usefulLifeYears: COMPUTER_LIFE_YEARS },
  { key: "peripheral", label: "Computer peripheral", hint: "monitor, keyboard, mouse, webcam, headset, printer", usefulLifeYears: COMPUTER_LIFE_YEARS },
  { key: "software", label: "Software", hint: "operating system or application software", usefulLifeYears: COMPUTER_LIFE_YEARS },
  { key: "furniture", label: "Furniture", hint: "desk, chair, shelving", usefulLifeYears: null },
  { key: "work-clothing", label: "Typical work clothing", hint: "uniform, safety shoes, protective clothing", usefulLifeYears: null },
  { key: "literature", label: "Professional literature", hint: "books, journals", usefulLifeYears: null, reducedVat: true },
  { key: "tools", label: "Tools and equipment", hint: "hand tools, instruments", usefulLifeYears: null },
  { key: "other", label: "Something else for work", hint: "anything that fits none of the above", usefulLifeYears: null },
];

/** Kinds the BMF letter names (Rz. 2 to 5), whose verified life is the one-year life. */
const COMPUTER_KINDS = new Set(["computer-hardware", "peripheral", "software"]);
/** Kinds never tested against the limit, for the reason in the header. */
const SKIPS_LIMIT = new Set(["peripheral", "software"]);

const kindOf = (key: string | null): WorkItemKind | null => GERMAN_WORK_ITEM_KINDS.find((k) => k.key === key) ?? null;

/* ============================== statute, pure ============================== */

type LineId = "full" | "depreciation";

type Outcome =
  | { kind: "none" }
  | { kind: "slice"; line: LineId; amount: number; steps: string[]; cites: string[] }
  | { kind: "withheld"; lines: LineId[]; cause: WithheldCause };

const none: Outcome = { kind: "none" };

/**
 * The months of a spread item that fall in each Tax year, from the purchase year on.
 * The month of purchase counts whole, so a purchase in `month` has `13 - month` months in its year
 * (§7 Abs. 1 Satz 4 EStG: one twelfth less per FULL month BEFORE the month of purchase); the rest run at
 * twelve a year until the life's months are used up.
 */
export function spreadMonths(date: string, lifeYears: number): Array<{ year: number; months: number }> {
  const total = lifeYears * 12;
  const out: Array<{ year: number; months: number }> = [];
  let used = 0;
  for (let y = yearOf(date); used < total; y++) {
    const months = Math.min(y === yearOf(date) ? 13 - monthOf(date) : 12, total - used);
    out.push({ year: y, months });
    used += months;
  }
  return out;
}

/**
 * Each Tax year's slice of a spread cost, to the cent, the LAST year taking what is left so the slices add to
 * the cost exactly: rounding each year alone would drift by a cent on a schedule that is meant to end at the price.
 */
export function spreadSlices(cost: number, date: string, lifeYears: number): Array<{ year: number; months: number; amount: number }> {
  const months = spreadMonths(date, lifeYears);
  const total = lifeYears * 12;
  let taken = 0;
  return months.map((m, i) => {
    const amount = i === months.length - 1 ? round2(cost - taken) : round2((cost * m.months) / total);
    taken = round2(taken + amount);
    return { ...m, amount };
  });
}

const about = (i: WorkExpenseFact): WithheldCause["about"] => ({ kind: "purchase", id: String(i.transactionId), name: i.name });

const employmentLink = (year: number): WithheldCause["fix"] => ({
  kind: "link", href: `/tax/${year}/employment`, label: "Give the item a useful life on the Employment reading",
});

function withhold(i: WorkExpenseFact, lines: LineId[], text: string, fix?: WithheldCause["fix"]): Outcome {
  return { kind: "withheld", lines, cause: { about: about(i), text, ...(fix ? { fix } : {}) } };
}

/** What one Work expense contributes to one Tax year: nothing, a slice on a line, or a reason it cannot be stated. */
function outcomeOf(i: WorkExpenseFact, year: number): Outcome {
  const y = yearOf(i.date);
  if (year < y) return none;
  const both: LineId[] = ["full", "depreciation"];

  /* A WITHHELD PURCHASE SPEAKS IN ITS OWN YEAR AND IN NO LATER ONE, unless a slice could still fall there. Only the
     depreciation line has a later year, and only for an item known to spread: one the reader gave a useful life that
     reaches `year`. Every other withholding below is about the purchase (no rate to convert it, no limit to judge it
     by, a band the net price cannot settle), and it was here that a 50 USD mouse with no stored rate withheld both
     work lines and the wage request in every later year, asking for a receipt's worth of work on a purchase that
     can have no later slice. The two over-limit branches at the foot keep withholding because there the slices
     would fall in the later years and the life is what is missing. */
  const spreadsHere = !!i.usefulLifeYears && year > y && spreadMonths(i.date, i.usefulLifeYears).some((m) => m.year === year);
  const withholdHere = (lines: LineId[], text: string, fix?: WithheldCause["fix"]): Outcome =>
    year === y ? withhold(i, lines, text, fix)
      : spreadsHere ? withhold(i, ["depreciation"], text, fix) : none;

  if (i.fxGap) return withholdHere(both, `${i.name}: ${i.fxGap}.`);
  const kind = kindOf(i.itemKind);
  const share = i.workShare;
  const shareStep = `Work share ${pct(share)}: ${eur(i.amount)} x ${pct(share)} = ${eur(round2(i.amount * share))}.`;
  const deduction = round2(i.amount * share);

  /* A PERIPHERAL OR SOFTWARE SKIPS THE LIMIT (header). */
  const computer = kind !== null && COMPUTER_KINDS.has(kind.key);
  const lifeApplies = COMPUTER_LIFE_YEARS !== null && y >= COMPUTER_LIFE_FROM;
  const oneYear = (why: string): Outcome => year > y ? none : {
    kind: "slice", line: "depreciation", amount: deduction,
    steps: [
      `${i.name}: paid ${eur(i.amount)} on ${i.date}, ${why}`,
      `The one-year useful life the BMF letter allows for computer hardware, software and their peripherals applies (${BMF_LETTER}), `
        + `so the whole cost is taken in the year bought, with no one-twelfth cut for the months before ${i.date.slice(0, 7)} (${BMF_NON_OBJECTION}).`,
      shareStep,
    ],
    cites: [BMF_LETTER, BMF_NON_OBJECTION],
  };
  const noComputerLife = (): Outcome => withholdHere(["depreciation"],
    `${i.name} is ${kind!.label.toLowerCase()} bought in ${y}, and the one-year useful life applies from ${COMPUTER_LIFE_FROM}. `
      + `No useful life is verified for an earlier purchase.`, employmentLink(year));

  if (kind && SKIPS_LIMIT.has(kind.key) && !i.usefulLifeYears) {
    return lifeApplies
      ? oneYear("a kind not tested against the limit: whether it can be a low-value good on its own is not settled, and the result is the same at every price.")
      : noComputerLife();
  }

  /* THE LIMIT, BY THE YEAR OF PURCHASE. */
  const limit = workItemLimitFor(y);
  if (!limit) {
    return withholdHere(both, `${i.name}: no low-value limit is declared for purchases in ${y}, so it cannot be judged against one.`);
  }
  const rate = standardVatRateOn(i.date);
  if (!kind || !SKIPS_LIMIT.has(kind.key)) {
    const limitText = `${eur(limit.amount)} for purchases in ${y}`;
    if (i.amount <= limit.amount) {
      return year > y ? none : {
        kind: "slice", line: "full", amount: deduction,
        steps: [
          `${i.name}: paid ${eur(i.amount)} on ${i.date}, at or under the limit of ${limitText}, so it is taken in full in the year bought.`,
          shareStep,
        ],
        cites: [R_9_12, limit.authority],
      };
    }
    if (!rate) {
      return withholdHere(both, `${i.name}: no VAT rate is declared for ${i.date}, and the net price decides whether it is under the limit.`);
    }
    const band = limit.amount * (1 + rate.pct / 100);
    if (i.amount <= band) {
      if (kind?.reducedVat) {
        return withholdHere(both,
          `${i.name} costs ${eur(i.amount)}, within the VAT band of the ${limitText} limit, and ${kind.label.toLowerCase()} usually carry a reduced VAT rate `
            + `that the date does not give, so the net price cannot be judged on the standard rate.`);
      }
      const net = round2(i.amount / (1 + rate.pct / 100));
      return year > y ? none : {
        kind: "slice", line: "full", amount: deduction,
        steps: [
          `${i.name}: paid ${eur(i.amount)} on ${i.date}, over the limit of ${limitText} as a gross price.`,
          `The limit is tested without VAT (${R_9_12}): at the ${rate.pct}% standard rate in force that day the price is ${eur(net)}, at or under the limit, so it is taken in full in the year bought.`,
          "This assumes the price carried German VAT at that rate. The receipt shows the VAT: if it shows none, or a reduced rate, enter your own figure.",
          `What is deducted is the price you paid, with VAT. ${shareStep}`,
        ],
        cites: [R_9_12, limit.authority, rate.authority],
      };
    }
  }

  /* OVER THE LIMIT: THE LIFE. */
  const life = i.usefulLifeYears;
  if (!life) {
    if (computer && lifeApplies) return oneYear(`over the limit of ${eur(limit.amount)} for purchases in ${y}.`);
    if (computer) return noComputerLife();
    if (!kind) {
      return withhold(i, ["depreciation"],
        `${i.name} cost more than the low-value limit and ${i.itemKind ? `its item kind (${i.itemKind}) is not on the pack's list` : "it has no item kind"}, so no useful life applies.`,
        employmentLink(year));
    }
    return withhold(i, ["depreciation"],
      `${i.name} cost ${eur(i.amount)}, more than the low-value limit, and ${kind.label.toLowerCase()} have no useful life verified, so it has no useful life to spread over.`,
      employmentLink(year));
  }
  const slice = spreadSlices(deduction, i.date, life).find((s) => s.year === year);
  if (!slice) return none;
  const total = life * 12;
  return {
    kind: "slice", line: "depreciation", amount: slice.amount,
    steps: [
      `${i.name}: paid ${eur(i.amount)} on ${i.date}, over the limit of ${eur(limit.amount)} for purchases in ${y}, so it is spread over its useful life of ${life} ${life === 1 ? "year" : "years"} (your figure).`,
      `Bought in ${y}, the month of purchase counts whole: ${spreadMonths(i.date, life)[0]!.months} of ${total} months fall in ${y}, then twelve a year.`,
      shareStep,
      `${slice.months} of ${total} months fall in ${year}: ${eur(deduction)} x ${slice.months}/${total} = ${eur(slice.amount)}`
        + `${slice.amount === round2((deduction * slice.months) / total) ? "" : " (the last year takes what is left, so the slices add up to the cost)"}.`,
    ],
    cites: ["§9 Abs. 1 Satz 3 Nr. 7 Satz 1 EStG", "§7 Abs. 1 Sätze 1 and 4 EStG", R_9_12],
  };
}

/* ============================== assembling a line ============================== */

/** The items with something to say in a year, each with its outcome, and the one read the lines share. */
async function outcomes(facts: TaxFacts): Promise<Array<{ item: WorkExpenseFact; outcome: Outcome }>> {
  const items = await facts.workExpenses();
  return items.map((item) => ({ item, outcome: outcomeOf(item, facts.year) })).filter((o) => o.outcome.kind !== "none");
}

const subjectOf = (i: WorkExpenseFact) => ({ kind: "work-expense" as const, id: String(i.transactionId), name: i.name });

async function workLine(facts: TaxFacts, line: LineId): Promise<FormInput> {
  const all = await outcomes(facts);
  const mine = all.filter(({ outcome }) =>
    outcome.kind === "slice" ? outcome.line === line : outcome.kind === "withheld" && outcome.lines.includes(line));
  if (!mine.length) return { kind: "absent" };
  const documentSubjects = mine.map(({ item }) => subjectOf(item));
  const stopped = mine.filter(({ outcome }) => outcome.kind === "withheld");
  if (stopped.length) {
    return {
      kind: "withheld",
      causes: stopped.map(({ outcome }) => (outcome as Extract<Outcome, { kind: "withheld" }>).cause),
      documentSubjects,
    };
  }
  const slices = mine.map(({ item, outcome }) => ({ item, slice: outcome as Extract<Outcome, { kind: "slice" }> }));
  const value = round2(slices.reduce((n, s) => n + s.slice.amount, 0));
  return {
    kind: "known", value,
    workings: [
      ...slices.flatMap((s) => s.slice.steps),
      ...(slices.length > 1 ? [`${slices.length} items, ${eur(value)} in all.`] : []),
    ],
    sources: slices.map((s) => ({ label: s.item.name, amount: s.slice.amount })),
    authorities: [...new Set(slices.flatMap((s) => s.slice.cites))],
    documentSubjects,
  };
}

/** A wage line is the reader's copy of their employer's statement; Khipu derives none of it. */
async function wageLine(facts: TaxFacts, what: string): Promise<FormInput> {
  /* ONLY WHEN ANLAGE N IS IN PLAY FOR THE YEAR, because silence is a valid output: a reader with no Work expense
     has asked Khipu nothing about employment, and a line asking for a certificate would be one more thing to do. */
  if (!(await outcomes(facts)).length) return { kind: "absent" };
  return {
    kind: "withheld",
    causes: [{
      about: null,
      text: `Khipu holds no wage Source, so ${what} is not derived: it is copied from your Lohnsteuerbescheinigung.`,
      fix: { kind: "override", label: "Copy it from your Lohnsteuerbescheinigung" },
    }],
  };
}

function rule(authority: string, derive: (facts: TaxFacts) => Promise<FormInput>): FormRule {
  return { authority, derive };
}

export const ANLAGE_N_LINES: FormLine[] = [
  {
    key: "n-work-items-full", form: "N",
    plain: "Work items taken in full the year you bought them",
    explanation: "Things you bought for your job that cost no more than the low-value limit, without VAT. You deduct what you paid, at the share that was for work, in the year you bought them.",
    kind: "work-items",
    rule: rule("§9 Abs. 1 Satz 3 Nr. 6 EStG, §6 Abs. 2 Satz 1 EStG via Nr. 7 Satz 2", (f) => workLine(f, "full")),
  },
  {
    key: "n-work-items-depreciation", form: "N",
    plain: "Depreciation of work items over the limit",
    explanation: "The yearly share of a work item that cost more than the low-value limit, spread over its useful life. A computer item may be taken in full in the year you bought it.",
    kind: "work-items",
    rule: rule("§9 Abs. 1 Satz 3 Nr. 7 Satz 1 EStG, §7 Abs. 1 EStG", (f) => workLine(f, "depreciation")),
  },
  {
    key: "n-wages-gross", form: "N",
    plain: "Gross wages",
    explanation: "What your employer paid you in the year before any deduction, as printed on the Lohnsteuerbescheinigung.",
    kind: "wage-certificate", figureFrom: "lohnsteuerbescheinigung",
    rule: rule("§19 Abs. 1 EStG", (f) => wageLine(f, "the gross wage")),
  },
  {
    key: "n-wage-tax", form: "N",
    plain: "Wage tax withheld",
    explanation: "The income tax your employer withheld from your wages in the year, as printed on the Lohnsteuerbescheinigung.",
    kind: "wage-certificate", figureFrom: "lohnsteuerbescheinigung",
    rule: rule("§38 Abs. 1 EStG", (f) => wageLine(f, "the wage tax withheld")),
  },
];

export const ANLAGE_N_DOCUMENTS: Record<string, TaxDocument[]> = {
  "work-items": [
    {
      key: "work-expense-receipt", per: "work-expense",
      label: "Receipt or invoice for the purchase",
      why: "The tax office may ask for proof of what you paid and when, and a later year's slice rests on the same receipt.",
    },
  ],
  "wage-certificate": [
    {
      key: "lohnsteuerbescheinigung",
      label: "Lohnsteuerbescheinigung from your employer",
      why: "The wage lines of Anlage N are copied from it. Khipu derives none of them.",
    },
  ],
};
