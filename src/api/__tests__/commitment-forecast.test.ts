import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   THE COMMITMENTS FORECAST OVER HTTP (#200), through `callApi`, so every response
   is also checked against the spec. No network.

   The web's Subscriptions timeline and this resource read ONE Operation, so what
   is asserted here is the wire of it, and on the demo household that the two
   agree with the Committed ladder's "subscriptions" rung, which adds the same
   charges up by a different road.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ef".repeat(32);

const { callApi } = await import("./harness");
const { assertNoHoles } = await import("./figure-guard");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext, systemContext } = await import("@/services/operation");
const { createSubscription, getCommitmentForecast } = await import("@/services/subscriptions");
const { getCashflow } = await import("@/services/cashflow");
const { commitmentLadder } = await import("@/lib/planning/ladder");
const { loadDemo } = await import("../../../scripts/demo/load");

type Scope = ReturnType<typeof scopeFor>;
type Permission = Parameters<typeof createToken>[1]["permissions"][number];
type Money = { amount: number; currency: string };
type Wire = {
  currency: string;
  total: Money;
  months: Array<{ month: string; total: Money; charges: Array<{ subscription_id: number; name: string; date: string; amount: Money }> }>;
  subscriptions: Array<{ subscription_id: number; name: string; total: Money }>;
  notice_deadlines: Array<{ subscription_id: number; name: string; date: string; urgent: boolean; cost: { status: string; value?: Money } }>;
  left_out: Array<{ subscription_id: number; name: string; currency: string; reason: string }>;
};

async function person(permissions: Permission[] = ["khipu.subscriptions.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ahead-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

/** `n` months from today, on the 5th, as YYYY-MM-DD. */
const monthsFromNow = (n: number): string => {
  const d = new Date();
  d.setUTCDate(5);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};

const cents = (n: number) => Math.round(n * 100);
const get = async (headers: Record<string, string>): Promise<Wire> => {
  const r = await callApi("GET", "/api/commitment-forecast", { headers });
  assert.equal(r.status, 200);
  return r.body as Wire;
};

const add = (scope: Scope, input: Parameters<typeof createSubscription>[1]["input"]) =>
  createSubscription(sessionContext(scope), { input });

test("TWELVE MONTHS, EACH CHARGE TIED TO ITS SUBSCRIPTION, AND THE TOTALS ADD UP", async () => {
  const { scope, headers } = await person();
  const gym = await add(scope, {
    name: "Gym", amount: 30, cycle: "monthly", kind: "membership", anchorOn: monthsFromNow(-1),
  });
  await add(scope, { name: "Rent", amount: 900, cycle: "monthly", kind: "other", anchorOn: monthsFromNow(-1) });

  const f = await get(headers);
  assert.equal(f.currency, "EUR");
  assert.equal(f.months.length, 12);
  assert.equal(f.months[0]!.month, new Date().toISOString().slice(0, 7));

  const charges = f.months.flatMap((m) => m.charges);
  assert.ok(charges.length >= 11, `charges: ${charges.length}`);
  assert.ok(charges.every((c) => c.subscription_id === gym.id && c.name === "Gym" && c.amount.amount === 30),
    "rent is a recurring cost with no decision in it, so it is not in this scope");
  assert.deepEqual(f.subscriptions, [{
    subscription_id: gym.id, name: "Gym", total: { amount: 30 * charges.length, currency: "EUR" },
  }]);
  assert.deepEqual(f.total, { amount: 30 * charges.length, currency: "EUR" });
  for (const m of f.months) assert.equal(m.total.amount, 30 * m.charges.length, m.month);
});

test("A CLIFF IS A NOTICE DEADLINE, IN ITS OWN CURRENCY, AND WHAT HAS NO RATE IS NAMED", async () => {
  const { scope, headers } = await person();
  const policy = await add(scope, {
    name: "Policy", amount: 240, currency: "KPW", cycle: "yearly", kind: "insurance",
    anchorOn: monthsFromNow(-6), noticeDays: 30, minTermMonths: 12,
  });

  const f = await get(headers);
  assert.equal(f.total.amount, 0, "no KPW rate is stored, so it is not added at par");
  assert.deepEqual(f.left_out.map((x) => [x.subscription_id, x.name, x.currency]), [[policy.id, "Policy", "KPW"]]);
  assert.match(f.left_out[0]!.reason, /KPW/);
  assert.equal(f.notice_deadlines.length, 1);
  const [d] = f.notice_deadlines;
  assert.equal(d!.subscription_id, policy.id);
  assert.equal(d!.cost.value?.currency, "KPW");
  assert.equal(d!.cost.value?.amount, 240);
  assert.equal(d!.urgent, false);
});

test("ANOTHER PERSON'S COMMITMENTS ARE NOT IN IT, and it needs the subscriptions permission", async () => {
  const other = await person();
  await add(other.scope, { name: "Theirs", amount: 10, cycle: "monthly", anchorOn: monthsFromNow(-1) });
  const me = await person();
  const f = await get(me.headers);
  assert.deepEqual([f.total.amount, f.subscriptions, f.left_out, f.notice_deadlines], [0, [], [], []]);
  assertNoHoles(f, "an empty forecast");

  const wrong = await person(["khipu.accounts.read"]);
  assert.equal((await callApi("GET", "/api/commitment-forecast", { headers: wrong.headers })).status, 403);
});

test("THE DEMO HOUSEHOLD: the API says what the page draws, and what the Committed ladder adds up", async () => {
  const { scope, headers } = await person(["khipu.subscriptions.read"]);
  await loadDemo(systemContext(scope), { today: new Date().toISOString().slice(0, 10) });

  const page = await getCommitmentForecast(sessionContext(scope), undefined);
  const f = await get(headers);

  assert.ok(f.total.amount > 0);
  assert.equal(f.total.amount, page.total);
  assert.deepEqual(f.months.map((m) => [m.month, m.total.amount]), page.months.map((m) => [m.month, m.total]));
  assert.deepEqual(f.notice_deadlines.map((d) => [d.subscription_id, d.date]), page.pins.map((p) => [p.subscriptionId, p.date]));

  const cashflow = await getCashflow(sessionContext(scope), { reading: "committed" });
  const rung = commitmentLadder(cashflow.committed).rungs.find((r) => r.scope === "subscriptions")!;
  assert.equal(cents(f.total.amount), cents(rung.total));
  assert.equal(f.subscriptions.length, rung.things);
  assert.equal(cents(f.subscriptions.reduce((n, s) => n + s.total.amount, 0)), cents(f.total.amount));
});

test("THE OVERVIEW'S DEADLINE SAYS THE SAME COST, in the contract's currency and not the reader's (#201)", async () => {
  const { scope, headers } = await person(["khipu.read"]);
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${randomUUID()}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: monthsFromNow(-2), amount: 100, description: "IN", counterparty: "IN", externalId: "in-1",
  });
  await add(scope, {
    name: "Policy", amount: 240, currency: "KPW", cycle: "yearly", kind: "insurance",
    anchorOn: monthsFromNow(-6), noticeDays: 30, minTermMonths: 12,
  });

  const r = await callApi("GET", "/api/overview", { headers });
  assert.equal(r.status, 200);
  const [d] = (r.body as { commitments: { deadlines: Array<{ cost_of_missing: { status: string; value?: Money } }> } })
    .commitments.deadlines;
  assert.deepEqual(d!.cost_of_missing.value, { amount: 240, currency: "KPW" });
});
