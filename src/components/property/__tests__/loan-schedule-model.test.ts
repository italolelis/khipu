import assert from "node:assert/strict";
import { test } from "node:test";
import type { LoanScheduleView } from "@/lib/property";
import { toggled, withYear, type SchedulePanel } from "../loan-schedule-model";

/* ---------------------------------------------------------------------------
   One panel, one plan. The heading, the yearly totals and the months on screen all
   come from the same read of the loan, whatever was edited in another tab between
   opening the schedule and opening a year of it.
--------------------------------------------------------------------------- */

type Plan = Extract<LoanScheduleView, { yearly: unknown[] }>;

const reply = (year: number | null, interest: number, over: Partial<Plan> = {}): Plan => ({
  currency: "EUR", dayCount: "thirty-360", firstPeriod: null,
  yearly: [2026, 2027].map((y) => ({
    year: y, opening: 1000, interest, principal: 0, extra: 0, fees: 0, payment: interest, closing: 1000,
  })),
  months: year === null ? [] : [{
    date: `${year}-01-31`, opening: 1000, indexation: 0, interest, principal: 0, extra: 0,
    commitmentFee: 0, fees: 0, payment: interest, closing: 1000,
  }],
  totalInterest: interest * 2, totalCostOfCredit: interest * 2, ...over,
});

const opened = (): SchedulePanel =>
  withYear(toggled({ view: reply(null, 30), months: {}, open: new Set() }, 2026), 2026, reply(2026, 30));

test("a second year of the same plan joins the first", () => {
  const panel = withYear(toggled(opened(), 2027), 2027, reply(2027, 30));
  assert.deepEqual(Object.keys(panel.months), ["2026", "2027"]);
  assert.deepEqual([...panel.open], [2026, 2027]);
});

test("A YEAR ON A DIFFERENT DAY COUNT BRINGS ITS OWN HEADING AND TOTALS", () => {
  const panel = withYear(toggled(opened(), 2027), 2027, reply(2027, 31, { dayCount: "actual-365" }));
  assert.equal(panel.view.dayCount, "actual-365");
  assert.equal(panel.view.totalInterest, 62);
  assert.equal(panel.months[2027]![0]!.interest, 31);
  assert.equal(panel.months[2026], undefined, "the old plan's months are gone");
  assert.deepEqual([...panel.open], [2027], "and their year is closed, not open and empty");
});

test("so does a change the day count does not show, such as a new rate", () => {
  const panel = withYear(toggled(opened(), 2027), 2027, reply(2027, 40));
  assert.equal(panel.view.totalInterest, 80);
  assert.equal(panel.months[2026], undefined);
});

test("a plan withheld since replaces the one on screen", () => {
  const panel = withYear(toggled(opened(), 2027), 2027, { withheld: "no-terms" });
  assert.equal(panel.view.withheld, "no-terms");
  assert.deepEqual(panel.months, {});
});

test("a year closed before its reply arrives stays closed", () => {
  const panel = withYear(opened(), 2027, reply(2027, 31, { dayCount: "actual-365" }));
  assert.deepEqual([...panel.open], []);
});
