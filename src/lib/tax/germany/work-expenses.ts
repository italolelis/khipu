/* ---------------------------------------------------------------------------
   THE GERMAN RULES BEHIND A WORK EXPENSE, AS DATED, CITED PARAMETERS (#56,
   ADR-0037). DATA ONLY: nothing here computes a figure. The arithmetic (the limit
   test, the pro rata, each year's slice) is written from these in a later issue, so
   that a rule changing is a row edited here and not a formula hunted for.

   EVERY ROW CARRIES ITS SOURCE AND THE DAY IT WAS READ, because these were first
   RECALLED, not read (ADR-0037 § Consequences), and a recalled rule is the failure
   this product exists to avoid. The reading is `docs/research/work-expenses-germany-
   research.md`, with each quote and its URL; this file is its summary and the note
   wins where they differ.

   A RULE THAT COULD NOT BE CONFIRMED IS A ROW THAT SAYS SO, with no value, not a
   row filled from memory. Arithmetic that needs one of them must withhold with the
   reason (AGENTS.md § A figure that is not there says why) and never assume. The
   `unverified` rows are the work list.

   WHERE A SOURCE DISAGREED WITH THE SPEC the pack follows the source and the spec
   is amended (#55): the monthly pro rata does not apply to a computer item taken at
   the one-year life (`computer-life-taken-in-purchase-year`), and the net/gross
   band the spec withheld is settled by R 9.12 (`low-value-test-basis`).

   THE LIMIT IS KEYED BY THE YEAR OF PURCHASE and not by the year of filing: it
   turns on the date of acquisition (§52 Abs. 12 Satz 11 EStG), and a purchase on
   31 December 2017 sits under the old figure however late it is declared.
--------------------------------------------------------------------------- */

import type { DatedLimit, SourcedRule } from "../types";

/** The day every row below was read on its source. */
const READ_ON = "2026-12-08";

const GESETZE = "https://www.gesetze-im-internet.de/estg";
const LSTH_9_12 =
  "https://lsth.bundesfinanzministerium.de/lsth/2026/A-Einkommensteuergesetz/II-Einkommen-2-24b/" +
  "4-Ueberschuss-d-Einnahmen-ueber-die-Werbungsk-8-9a/Paragraf-9";
const BMF_2022_LETTER = "https://esth.bundesfinanzministerium.de/esth/2024/C-Anhaenge/Anhang-01/V/anhang-1-V.html";

export const WORK_ITEM_LIMIT_KEY = "work-item-low-value-limit";

/**
 * The low-value limit for one work item, euro, by the year it was bought.
 *
 * 800: §6 Abs. 2 Satz 1 EStG, applied to employees by §9 Abs. 1 Satz 3 Nr. 7 Satz 2,
 * for goods acquired after 31 December 2017 (§52 Abs. 12 Satz 11; LStH 2026 H 9.12
 * "800 € (für Anschaffungen nach dem 31.12.2017)").
 *
 * 410: the figure before, from Bundestag Drucksache 18/12128 ("410 Euro" replaced by
 * "800 Euro") and the LStH 2017 H 9.12. DECLARED FOR 2017 ONLY: nothing read says
 * when 410 began, so no earlier year has a figure and a purchase from one is withheld
 * rather than compared against today's. Years after 2026 are not declared either.
 */
