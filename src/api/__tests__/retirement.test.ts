import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { createToken } from "@/services/tokens";
import { createPension, getRetirement } from "@/services/goals";
import { toWire } from "@/api/handlers/retirement";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   THE RETIREMENT READING, REPORTED PENSIONS AND STATE PROVISION OVER HTTP (khipu-private#284),
   through `callApi` so every response is also checked against the spec.

   What is pinned, each a way the wire could lie:
     - a pot that cannot be projected, and a Shortfall that cannot be stated, are
       WITHHELD with the domain's own sentence — never a zero, never a null;
     - state provision is income and never a balance: creating one moves no
       net-worth figure and adds nothing to provision today;
     - the same plan recorded both ways is listed as a conflict and the pot refuses;
     - the writes are merge patches with dry runs, 404 for another reader's id, and
       a Funded pension's account id is not a Reported pension;
     - the Goals Permissions, and not a neighbour's, open these routes.
--------------------------------------------------------------------------- */

const MERGE = "application/merge-patch+json";

async function owner(permissions: Permission[]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ret-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

const GOALS: Permission[] = ["khipu.goals.read", "khipu.goals.write"];

const patch = (h: Record<string, string>, path: string, body: unknown) =>
  callApi("PATCH", path, { headers: h, raw: { body: JSON.stringify(body), contentType: MERGE } });

type Figure = { status: "KNOWN"; value: { amount: number; currency: string } } | { status: "WITHHELD"; reason: string };
type Retirement = {
  as_of: string;
  base_currency: string;
  provision: {
    total: Figure;
    items: Array<{
      basis: "REPORTED" | "FUNDED"; id: string; name: string; kind?: string | null;
      value?: { amount: number; currency: string }; value_date?: string | null;
      cost_basis?: Figure; market_value?: Figure; unpriced?: string[];
    }>;
    conflicts: Array<{ plan: string; reported: { id: string }; funded: { id: string } }>;
    excluded: Array<{ id: string; reason: string }>;
  };
  state_provision: {
    per_year: Figure;
    items: Array<{
      id: string; name: string; amount: { amount: number; currency: string }; period: string;
      starts_on: string; per_year: { amount: number; currency: string }; per_year_base: Figure;
    }>;
    excluded: Array<{ id: string; name: string; reason: string }>;
  };
  projection: {
    pot: Figure; from_holdings: Figure; from_funding: Figure;
    parts: Array<{ id: string; basis: string; today: { amount: number }; projected: { amount: number } }>;
    months: number | null;
    basis: string;
    assumptions: { real_return: number | null; monthly_funding: { amount: number; currency: string } | null; retirement_date: string | null };
  };
  shortfall: {
    kind: "SHORTFALL" | "SURPLUS" | null;
    per_year: Figure; per_month: Figure; from_pot: Figure; from_state: Figure;
    state_counted: Array<{ id: string; name: string }>;
    state_converted: Array<{ id: string; name: string }>;
    state_not_started: Array<{ id: string; name: string }>;
    basis: string;
    assumptions: { target_monthly_income: { amount: number; currency: string } | null; withdrawal_rate: number | null };
  };
};

const read = async (headers: Record<string, string>): Promise<Retirement> => {
  const r = await callApi("GET", "/api/retirement", { headers });
  assert.equal(r.status, 200);
  return r.body as Retirement;
};
const amount = (f: Figure): number => {
  assert.equal(f.status, "KNOWN", `expected a known figure, got ${JSON.stringify(f)}`);
  return (f as Extract<Figure, { status: "KNOWN" }>).value.amount;
};
const reason = (f: Figure): string => {
  assert.equal(f.status, "WITHHELD", `expected a withheld figure, got ${JSON.stringify(f)}`);
  return (f as Extract<Figure, { status: "WITHHELD" }>).reason;
};

const policy = { name: "Policy", kind: "private", value: 18_000, value_date: "2025-03-31" };
const statePay = { name: "State", amount: 1_200, period: "MONTH", starts_on: "2050-01-01", currency: "EUR" };

/* ------------------------------- the reading ------------------------------ */

test("WITH NOTHING RECORDED, EVERY FIGURE IS WITHHELD AND SAYS WHY: TOLD NOTHING IS NOT WORTH NOTHING", async () => {
  const { headers } = await owner(GOALS);
  const r = await read(headers);
  assert.equal(r.base_currency, "EUR");
  assert.match(r.as_of, /^\d{4}-\d{2}-\d{2}$/);

  /* A zero would read as "worth nothing" and "the state pays nothing"; the truth is
     "told nothing", which is what the Retirement hero says on screen. */
  assert.match(reason(r.provision.total), /no pension is recorded/);
  assert.deepEqual(r.provision.items, []);
  assert.match(reason(r.state_provision.per_year), /no state provision is recorded/);

  assert.match(reason(r.projection.pot), /retirement date/);
  assert.equal(reason(r.projection.from_holdings), reason(r.projection.pot));
  assert.equal(reason(r.projection.from_funding), reason(r.projection.pot));
  assert.deepEqual(r.projection.parts, []);
  assert.equal(r.projection.months, null, "no horizon when the pot is withheld");
  assert.equal(r.projection.assumptions.retirement_date, null);
  assert.equal(r.projection.basis, "TODAYS_MONEY");

  /* The target is checked first: none is assumed for the reader. */
  assert.match(reason(r.shortfall.per_year), /target retirement income/);
  assert.equal(r.shortfall.kind, null);
  assert.equal(r.shortfall.assumptions.target_monthly_income, null);
  for (const f of [r.shortfall.per_month, r.shortfall.from_pot, r.shortfall.from_state]) {
    assert.equal(reason(f), reason(r.shortfall.per_year));
  }
});

test("THE POT AND THE SHORTFALL, ONCE THE PREFERENCES ALLOW: KNOWN, IN TODAY'S MONEY, WITH THEIR ASSUMPTIONS", async () => {
  const { scope, headers } = await owner(GOALS);
  /* A zero real return keeps the arithmetic checkable by hand: the pot is the value. */
  await saveProfile(scope, {
    preferences: {
      retirementDate: "2056-01-01", expectedRealReturn: 0, retirementMonthlyFunding: 0,
      targetRetirementIncome: 3_000, withdrawalRate: 4,
    },
  });
  const pension = await callApi("POST", "/api/reported-pensions", { headers, json: { ...policy, value: 100_000 } });
  const early = await callApi("POST", "/api/state-provisions", { headers, json: { ...statePay, amount: 500 } });
  const late = await callApi("POST", "/api/state-provisions", {
    headers, json: { ...statePay, name: "Later", starts_on: "2060-01-01" },
  });
  const [pid, earlyId, lateId] = [pension, early, late].map((x) => (x.body as { id: string }).id);

  const r = await read(headers);
  /* Both non-zero, so a sum of one into the other cannot hide behind a zero. */
  assert.equal(amount(r.provision.total), 100_000);
  assert.equal(amount(r.state_provision.per_year), 500 * 12 + 1_200 * 12);
  assert.equal(amount(r.projection.pot), 100_000);
  assert.equal(amount(r.projection.from_holdings), 100_000);
  assert.equal(amount(r.projection.from_funding), 0);
  assert.deepEqual(r.projection.parts.map((p) => [p.id, p.basis, p.today.amount, p.projected.amount]),
    [[pid, "REPORTED", 100_000, 100_000]]);
  assert.ok(r.projection.months !== null && r.projection.months > 0);
  assert.deepEqual(r.projection.assumptions, {
    real_return: 0, monthly_funding: { amount: 0, currency: "EUR" }, retirement_date: "2056-01-01",
  });

  /* 36,000 wanted a year, less 4% of the pot (4,000), less the state income that has
     started by the retirement date (500 x 12 = 6,000). The later one is named, not counted. */
  assert.equal(r.shortfall.kind, "SHORTFALL");
  assert.equal(amount(r.shortfall.per_year), 26_000);
  assert.equal(amount(r.shortfall.per_month), 26_000 / 12);
  assert.equal(amount(r.shortfall.from_pot), 4_000);
  assert.equal(amount(r.shortfall.from_state), 6_000);
  assert.deepEqual(r.shortfall.state_counted.map((s) => s.id), [earlyId]);
  assert.deepEqual(r.shortfall.state_not_started.map((s) => s.id), [lateId]);
  assert.deepEqual(r.shortfall.state_converted, [], "nothing here is in another currency");
  assert.deepEqual(r.shortfall.assumptions, {
    target_monthly_income: { amount: 3_000, currency: "EUR" }, withdrawal_rate: 4,
  });
  assert.equal(r.shortfall.basis, "TODAYS_MONEY");

  /* A surplus is a surplus, with a non-negative amount, never a negative shortfall. */
  await saveProfile(scope, { preferences: { targetRetirementIncome: 100 } });
  const s = (await read(headers)).shortfall;
  assert.equal(s.kind, "SURPLUS");
  assert.equal(amount(s.per_year), 4_000 + 6_000 - 1_200);
});

test("A PLAN RECORDED BOTH WAYS IS A CONFLICT: BOTH ARE LISTED, AND THE POT REFUSES RATHER THAN COUNT IT TWICE", async () => {
  const { scope, headers } = await owner(GOALS);
  await saveProfile(scope, { preferences: { retirementDate: "2056-01-01" } });
  const account = (await scope.store.accounts.create({
    name: "Rürup", sourceKey: `manual-${randomUUID()}`, institution: null, kind: "pension", currency: "EUR",
  })).id;
  const reported = (await callApi("POST", "/api/reported-pensions", {
    headers, json: { ...policy, name: "rurup" },
  })).body as { id: string };

  const r = await read(headers);
  const funded = r.provision.items.find((i) => i.basis === "FUNDED")!;
  assert.equal(funded.id, account);
  /* An empty account is priced (nothing in it lacks a price), and both of its figures are known. */
  assert.equal(amount(funded.cost_basis!), 0);
  assert.equal(amount(funded.market_value!), 0);
  assert.deepEqual(funded.unpriced, []);
  assert.deepEqual(r.provision.conflicts.map((c) => [c.reported.id, c.funded.id]), [[reported.id, account]]);
  assert.match(reason(r.projection.pot), /twice/);
});

test("A FUNDED PENSION WITH AN UNPRICED HOLDING STATES ITS COST, WITHHOLDS ITS MARKET VALUE BY NAME, AND IS NOT PROJECTED", async () => {
  const { scope, headers } = await owner(GOALS);
  await saveProfile(scope, { preferences: { retirementDate: "2056-01-01" } });
  const account = (await scope.store.accounts.create({
    name: "Fund wrapper", sourceKey: `manual-${randomUUID()}`, institution: null, kind: "pension", currency: "EUR",
  })).id;
  await scope.store.holdings.replace([account], [{ accountId: account, name: "World fund", value: 5_000, shares: 10 }]);

  const r = await read(headers);
  const funded = r.provision.items.find((i) => i.id === account)!;
  assert.equal(funded.basis, "FUNDED");
  assert.equal(amount(funded.cost_basis!), 5_000);
  assert.match(reason(funded.market_value!), /World fund has no market value yet/);
  assert.deepEqual(funded.unpriced, ["World fund"]);
  /* Net worth counts it at cost, and so does the total; the pot is grown from market value only. */
  assert.equal(amount(r.provision.total), 5_000);
  assert.match(reason(r.projection.pot), /no market value/);
});

/* ---------------------------- reported pensions --------------------------- */

test("A REPORTED PENSION IS CREATED, READ BACK WITH ITS DATE, MERGE-PATCHED AND DELETED; DRY RUNS STORE NOTHING", async () => {
  const { scope, headers } = await owner(GOALS);

  const dry = await callApi("POST", "/api/reported-pensions?dry_run=true", { headers, json: policy });
  assert.equal(dry.status, 201);
  assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
  assert.deepEqual((await read(headers)).provision.items, []);

  const made = await callApi("POST", "/api/reported-pensions", { headers, json: policy });
  assert.equal(made.status, 201);
  const id = (made.body as { id: string; name: string }).id;
  assert.equal((made.body as { name: string }).name, "Policy");
  assert.equal(made.headers.get("location"), `/api/reported-pensions/${id}`);

  const item = (await read(headers)).provision.items.find((i) => i.id === id)!;
  assert.equal(item.basis, "REPORTED");
  assert.deepEqual(item.value, { amount: 18_000, currency: "EUR" });
  assert.equal(item.value_date, "2025-03-31");
  assert.equal(item.kind, "private");

  /* Naming only the value keeps the date and the kind; null clears the kind. */
  assert.equal((await patch(headers, `/api/reported-pensions/${id}?dry_run=true`, { value: 1 })).status, 200);
  assert.equal((await scope.store.pensions.find(id))!.currentValue, 18_000);
  assert.equal((await patch(headers, `/api/reported-pensions/${id}`, { value: 19_000 })).status, 200);
  let stored = (await scope.store.pensions.find(id))!;
  assert.equal(stored.currentValue, 19_000);
  assert.equal(stored.valueDate, "2025-03-31");
  assert.equal(stored.kind, "private");
  await patch(headers, `/api/reported-pensions/${id}`, { kind: null });
  stored = (await scope.store.pensions.find(id))!;
  assert.equal(stored.kind ?? null, null);
  assert.equal((await patch(headers, `/api/reported-pensions/${id}`, { value_date: null })).status, 400,
    "a reported pension's date cannot be removed");

  assert.equal((await callApi("DELETE", `/api/reported-pensions/${id}?dry_run=true`, { headers })).status, 200);
  assert.ok(await scope.store.pensions.find(id), "a dry run deleted nothing");
  const gone = await callApi("DELETE", `/api/reported-pensions/${id}`, { headers });
  assert.equal(gone.status, 200);
  assert.deepEqual((gone.body as { deleted: { id: string } }).deleted.id, id);
  assert.equal(await scope.store.pensions.find(id), undefined);

  const audit = (await scope.store.audit.list(20)).filter((r) => r.actor === "PAT").map((r) => r.operation);
  assert.deepEqual([...new Set(audit)].sort(), ["createPension", "deletePension", "updatePension"]);
});

test("A REPORTED PENSION WITH NO DATE IS REFUSED AT THE CONTRACT, AND ONE DATED IN THE FUTURE WITH A SENTENCE", async () => {
  const { headers } = await owner(GOALS);
  const { value_date: _date, ...undated } = policy;
  assert.equal((await callApi("POST", "/api/reported-pensions", { headers, json: undated })).status, 400);
  assert.equal((await callApi("POST", "/api/reported-pensions", { headers, json: { ...policy, value: -1 } })).status, 400);

  const future = await callApi("POST", "/api/reported-pensions", { headers, json: { ...policy, value_date: "2999-01-01" } });
  assert.equal(future.status, 422);
  assert.match((future.body as { detail?: string }).detail ?? "", /not happened/);
  assert.deepEqual((await read(headers)).provision.items, []);
});

test("ANOTHER READER'S PENSION OR STATE PROVISION IS 404, AND A FUNDED PENSION'S ACCOUNT IS NOT A REPORTED PENSION", async () => {
  const { scope, headers } = await owner(GOALS);
  const theirs = await owner(GOALS);
  const tp = ((await callApi("POST", "/api/reported-pensions", { headers: theirs.headers, json: policy })).body as { id: string }).id;
  const ts = ((await callApi("POST", "/api/state-provisions", { headers: theirs.headers, json: statePay })).body as { id: string }).id;

  assert.equal((await patch(headers, `/api/reported-pensions/${tp}`, { value: 1 })).status, 404);
  assert.equal((await callApi("DELETE", `/api/reported-pensions/${tp}`, { headers })).status, 404);
  assert.equal((await patch(headers, `/api/state-provisions/${ts}`, { amount: 1 })).status, 404);
  assert.equal((await callApi("DELETE", `/api/state-provisions/${ts}`, { headers })).status, 404);
  assert.equal((await theirs.scope.store.pensions.find(tp))!.currentValue, 18_000);
  assert.equal((await theirs.scope.store.stateProvisions.find(ts))!.amount, 1_200);

  const account = (await scope.store.accounts.create({
    name: "Fund wrapper", sourceKey: `manual-${randomUUID()}`, institution: null, kind: "pension", currency: "EUR",
  })).id;
  assert.equal((await patch(headers, `/api/reported-pensions/${account}`, { value: 1 })).status, 404);
  assert.equal((await callApi("DELETE", `/api/reported-pensions/${account}`, { headers })).status, 404);
});

/* ----------------------------- state provision ---------------------------- */

test("STATE PROVISION IS INCOME, NEVER A BALANCE: READ AS A RATE, AND IN NEITHER NET WORTH NOR PROVISION", async () => {
  const { scope, headers } = await owner([...GOALS, "khipu.accounts.read"]);
  const worth = async () => (await callApi("GET", "/api/net-worth", { headers })).body;
  const before = await worth();

  const made = await callApi("POST", "/api/state-provisions", { headers, json: statePay });
  assert.equal(made.status, 201);
  const id = (made.body as { id: string }).id;
  assert.equal(made.headers.get("location"), `/api/state-provisions/${id}`);

  const r = await read(headers);
  const item = r.state_provision.items.find((i) => i.id === id)!;
  assert.deepEqual(item.amount, { amount: 1_200, currency: "EUR" });
  assert.equal(item.period, "MONTH");
  assert.equal(item.starts_on, "2050-01-01");
  assert.deepEqual(item.per_year, { amount: 14_400, currency: "EUR" });
  assert.equal(amount(item.per_year_base), 14_400);
  assert.equal(amount(r.state_provision.per_year), 14_400);
  assert.match(reason(r.provision.total), /no pension is recorded/, "state provision is not provision today");
  assert.deepEqual(r.provision.items, []);
  assert.deepEqual(await worth(), before, "state provision moved net worth");

  /* A merge patch: naming only the period keeps the amount. */
  assert.equal((await patch(headers, `/api/state-provisions/${id}`, { period: "YEAR" })).status, 200);
  assert.equal(amount((await read(headers)).state_provision.per_year), 1_200);
  assert.equal((await patch(headers, `/api/state-provisions/${id}`, { amount: 0 })).status, 400);
  const badPeriod = await patch(headers, `/api/state-provisions/${id}`, { period: "WEEK" });
  assert.equal(badPeriod.status, 422);
  assert.match((badPeriod.body as { detail?: string }).detail ?? "", /per month or per year/);

  assert.equal((await callApi("DELETE", `/api/state-provisions/${id}?dry_run=true`, { headers })).status, 200);
  assert.ok(await scope.store.stateProvisions.find(id), "a dry run deleted nothing");
  assert.equal((await callApi("DELETE", `/api/state-provisions/${id}`, { headers })).status, 200);
  assert.deepEqual((await read(headers)).state_provision.items, []);

  const audit = (await scope.store.audit.list(20)).filter((r) => r.actor === "PAT").map((r) => r.operation);
  assert.deepEqual([...new Set(audit)].sort(), ["createStateProvision", "deleteStateProvision", "updateStateProvision"]);
});

test("STATE PROVISION WITH NO EXCHANGE RATE IS NAMED, NOT SUMMED, AND A TOTAL OF NONE OF IT IS WITHHELD", async () => {
  const { headers } = await owner(GOALS);
  /* XXX is ISO 4217's "no currency": nothing in the suite records a rate for it. */
  const made = await callApi("POST", "/api/state-provisions", { headers, json: { ...statePay, currency: "XXX" } });
  const id = (made.body as { id: string }).id;
  const r = await read(headers);
  const item = r.state_provision.items.find((i) => i.id === id)!;
  assert.deepEqual(item.per_year, { amount: 14_400, currency: "XXX" }, "its own currency is always known");
  assert.match(reason(item.per_year_base), /exchange rate/);
  assert.deepEqual(r.state_provision.excluded.map((e) => e.id), [id]);
  assert.match(reason(r.state_provision.per_year), /exchange rate/);
});

test("STATE PROVISION IN ANOTHER CURRENCY IS CONVERTED AT THE LATEST RATE, AND THE SHORTFALL NAMES IT AS CONVERTED", async () => {
  const { scope, headers } = await owner(GOALS);
  /* XBA (a bond-market unit) is in no other test, so this rate is the only one for it. */
  await scope.shared.fx.record([{ quote: "XBA", date: "2024-02-01", rate: 2 }]);
  await saveProfile(scope, {
    preferences: { retirementDate: "2056-01-01", expectedRealReturn: 0, targetRetirementIncome: 3_000, withdrawalRate: 4 },
  });
  await callApi("POST", "/api/reported-pensions", { headers, json: { ...policy, value: 100_000 } });
  const id = ((await callApi("POST", "/api/state-provisions", {
    headers, json: { ...statePay, currency: "XBA" },
  })).body as { id: string }).id;

  const r = await read(headers);
  const item = r.state_provision.items.find((i) => i.id === id)!;
  /* 14,400 XBA a year at two to the euro. */
  assert.deepEqual(item.per_year, { amount: 14_400, currency: "XBA" });
  assert.equal(amount(item.per_year_base), 7_200);
  assert.equal(amount(r.shortfall.from_state), 7_200);
  assert.deepEqual(r.shortfall.state_converted.map((s) => s.id), [id]);
});

test("A STORED ASSUMPTION THAT IS NOT A NUMBER IS NULL, AND THE REFUSAL IT CAUSED IS READ, NOT A 500", async () => {
  const { scope, headers } = await owner(GOALS);
  /* NaN is stored as JSON null, which is how a damaged preference reaches the reading. */
  await saveProfile(scope, {
    preferences: {
      retirementDate: "2056-01-01", expectedRealReturn: NaN, retirementMonthlyFunding: NaN,
      targetRetirementIncome: 3_000, withdrawalRate: NaN,
    },
  });
  const r = await read(headers);
  assert.equal(r.projection.assumptions.real_return, null);
  assert.equal(r.projection.assumptions.monthly_funding, null);
  assert.match(reason(r.projection.pot), /not a rate/);
  assert.equal(r.shortfall.assumptions.withdrawal_rate, null);
  assert.match(reason(r.shortfall.per_year), /withdrawal rate/);
});

test("A FIGURE RESTING ON A PENSION BALANCE KHIPU DERIVED IS DERIVED AND NAMES IT; ONE THAT DOES NOT, IS NOT", async () => {
  /* The mapper, on a provenance the store cannot easily produce (net-worth.test.ts does
     the same): the real reading of a fresh scope, with its funded pension marked derived. */
  const { scope } = await owner(GOALS);
  const ctx = sessionContext(scope);
  await saveProfile(scope, {
    preferences: { retirementDate: "2056-01-01", expectedRealReturn: 0, targetRetirementIncome: 3_000 },
  });
  const account = (await scope.store.accounts.create({
    name: "Fund wrapper", sourceKey: `manual-${randomUUID()}`, institution: null, kind: "pension", currency: "EUR",
  })).id;
  await createPension(ctx, { name: "Policy", currentValue: 100_000, valueDate: "2025-03-31" });
  const domain = await getRetirement(ctx, undefined);
  assert.deepEqual(domain.derived, [], "an empty manual account's balance is not derived");

  const w = toWire({ ...domain, derived: [{ id: account, name: "Fund wrapper" }] });
  const prov = (f: unknown) => {
    const k = f as { provenance?: string; derived_from?: string[] };
    return [k.provenance, k.derived_from];
  };
  const derived = ["DERIVED", ["Fund wrapper"]];
  const funded = w.provision.items.find((i) => i.id === account) as { cost_basis: unknown; market_value: unknown };
  const reported = w.provision.items.find((i) => i.id !== account) as { value: unknown };
  assert.deepEqual(prov(w.provision.total), derived);
  assert.deepEqual(prov(funded.cost_basis), derived);
  assert.deepEqual(prov(funded.market_value), derived);
  assert.equal("provenance" in (reported.value as object), false, "a reported value is plain money");
  for (const f of [w.projection.pot, w.projection.from_holdings, w.shortfall.per_year, w.shortfall.from_pot]) {
    assert.deepEqual(prov(f), derived);
  }
  for (const f of [w.projection.from_funding, w.shortfall.from_state]) {
    assert.deepEqual(prov(f), ["REPORTED", undefined], "funding and state income rest on no balance");
  }
});

/* ------------------------------- permissions ------------------------------ */

test("goals.read READS AND CANNOT WRITE; A NEIGHBOUR'S PERMISSION READS NOTHING", async () => {
  const reader = await owner(["khipu.goals.read"]);
  assert.equal((await callApi("GET", "/api/retirement", { headers: reader.headers })).status, 200);
  assert.equal((await callApi("POST", "/api/reported-pensions", { headers: reader.headers, json: policy })).status, 403);
  assert.equal((await callApi("POST", "/api/state-provisions", { headers: reader.headers, json: statePay })).status, 403);

  const neighbour = await owner(["khipu.accounts.read", "khipu.budgets.read"]);
  assert.equal((await callApi("GET", "/api/retirement", { headers: neighbour.headers })).status, 403);
});
