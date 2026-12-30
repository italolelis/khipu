import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { sessionContext } from "@/services/operation";
import { createToken } from "@/services/tokens";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   A MONTH'S DAILY SPENT (#223), through `GET /cashflow-months/{month}`.

   THE ONE PROMISE IS THAT THE LINE ENDS ON THE FIGURE: the last point equals
   `spending.spent`, however the month got there (a refund-heavy category, a
   Source an aggregate already covers, another currency, cents that round). Every
   expected number below is worked by hand from the rows seeded here.

   THE CLOCK IS PINNED to 15 April 2026, so January to March have closed (31, 28
   and 31 days) and April is running.
--------------------------------------------------------------------------- */

type Money = { amount: number };
type Daily = {
  status: string; reason?: string;
  days: Array<{ date: string; spent: Money }>;
  typical_month: { status: string; reason?: string; days: Array<{ day: number; spent: Money }> };
};
type Month = { spending: { spent: { value: Money }; fixed: { value: Money }; variable: { value: Money } }; daily_spent: Daily };

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `daily-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "app", permissions: ["khipu.read"] });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

async function seeder(scope: Scope, institution = "live") {
  const account = await scope.store.accounts.create({ name: institution, institution, kind: "checking", currency: "EUR" });
  return (date: string, amount: number, categoryId?: string, currency = "EUR") => scope.store.transactions.create({
    accountId: account.id, date, amount, currency, description: "row", externalId: `d-${randomUUID()}`,
    ...(categoryId ? { categoryId } : {}),
  });
}
const category = async (scope: Scope, name: string, bucket: string) =>
  (await scope.store.categories.create({ name, slug: name.toLowerCase(), bucket })).id;

type Reader = Awaited<ReturnType<typeof reader>>;
const month = async (r: Reader, id: string) => {
  const res = await callApi("GET", `/api/cashflow-months/${id}`, { headers: r.headers });
  assert.equal(res.status, 200, `${id}: ${JSON.stringify(res.body)}`);
  return res.body as Month;
};
const on = (d: Daily, date: string) => d.days.find((x) => x.date === date)?.spent.amount;
const typicalOn = (d: Daily, day: number) => d.typical_month.days.find((x) => x.day === day)?.spent.amount;

let me: Reader;

before(async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-04-15T12:00:00Z") });
  me = await reader();
  const { scope } = me;
  const [rent, food, shop, fund, pay] = [
    await category(scope, "Rent", "fixed"), await category(scope, "Food", "variable"),
    await category(scope, "Shop", "variable"), await category(scope, "Fund", "invest"),
    await category(scope, "Salary", "income"),
  ];
  const row = await seeder(scope);
  await scope.shared.fx.record([
    { quote: "NOK", date: "2026-03-05", rate: 10 }, { quote: "NOK", date: "2026-03-09", rate: 8 },
  ]);

  for (const m of ["01", "02", "03"]) await row(`2026-${m}-01`, 3000, pay);
  /* January: fixed 900, variable 100 by day 30 and 50 more on the 31st. */
  await row("2026-01-02", -900, rent);
  await row("2026-01-30", -100, food);
  await row("2026-01-31", -50, food);
  /* February: fixed 800, variable 300. */
  await row("2026-02-03", -800, rent);
  await row("2026-02-10", -300, food);
  /* March: fixed 1000; food 10.004 twice and 100 NOK at 10 then 8; a shop category refunded
     past what was spent; an investment. Spent = 1000 + 42.51 = 1042.51. */
  await row("2026-03-01", -1000, rent);
  await row("2026-03-02", -10.004, food);
  await row("2026-03-03", -10.004, food);
  await row("2026-03-05", -100, food, "NOK");
  await row("2026-03-09", -80, food, "NOK");
  await row("2026-03-10", -40, shop);
  await row("2026-03-12", -500, fund);
  /* April: running, with one row dated after today. */
  await row("2026-04-02", -1000, rent);
  await row("2026-04-04", -25.5, food);
  await row("2026-04-20", -60, food);
  await row("2026-04-03", -500, food, "XTS"); // no rate is ever published for it, so it is in no figure

  /* A card refunds past its own purchases, so its category is in no figure on any day. */
  const card = await scope.store.accounts.create({ name: "Card", institution: "card", kind: "credit", currency: "EUR" });
  const gadgets = await category(scope, "Gadgets", "variable");
  for (const [date, amount] of [["2026-03-04", -30], ["2026-03-18", 45]] as const) {
    await scope.store.transactions.create({
      accountId: card.id, date, amount, currency: "EUR", description: "card", externalId: `c-${randomUUID()}`, categoryId: gadgets,
    });
  }

  /* Somebody else, in the same months. */
  const other = await reader();
  const theirs = await seeder(other.scope);
  await theirs("2026-03-01", -7777);
  await theirs("2026-04-01", -7777);
});

test("THE LAST POINT IS THE MONTH'S SPENT: a card refunded past its purchases, two currencies, cents", async () => {
  const m = await month(me, "2026-03");
  const d = m.daily_spent;
  assert.equal(d.status, "KNOWN");
  assert.equal(d.reason, undefined);
  assert.equal(d.days.length, 31);
  assert.equal(d.days[0]!.date, "2026-03-01");
  assert.equal(on(d, "2026-03-01"), 1000);
  assert.equal(on(d, "2026-03-02"), 1010);
  assert.equal(on(d, "2026-03-03"), 1020.01, "the line's cumulative is rounded, not each row");
  assert.equal(on(d, "2026-03-04"), 1020.01, "the card's category nets to a refund, so it is on no day");
  assert.equal(on(d, "2026-03-05"), 1030.01, "100 NOK at the 5th's rate");
  assert.equal(on(d, "2026-03-09"), 1040.01, "80 NOK at the 9th's rate");
  assert.equal(on(d, "2026-03-10"), 1080.01);
  assert.equal(on(d, "2026-03-31"), 1080.01);
  assert.equal(d.days.at(-1)!.spent.amount, Math.round(m.spending.spent.value.amount * 100) / 100);
});

test("THE RUNNING MONTH STOPS AT TODAY, flat on quiet days, and a row dated later is in Spent only", async () => {
  const m = await month(me, "2026-04");
  const d = m.daily_spent;
  assert.equal(d.days.length, 15);
  assert.equal(d.days.at(-1)!.date, "2026-04-15");
  assert.equal(on(d, "2026-04-01"), 0);
  assert.equal(on(d, "2026-04-05"), 1025.5);
  assert.equal(on(d, "2026-04-15"), 1025.5);
  assert.equal(m.spending.spent.value.amount, 1085.5);
  assert.equal(d.typical_month.days.length, 30, "every day of this month, not only to today");
});

test("THE TYPICAL CURVE IS THE MEDIAN PER BUCKET AND ENDS ON THE TYPICAL SPENT", async () => {
  const t = (await month(me, "2026-03")).daily_spent;
  assert.equal(t.typical_month.status, "KNOWN");
  assert.equal(t.typical_month.days.length, 31);
  /* Fixed: median(900, 800, 1000) = 900. Variable: median(150, 300, 80.01) = 150.
     The median of the three months' totals would be 1080.01. */
  assert.equal(typicalOn(t, 31), 1050);
  /* Day 1: only March has paid rent, so both medians are 0. */
  assert.equal(typicalOn(t, 1), 0);
  /* Day 30: fixed 900, variable median(100, 300, 80.01) = 100. */
  assert.equal(typicalOn(t, 30), 1000);
});

test("ON A 28-DAY MONTH'S LAST DAY a longer baseline month contributes its whole month", async () => {
  const t = (await month(me, "2026-02")).daily_spent;
  assert.equal(t.typical_month.days.length, 28);
  assert.equal(typicalOn(t, 28), 1050);
});

test("A REFUND ON A CARD MAKES THE LINE GO DOWN", async () => {
  const r = await reader();
  const card = await r.scope.store.accounts.create({ name: "Card", institution: "card", kind: "credit", currency: "EUR" });
  for (const [date, amount] of [["2026-03-06", -100], ["2026-03-08", 20]] as const) {
    await r.scope.store.transactions.create({
      accountId: card.id, date, amount, currency: "EUR", description: "card", externalId: `c-${randomUUID()}`,
    });
  }
  const d = (await month(r, "2026-03")).daily_spent;
  assert.deepEqual([on(d, "2026-03-07"), on(d, "2026-03-08")], [100, 80]);
});

test("A RANGE CARRIES NO DAYS", async () => {
  const r = await callApi("GET", "/api/cashflow-months?from=2026-01&to=2026-04", { headers: me.headers });
  for (const item of (r.body as { items: Array<{ figures: Record<string, unknown> }> }).items) {
    assert.equal("daily_spent" in item.figures, false);
  }
});

test("A MONTH THAT HAS NOT STARTED IS WITHHELD, with the typical curve", async () => {
  const r = await reader();
  await (await seeder(r.scope))("2026-05-02", -5);
  const d = (await month(r, "2026-05")).daily_spent;
  assert.equal(d.status, "WITHHELD");
  assert.match(d.reason!, /not started/);
  assert.deepEqual(d.days, []);
  assert.equal(d.typical_month.status, "WITHHELD");
  assert.equal(d.typical_month.reason, d.reason);
});

test("WITH NO MONTH CLOSED there are days and no typical month", async () => {
  const r = await reader();
  await (await seeder(r.scope))("2026-04-02", -5);
  const d = (await month(r, "2026-04")).daily_spent;
  assert.equal(d.status, "KNOWN");
  assert.equal(d.typical_month.status, "WITHHELD");
  assert.match(d.typical_month.reason!, /no month has closed/);
  assert.deepEqual(d.typical_month.days, []);
});

test("A MONTH TYPED OFF A STATEMENT HAS NO DATES, so neither it nor a typical month over it is drawn", async () => {
  const r = await reader();
  await r.scope.store.periods.create(
    { key: "2026-03", label: "March 2026", netIncome: 2000, coversSources: "bank" },
    [{ category: "Living", bucket: "variable", amount: 700 }],
  );
  await (await seeder(r.scope))("2026-04-02", -5);
  const typed = (await month(r, "2026-03")).daily_spent;
  assert.equal(typed.status, "WITHHELD");
  assert.match(typed.reason!, /typed/);
  assert.deepEqual(typed.days, []);
  assert.equal(typed.typical_month.status, "WITHHELD");

  const running = (await month(r, "2026-04")).daily_spent;
  assert.equal(running.status, "KNOWN");
  assert.equal(running.typical_month.status, "WITHHELD");
  assert.match(running.typical_month.reason!, /March 2026.*typed/);
});

test("A COVERED SOURCE'S ROWS ARE NOT ADDED AGAIN, and a typed investment leaves the days drawable", async () => {
  const r = await reader();
  await r.scope.store.periods.create(
    { key: "2026-03", label: "March 2026", netIncome: 2000, coversSources: "bank,absent" },
    [{ category: "Pension", bucket: "invest", amount: 300 }],
  );
  await (await seeder(r.scope, "bank"))("2026-03-02", -999);
  const row = await seeder(r.scope);
  await row("2026-03-03", -40);
  /* Filed on a spending category that shares its name with the typed investment: one line, and it is invest. */
  await row("2026-03-04", -25, await category(r.scope, "Pension", "variable"));
  const m = await month(r, "2026-03");
  assert.equal(m.spending.spent.value.amount, 40);
  assert.equal(m.daily_spent.status, "KNOWN");
  assert.equal(on(m.daily_spent, "2026-03-02"), 0);
  assert.equal(m.daily_spent.days.at(-1)!.spent.amount, 40);
});

test("A MONTH SUMMARISED FROM OTHER MONTHS is withheld", async () => {
  const r = await reader();
  await r.scope.store.periods.create(
    { key: "2025-01", label: "Average", netIncome: 2000, isDerived: true },
    [{ category: "Living", bucket: "variable", amount: 700 }],
  );
  const d = (await month(r, "2025-01")).daily_spent;
  assert.equal(d.status, "WITHHELD");
  assert.match(d.reason!, /worked out/);
});

/* January to March, so the typical month is checked against the same rule. */
const endsOnSpent = (m: Month) =>
  assert.equal(m.daily_spent.days.at(-1)!.spent.amount, Math.round(m.spending.spent.value.amount * 100) / 100);

test("A SOURCE WHOSE SHARE IS UNDER HALF A CENT is still in the month, so it is in the days", async () => {
  const r = await reader();
  await r.scope.shared.fx.record([{ quote: "JPY", date: "2026-03-01", rate: 250 }]);
  const food = await category(r.scope, "Food", "variable");
  await (await seeder(r.scope, "a"))("2026-03-02", -1, food, "JPY");
  await (await seeder(r.scope, "b"))("2026-03-02", -251, food, "JPY");
  await (await seeder(r.scope, "c"))("2026-03-02", -10, food);
  const m = await month(r, "2026-03");
  assert.equal(m.spending.spent.value.amount, 11.01);
  endsOnSpent(m);
});

test("A CATEGORY NAMED LIKE THE NET SALES LINE is left out of the days as it is out of Spent", async () => {
  const r = await reader();
  const row = await seeder(r.scope);
  await row("2026-03-02", -100, await category(r.scope, "Investments, net of sales", "variable"));
  await row("2026-03-03", -10);
  const m = await month(r, "2026-03");
  assert.equal(m.spending.spent.value.amount, 10);
  endsOnSpent(m);
});

test("A ROW DATED PAST ITS MONTH'S END is drawn on the last day", async () => {
  const r = await reader();
  const row = await seeder(r.scope);
  await row("2026-02-10", -10);
  await row("2026-02-30", -100);
  const m = await month(r, "2026-02");
  assert.equal(m.spending.spent.value.amount, 110);
  assert.equal(on(m.daily_spent, "2026-02-27"), 10);
  assert.equal(on(m.daily_spent, "2026-02-28"), 110);
});