export const GERMAN_WORK_LIMITS: DatedLimit[] = [
  { key: WORK_ITEM_LIMIT_KEY, year: 2017, amount: 410, authority: "§6 Abs. 2 Satz 1 EStG, before the change for goods acquired after 31.12.2017 (BT-Drs. 18/12128; LStH 2017 H 9.12)" },
  ...[2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map((year) => ({
    key: WORK_ITEM_LIMIT_KEY, year, amount: 800,
    authority: "§6 Abs. 2 Satz 1 EStG via §9 Abs. 1 Satz 3 Nr. 7 Satz 2; §52 Abs. 12 Satz 11",
  })),
];

/** The limit for a year of purchase, or null when none is declared. A lookup, not arithmetic. */
export function workItemLimitFor(year: number): { amount: number; authority: string } | null {
  const l = GERMAN_WORK_LIMITS.find((x) => x.key === WORK_ITEM_LIMIT_KEY && x.year === year);
  return l ? { amount: l.amount, authority: l.authority } : null;
}

export const GERMAN_WORK_EXPENSE_RULES: SourcedRule[] = [
  {
    key: "low-value-test-basis",
    status: "verified",
    value: "net-of-vat",
    authority: "R 9.12 Satz 1 LStR",
    url: `${LSTH_9_12}/r-9-12.html`,
    checked: READ_ON,
    note: "The limit is tested on the amount \"ausschl. der Umsatzsteuer\". The statute's own " +
      "words (§6 Abs. 2 Satz 1 with §9b Abs. 1) reduce the cost only by VAT the buyer CAN deduct, " +
      "which an employee cannot, so on the statute alone the test would be on the gross price. " +
      "The pack follows the administrative rule, which binds the tax office; an item whose net " +
      "is at or under the limit and whose gross is over it rests on R 9.12, not on the statute.",
  },
  {
    key: "deduction-basis",
    status: "verified",
    value: "gross-as-paid",
    authority: "R 9.12 Satz 1 LStR",
    url: `${LSTH_9_12}/r-9-12.html`,
    checked: READ_ON,
    note: "What is deducted is the cost \"einschl. der Umsatzsteuer\", the amount the employee paid.",
  },
  {
    key: "spread-purchase-year-pro-rata",
    status: "verified",
    value: "one-twelfth-less-per-full-month-before-the-month-of-purchase",
    authority: "§7 Abs. 1 Satz 4 EStG",
    url: `${GESETZE}/__7.html`,
    checked: READ_ON,
    note: "For an item spread over its useful life: the purchase year's amount falls by one " +
      "twelfth for each FULL month before the month of purchase. Not applied to a computer " +
      "item taken at the one-year life, see `computer-life-taken-in-purchase-year`.",
  },
  {
    key: "computer-useful-life-years",
    status: "verified",
    value: 1,
    effectiveFrom: "2021",
    authority: "BMF letter 22.02.2022 (BStBl I S. 187), Rz. 1, 6 and 7; replaces the letter of 26.02.2021",
    url: BMF_2022_LETTER,
    checked: READ_ON,
    note: "A PERMISSION (\"kann ... zugrunde gelegt werden\"), so the reader may take another " +
      "life. Covers employees (Rz. 1.3: §9 Abs. 1 Satz 3 Nr. 7 Satz 1 applies to Überschusseinkünfte) " +
      "from the Veranlagungszeitraum 2021 (Rz. 7), the first Tax year. `effectiveFrom` is " +
      "that year. Goods bought earlier may be moved to it from 2021 on (Rz. 6); that is the " +
      "reader's call and is not modelled.",
  },
  {
    key: "computer-life-scope",
    status: "verified",
    value: [
      "computer", "desktop-computer", "notebook-computer", "desktop-thin-client", "workstation",
      "docking-station", "external-storage", "small-scale-server", "external-power-supply",
      "peripheral", "software",
    ],
    authority: "BMF letter 22.02.2022, Rz. 2 to 5",
    url: BMF_2022_LETTER,
    checked: READ_ON,
    note: "Peripherals are in scope: input devices (keyboard, mouse, webcam, microphone, " +
      "headset), external storage, and output devices including the monitor (\"Computer-" +
      "Bildschirm oder auch Monitor oder Display\"), speakers and printers; the peripherals list " +
      "is open (Rz. 4), the hardware list exhaustive. Software is operating and application " +
      "software for data entry and processing (Rz. 5). Rz. 4 conditions the listed hardware on " +
      "the maker's labelling duty under EU Regulation 617/2013, a fact about the product that " +
      "Khipu does not hold, so the reader confirms the kind.",
  },
  {
    key: "computer-life-taken-in-purchase-year",
    status: "verified",
    value: true,
    authority: "BMF letter 22.02.2022, Rz. 1.4",
    url: BMF_2022_LETTER,
    checked: READ_ON,
    note: "\"Es wird nicht beanstandet, wenn abweichend zu § 7 Absatz 1 Satz 4 EStG die " +
      "Abschreibung im Jahr der Anschaffung oder Herstellung in voller Höhe vorgenommen wird.\" " +
      "A non-objection, not a statute: for a computer item at the one-year life the whole " +
      "cost may be taken in the purchase year with no one-twelfth reduction. Contradicts the " +
      "spec's pro rata for this kind; amended on #55.",
  },
  {
    key: "pc-private-use-harmless-share",
    status: "verified",
    value: 0.1,
    authority: "H 9.12 LStH, \"Ein privat angeschaffter und in der privaten Wohnung aufgestellter PC\"",
    url: `${LSTH_9_12}/h-9-12.html`,
    checked: READ_ON,
    note: "\"Eine private Mitbenutzung ist unschädlich, soweit sie einen Nutzungsanteil von " +
      "etwa 10 % nicht übersteigt.\" About 10 %, said of a PC only. It says the PC can still be " +
      "a work item; the next sentence says the cost of a mixed-use PC \"sind aufzuteilen\". " +
      "WHAT THE DEDUCTIBLE SHARE IS BELOW 10 % IS NOT STATED, see the next rule.",
  },
  {
    key: "minor-private-use-counts-as-full-work-use",
    status: "unverified",
    authority: "H 9.12 LStH cites BFH vom 19.02.2004, VI R 135/01 (BStBl II S. 958)",
    url: `${LSTH_9_12}/h-9-12.html`,
    checked: READ_ON,
    note: "NOT SETTLED. The handbook does not say that private use up to about 10 % leaves the " +
      "whole cost deductible, and gives \"ganz überwiegend\" no number. The ruling it cites was " +
      "not read from an official copy. Until it is, the reader states the work share and Khipu " +
      "assumes none (spec story 8).",
  },
  {
    key: "other-item-kind-useful-lives",
    status: "unverified",
    authority: "BMF, AfA-Tabelle für die allgemein verwendbaren Anlagegüter (not read)",
    url: "https://www.bundesfinanzministerium.de",
    checked: READ_ON,
    note: "NOT RESEARCHED. Only the computer hardware and software life is verified. A useful " +
      "life for furniture, tools, clothing, literature or any other kind is not declared, and " +
      "an item of such a kind is withheld with that reason rather than given a life from memory.",
  },
  {
    key: "peripheral-as-low-value-good",
    status: "unverified",
    authority: "§6 Abs. 2 Satz 2 and 3 EStG (\"selbständigen Nutzung\"); LStH 2017 H 9.12, dropped from LStH 2026",
    url: `${LSTH_9_12}/h-9-12.html`,
    checked: READ_ON,
    note: "The LStH 2017 said a PC system's peripherals are \"regelmäßig keine geringwertigen " +
      "Wirtschaftsgüter\"; the 2026 edition has no such sentence, and how the independent-use test " +
      "applies to a monitor was not researched. Moot where the one-year life is taken, " +
      "open otherwise.",
  },
  {
    key: "vat-rate-in-force",
    status: "verified",
    value: "standard rate 19% (§12 Abs. 1 UStG); 16% from 2020-07-01 to 2020-12-31 (§28 Abs. 1 UStG)",
    authority: "§12 Abs. 1 and §28 Abs. 1 UStG; R 9.12 LStR says only \"ausschl. der Umsatzsteuer\"",
    url: "https://www.gesetze-im-internet.de/ustg_1980/__28.html",
    checked: READ_ON,
    note: "Read on gesetze-im-internet.de: §12 Abs. 1 sets 19 % for every taxable supply and §28 " +
      "Abs. 1 applies 16 % from 1 July to 31 December 2020. §28, the list of time-limited " +
      "versions, names no other deviation from §12 Abs. 1, so 19 % is declared from 2017, the first year " +
      "with a limit; when the 19 % began is not on the page and is not claimed. ONLY THE STANDARD " +
      "RATE IS A FACT OF THE DATE. The reduced rate (7 %, or 5 % in the second half of 2020 under " +
      "§28 Abs. 2) belongs to the GOODS (§12 Abs. 2, Anlage 2), which a bank line does not say, " +
      "and a seller that charges no German VAT (small business, abroad) gives a price with none. So " +
      "the pack judges a price in the VAT band on the standard rate, SAYS that it assumed the price " +
      "carried VAT, and withholds a kind whose goods are usually reduced (books). The receipt shows " +
      "the VAT, and the reader's own figure outranks the pack's.",
  },
];

/**
 * The German standard VAT rate in force on a date, or null before the first declared year.
 *
 * A lookup, not arithmetic. `to: null` runs to the present: §12 Abs. 1 as read on
 * `READ_ON`. Years from 2017 only (see `vat-rate-in-force`).
 */
export const GERMAN_STANDARD_VAT: Array<{ from: string; to: string | null; pct: number; authority: string }> = [
  { from: "2017-01-01", to: "2020-06-30", pct: 19, authority: "§12 Abs. 1 UStG" },
  { from: "2020-07-01", to: "2020-12-31", pct: 16, authority: "§28 Abs. 1 UStG (temporary rate)" },
  { from: "2021-01-01", to: null, pct: 19, authority: "§12 Abs. 1 UStG" },
];

export function standardVatRateOn(date: string): { pct: number; authority: string } | null {
  const r = GERMAN_STANDARD_VAT.find((x) => date >= x.from && (x.to === null || date <= x.to));
  return r ? { pct: r.pct, authority: r.authority } : null;
}
