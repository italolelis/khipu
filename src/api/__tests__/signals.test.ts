import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { getOverview } from "@/services/overview";
import { signalToWire } from "../handlers/cashflow";
import type { Signal } from "@/lib/signals";
import { callApi } from "./harness";
import { assertNoHoles } from "./figure-guard";
import type { components } from "../generated/openapi";

/* ---------------------------------------------------------------------------
   SIGNALS, THE CASH POSITION AND BUDGET VARIANCE OVER HTTP (spec stories 25/26,
   khipu-private#252). The parity claim is "the overview's signals over the API match the
   page's", so the page's own Operation (`getOverview`) is read for the same data
   and compared, rather than the handler being checked against itself.
--------------------------------------------------------------------------- */

async function owner(permissions: Permission[] = ["khipu.read", "khipu.budgets.write"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `sig-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    sourceKey: `manual-main-${scope.userId}`, name: "Everyday", institution: null, kind: "checking", currency: "EUR",
    // A STATED rate of 0: an account with no rate entered claims no forgone yield (idle-cash-rate.test.ts).
    interestRate: 0,
  });
  await scope.store.balances.record({ accountId: account.id, date: "2026-01-02", balance: 5000 });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, account, headers: { authorization: `Bearer ${t.secret}` } };
}

type Sig = {
  id: string; domain: string; annual_value?: { amount: number; currency: string }; severity?: string;
  based_on: string[]; title: string; detail: string;
};
type Wire = {
  base_currency: string; total_on_the_table: { status: string; value: { amount: number } };
  worth_money: Sig[]; worth_attention: Sig[];
};

test("THE API'S SIGNALS ARE THE PAGE'S: SAME IDS, ORDER, AND AMOUNTS AS getOverview", async () => {
  const { scope, headers } = await owner();
  const r = await callApi("GET", "/api/signals", { headers });
  assert.equal(r.status, 200);
  assertNoHoles(r.body);
  const wire = r.body as Wire;
  const page = (await getOverview(sessionContext(scope), undefined)).signals;

  assert.ok(page.worthMoney.some((s) => s.id === "idle-cash"), "precondition: the data produces a signal");
  assert.deepEqual(wire.worth_money.map((s) => s.id), page.worthMoney.map((s) => s.id));
  assert.deepEqual(wire.worth_attention.map((s) => s.id), page.worthAttention.map((s) => s.id));
  assert.deepEqual(wire.worth_money.map((s) => s.annual_value?.amount), page.worthMoney.map((s) => s.annualValue));
  assert.deepEqual(wire.worth_money.map((s) => s.detail), page.worthMoney.map((s) => s.detail));
  assert.deepEqual(wire.worth_money.map((s) => s.based_on), page.worthMoney.map((s) => s.basedOn));
  assert.equal(wire.total_on_the_table.value.amount, page.totalOnTheTable);
  assert.equal(wire.base_currency, page.currency);
});

test("THE CASH POSITION AGREES WITH THE IDLE-CASH SIGNAL IT UNDERPINS, AND A RUNWAY WITH NO CLOSED MONTH IS WITHHELD", async () => {
  const { headers } = await owner();
  const sig = (await callApi("GET", "/api/signals", { headers })).body as Wire;
  const r = await callApi("GET", "/api/cash-position", { headers });
  assert.equal(r.status, 200);
  assertNoHoles(r.body);
  const c = r.body as {
    runway: { months: { status: string; reason?: string }; liquid: { status: string } };
    idle_cash: {
      total: { provenance: string; value: { amount: number; currency: string } };
      forgone_per_year: { provenance: string; value: { amount: number } };
      accounts: Array<{ name: string; balance: { amount: number }; interest_rate?: number }>;
    };
  };
  assert.equal(c.runway.months.status, "WITHHELD");
  assert.match(c.runway.months.reason ?? "", /no month has closed/);
  assert.equal(c.idle_cash.total.value.amount, 5000);
  assert.equal(c.idle_cash.total.provenance, "DERIVED");
  assert.equal(c.idle_cash.forgone_per_year.provenance, "DERIVED");
  assert.deepEqual(c.idle_cash.accounts.map((a) => [a.name, a.balance.amount, a.interest_rate]), [["Everyday", 5000, 0]]);
  const idle = sig.worth_money.find((s) => s.id === "idle-cash")!;
  assert.equal(c.idle_cash.forgone_per_year.value.amount, idle.annual_value!.amount);
});

test("A KNOWN RUNWAY AND ITS INPUT TOTALS ARE DERIVED", async () => {
  const { scope, headers } = await owner();
  await scope.store.periods.create(
    { key: "2024-01", label: "January 2024", netIncome: 1500, source: "manual" },
    [{ category: "Rent", bucket: "fixed", amount: 1000 }],
  );
  const r = await callApi("GET", "/api/cash-position", { headers });
  assert.equal(r.status, 200);
  const { runway } = r.body as components["schemas"]["CashPosition"];
  assert.deepEqual(runway.months, {
    status: "KNOWN", value: 5, provenance: "DERIVED", derived_from: ["liquid cash", "typical monthly living costs"],
  });
  assert.ok(runway.liquid.status === "KNOWN" && runway.living_costs_monthly.status === "KNOWN");
  assert.equal(runway.liquid.provenance, "DERIVED");
  assert.equal(runway.living_costs_monthly.provenance, "DERIVED");
});

test("A MONTH CARRIES EACH BUDGET'S LIMIT AGAINST WHAT IT SPENT", async () => {
  const { scope, account, headers } = await owner();
  const food = (await scope.store.categories.create({ name: "Food", slug: "food", bucket: "variable" })).id;
  const tx = await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-10", amount: -40, description: "SUPERMARKET", externalId: "v1",
  });
  await scope.store.transactions.reclassify(tx.id, { categoryId: food, manualCategory: true });
  assert.equal((await callApi("PUT", `/api/budgets/${food}`, { headers, json: { monthly: 30 } })).status, 200);

  const m = (await callApi("GET", "/api/cashflow-months/2026-01", { headers: {
    authorization: `Bearer ${(await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "r", permissions: ["khipu.read"] })).secret}`,
  } })).body as { budget_variance: Array<{
    category_id: string; limit: { amount: number }; actual: { amount: number }; difference: { amount: number }; over: boolean;
  }> };
  assert.deepEqual(
    m.budget_variance.map((v) => [v.category_id, v.limit.amount, v.actual.amount, v.difference.amount, v.over]),
    [[food, 30, 40, 10, true]],
  );
});

test("SIGNALS AND THE CASH POSITION NEED khipu.read, NOT A NARROWER PERMISSION", async () => {
  const { headers } = await owner(["khipu.transactions.read", "khipu.accounts.read"]);
  assert.equal((await callApi("GET", "/api/signals", { headers })).status, 403);
  assert.equal((await callApi("GET", "/api/cash-position", { headers })).status, 403);
});

test("A FINDING FROM EACH NEW AREA LEAVES THE API WITH ITS UPPER-CASE DOMAIN", () => {
  /* Handed in as literals: the engines are proved in their own files, and what is
     claimed here is that the wire form can carry them. `domain` is an extensible
     enum, so an existing client reads a new value as one it has not met rather
     than breaking. */
  for (const [domain, wire] of [["property", "PROPERTY"], ["retirement", "RETIREMENT"], ["equity", "EQUITY"]] as const) {
    const finding: Signal = {
      id: `${domain}-x`, domain, title: `A ${domain} finding`, detail: "Invented for the test.",
      href: `/${domain}`, severity: "high", basedOn: ["an invented figure"],
    };
    const out = signalToWire(finding, "EUR");
    assert.equal(out.domain, wire);
    assert.equal(out.severity, "HIGH");
    assert.equal("annual_value" in out, false, "a finding in a new area must carry no annual value");
  }
});

test("A SAVINGS ACCOUNT WITH NO RATE SET IS NAMED AS SUCH AND ADDS NOTHING TO THE YIELD GIVEN UP", async () => {
  /* The signal quantifies money given up, so it is made only about rates the
     reader stated. An unset rate was read as 0, and a balance whose rate nobody
     entered was priced as "earning nothing". */
  const { scope, headers } = await owner();
  const before = ((await callApi("GET", "/api/signals", { headers })).body as Wire)
    .worth_money.find((s) => s.id === "idle-cash")!;

  const extra = await scope.store.accounts.create({
    sourceKey: `manual-extra-${scope.userId}`, name: "Extra", institution: null, kind: "savings", currency: "EUR",
  });
  await scope.store.balances.record({ accountId: extra.id, date: "2026-01-02", balance: 3000 });

  const after = ((await callApi("GET", "/api/signals", { headers })).body as Wire)
    .worth_money.find((s) => s.id === "idle-cash")!;
  assert.equal(after.annual_value!.amount, before.annual_value!.amount, "an unrated balance moved the figure");
  assert.ok(after.based_on.some((l) => /Extra.*rate not set/.test(l)), after.based_on.join(" / "));
  assert.match(after.detail, /no rate set, so it is not counted/);
});

test("WITH ONLY UNRATED CASH THERE IS NO IDLE-CASH CLAIM AT ALL", async () => {
  const { scope, account, headers } = await owner();
  await scope.store.accounts.update(account.id, { interestRate: null });
  const wire = (await callApi("GET", "/api/signals", { headers })).body as Wire;
  assert.equal(wire.worth_money.some((s) => s.id === "idle-cash"), false);
});
