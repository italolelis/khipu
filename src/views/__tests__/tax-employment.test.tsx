import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, atReading, mockNavigation, pageContract, render, text } from "./render";
import type { TaxPack } from "@/services/tax";
import type { PackLine } from "@/lib/tax/pack";
import type { WorkExpensesList, WorkExpenseView } from "@/services/work-expenses";
import { GERMAN_WORK_ITEM_KINDS } from "@/lib/tax/germany/work-items";

mockNavigation("/tax/2025/employment");

const { TaxFiling } = await import("@/views/TaxFiling");
const { WorkExpenses } = await import("@/components/tax/WorkExpenses");
const { TaxOccupation } = await import("@/components/tax/TaxOccupation");

/* ---------------------------------------------------------------------------
   THE EMPLOYMENT READING AS IT RENDERS (#60): the page contract on a year with
   Work expenses and a year with none, a withheld work-item line saying why, the
   year's list with its useful life and undo, and the empty list saying where a
   purchase is marked. Invented figures only; the arithmetic is the German
   rules' own tests.
--------------------------------------------------------------------------- */

const line = (over: Partial<PackLine> & Pick<PackLine, "key">): PackLine => ({
  form: "N", line: null, earlier: null, official: null, plain: "Depreciation of work items over the limit",
  explanation: "The yearly share of a work item.", authority: "§9 Abs. 1 Satz 3 Nr. 7 Satz 1 EStG",
  derived: { kind: "known", value: 120, workings: ["Standing desk: 6 of 60 months"], sources: [{ label: "Standing desk", amount: 120 }] },
  override: null, figure: 120, provenance: "DERIVED", entered: false, needsReader: false, documents: [], cents: true, sinceFiling: null,
  lineKey: over.key, causes: [], figureFrom: null, crossCheck: null, ...over,
});

const pack = (lines: PackLine[]): Extract<TaxPack, { kind: "PACK" }> => ({
  kind: "PACK", year: 2025, state: "PREPARING", provisional: false,
  country: { code: "DE", name: "Germany" }, currency: "EUR", locale: "de-DE",
  residence: { country: "DE", source: "RECORDED", changedResidence: false },
  residenceChoices: [{ code: "DE", name: "Germany" }],
  forms: [{ key: "N", ref: "N", subject: null, name: "Anlage N", plain: "Employment", reading: "employment", lines, entered: 0, needsReader: 0 }],
  documents: [], entered: 0, total: lines.length, ready: lines.filter((l) => l.figure !== null).length, filing: null,
  workItemKinds: GERMAN_WORK_ITEM_KINDS, occupation: { confirmed: null, profile: null },
});

const expense = (over: Partial<WorkExpenseView> = {}): WorkExpenseView => ({
  transactionId: 1, year: 2025, state: "confirmed", itemKind: "furniture", workShare: 0.5, usefulLifeYears: null,
  author: "READER", formLine: null, basis: null, date: "2025-03-10", description: "Standing desk", counterparty: null, amount: -1200, currency: "EUR", ...over,
});

const list = (rows: WorkExpenseView[], over: Partial<WorkExpensesList> = {}): WorkExpensesList => ({
  year: 2025, rows, total: rows.length, next: null, page: 0, pageCount: 1, pageSize: 50, ...over,
});

const below = (l: WorkExpensesList) => <WorkExpenses year={2025} list={l} kinds={GERMAN_WORK_ITEM_KINDS} currency="EUR" />;

test("THE EMPLOYMENT READING KEEPS THE PAGE CONTRACT WITH A LINE, AND NAMES THE FORM AND ITS FIGURE", () => {
  atReading("");
  const html = render(<TaxFiling pack={pack([line({ key: "n-work-items-depreciation" })])} reading="employment" below={below(list([expense()]))} />);
  pageContract(html, "/tax/2025/employment");
  const t = text(html);
  assert.match(t, /Anlage N/);
  assert.match(t, /Depreciation of work items over the limit/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("A WITHHELD WORK-ITEM LINE SAYS WHICH ITEM STOPPED IT AND POINTS AT WHERE TO GIVE A LIFE", () => {
  atReading("");
  const withheld = line({
    key: "n-work-items-depreciation", figure: null, provenance: "WITHHELD", needsReader: true,
    derived: { kind: "withheld", causes: [{
      about: { kind: "purchase", id: "1", name: "Standing desk" },
      text: "Standing desk cost 1,200.00, more than the low-value limit, and furniture have no useful life verified, so it has no useful life to spread over.",
      fix: { kind: "link", href: "/tax/2025/employment", label: "Give the item a useful life on the Employment reading" },
    }] },
    causes: [{
      about: { kind: "purchase", id: "1", name: "Standing desk" },
      text: "Standing desk cost 1,200.00, more than the low-value limit, and furniture have no useful life verified, so it has no useful life to spread over.",
      fix: { kind: "link", href: "/tax/2025/employment", label: "Give the item a useful life on the Employment reading" },
    }],
  });
  const t = text(render(<TaxFiling pack={pack([withheld])} reading="employment" below={below(list([expense()]))} />));
  assert.match(t, /Standing desk/);
  assert.match(t, /no useful life/);
});

test("THE LIST SHOWS EACH PURCHASE WITH ITS KIND, SHARE AND USEFUL LIFE, AND ASKS FOR NONE WHERE NONE IS VERIFIED", () => {
  atReading("");
  const html = render(below(list([
    expense({ transactionId: 1 }),
    expense({ transactionId: 2, description: "Notebook", itemKind: "computer-hardware", workShare: 1, amount: -1500 }),
    expense({ transactionId: 3, description: "Bookcase", usefulLifeYears: 8 }),
  ])));
  const t = text(html);
  assert.match(t, /Standing desk/);
  assert.match(t, /Furniture · 50% for work/);
  assert.match(t, /None verified/, "furniture has no verified life");
  assert.match(t, /1 year, the pack's/, "a computer item has the one-year life");
  assert.match(t, /8 years, yours/, "the reader's own life is marked as theirs");
  assert.equal((html.match(/aria-label="Undo the Work expense/g) ?? []).length, 3);
  assert.equal((html.match(/aria-label="Useful life in years for/g) ?? []).length, 3);
});

test("A LONG LIST IS A DATABASE PAGE: THE COUNT IS THE YEAR'S, AND THE PAGE IS NAMED", () => {
  atReading("");
  const t = text(render(below(list([expense()], { total: 120, page: 1, pageCount: 3, pageSize: 50 }))));
  assert.match(t, /2 \/ 3/, "the pager reads the Service's page count, not the length of the rows handed in");
  assert.match(t, /showing 51–100/);
});

test("WITH NOTHING MARKED THE LIST SAYS SO AND SAYS WHERE A PURCHASE IS MARKED, AND THE FORM HAS NO LINE", () => {
  atReading("");
  const html = render(<TaxFiling pack={pack([])} reading="employment" below={below(list([]))} />);
  pageContract(html, "/tax/2025/employment, none");
  const t = text(html);
  assert.match(t, /No line on Anlage N is prepared yet/);
  assert.match(t, /No purchase from 2025 is marked as a Work expense/);
  assert.match(html, /href="\/transactions"/);
});

/* --- #61 THE YEAR'S OCCUPATION --- */
const occupationBox = (over: Partial<Parameters<typeof TaxOccupation>[0]> = {}) =>
  <TaxOccupation year={2025} occupation={{ confirmed: null, profile: "Software engineer" }} filing={null} {...over} />;

test("AN UNCONFIRMED YEAR OFFERS THE PROFILE'S OCCUPATION, SAYS IT IS NOT YET THE YEAR'S, AND ASKS TO CONFIRM", () => {
  atReading("");
  const html = render(occupationBox());
  const t = text(html);
  assert.match(html, /value="Software engineer"/, "prefilled from the profile");
  assert.match(t, /from your profile/i);
  assert.match(t, /not confirmed for 2025/i);
  assert.match(html, /Confirm for 2025/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("A READER WHO HAS SAID NOTHING IS ASKED, NOT OFFERED A GUESS, AND TOLD WHERE THE PROFILE'S IS SET", () => {
  atReading("");
  const html = render(occupationBox({ occupation: { confirmed: null, profile: null } }));
  assert.doesNotMatch(html, /value="[^"]+"/, "nothing is prefilled");
  assert.match(text(html), /No occupation is set/i);
  assert.match(html, /href="\/settings/);
});

test("A CONFIRMED YEAR SHOWS ITS OWN VALUE, AND NAMES THE PROFILE'S WHEN IT DIFFERS", () => {
  atReading("");
  const t = text(render(occupationBox({ occupation: { confirmed: "Teacher", profile: "Software engineer" } })));
  assert.match(t, /Confirmed for 2025/);
  assert.match(t, /Your profile says Software engineer/);
  const same = text(render(occupationBox({ occupation: { confirmed: "Teacher", profile: "Teacher" } })));
  assert.doesNotMatch(same, /Your profile says/, "no aside when they agree");
});

test("A FILED YEAR SHOWS THE OCCUPATION IT WAS PREPARED UNDER, AND WHAT IS CONFIRMED SINCE BESIDE IT", () => {
  atReading("");
  const filing = { filedOn: "2026-05-31", occupation: "Software engineer", changed: 0, removed: [] };
  const t = text(render(occupationBox({ filing, occupation: { confirmed: "Teacher", profile: "Nurse" } })));
  assert.match(t, /Prepared under Software engineer/);
  assert.match(t, /Confirmed since: Teacher/);
  const none = text(render(occupationBox({ filing: { ...filing, occupation: null }, occupation: { confirmed: null, profile: "Nurse" } })));
  assert.match(none, /No occupation was confirmed when it was filed/);
  assert.doesNotMatch(none, /Prepared under Nurse/, "the profile is never what a filed year was prepared under");
});

test("THE EMPLOYMENT READING CARRIES THE OCCUPATION BESIDE THE WORK EXPENSES AND KEEPS THE PAGE CONTRACT", () => {
  atReading("");
  const html = render(<TaxFiling pack={pack([])} reading="employment" below={<>{occupationBox()}{below(list([]))}</>} />);
  pageContract(html, "/tax/2025/employment, occupation");
  assert.match(text(html), /Occupation/);
  assert.match(text(html), /Work expenses/);
});
