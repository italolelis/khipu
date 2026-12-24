import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   EVERY `202` IN THE SPEC POINTS AT ITS JOB(S). The `Location` of a job-starting
   operation used to be rebuilt per request by stripping a hand-kept list of
   resource names off the path (`prefixOf`), so the next resource that started a job
   and missed the list would have answered a `Location` that led nowhere, with every
   test green. The base is now the router's (`apiBaseOf`) and every handler builds the
   reply through `acceptedJob`; this test is the net under both.

   IT ENUMERATES THE SPEC, NOT A LIST OF ITS OWN: each operation declaring a `202`
   must have a case below, so a new one fails here until somebody writes how to
   start it. Each case runs the real handler through `callApi` (a dry run where one
   is enough, a real start where the Operation needs no model), and the assertion is
   that `Location` is `/api/jobs/{id}` for the job in the body, or `/api/jobs` for a
   reply that started several. No model is reached: a dry run claims and rolls back.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "cd".repeat(32);

const { callApi } = await import("./harness");
const { scopeFor } = await import("@/lib/scope");
const { createToken, ALL_PERMISSIONS } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");
const { saveCredentials, setStatus } = await import("@/lib/sources/credentials");
const { saveProfile } = await import("@/lib/profile");
const { ADAPTERS } = await import("@/lib/sources/registry");
const { loadSpec, METHODS } = await import("@/api/spec");

type Headers = Record<string, string>;
type Ctx = { headers: Headers; scope: ReturnType<typeof scopeFor> };
type Reply = Awaited<ReturnType<typeof callApi>>;

function twoHundredAndTwos(): Array<{ operationId: string; method: string; template: string }> {
  const out: Array<{ operationId: string; method: string; template: string }> = [];
  for (const [template, item] of Object.entries(loadSpec().paths)) {
    for (const m of METHODS) {
      const op = item[m];
      if (op?.responses["202"] && op.operationId) out.push({ operationId: op.operationId, method: m.toUpperCase(), template });
    }
  }
  return out;
}

async function owner(): Promise<Ctx> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `loc-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-02", amount: -5, description: "COFFEE SHOP", externalId: "t1",
  });
  /* ENOUGH FOR EVERY OPERATION'S PRECONDITIONS: a few categories to file into or group,
     and three months of one category's spending, which the budget plan wants: it
     averages over the months a bank reaches, so months nothing was imported for no
     longer pad the count. */
  const cats: string[] = [];
  for (const [name, slug] of [["Food", "food"], ["Coffee", "coffee"], ["Lunch", "lunch"]] as const) {
    cats.push((await scope.store.categories.create({ name, slug, bucket: "variable" })).id);
  }
  for (const [i, date] of ["2026-02-03", "2026-03-03", "2026-04-03"].entries()) {
    const t = await scope.store.transactions.create({
      accountId: account.id, date, amount: -9, description: "LUNCH SPOT", externalId: `lunch-${i}`,
    });
    await scope.store.transactions.reclassify(t.id, { categoryId: cats[2]!, manualCategory: true });
  }
  await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  await saveProfile(scope, { preferences: { netMonthlyIncome: 3000 } });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions: [...ALL_PERMISSIONS] });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

const id = (r: Reply) => (r.body as { id: number | string }).id;

async function created(c: Ctx, path: string, json: unknown): Promise<number | string> {
  const r = await callApi("POST", path, { headers: c.headers, json });
  assert.equal(r.status, 201, `${path}: ${JSON.stringify(r.body)}`);
  return id(r);
}

/** A stub bank, connected, so a sync has something to start. */
async function connected(c: Ctx): Promise<string> {
  const sid = `stub-${randomUUID().slice(0, 8)}`;
  ADAPTERS.push({
    id: sid, name: `Stub ${sid}`, kind: "api", category: "bank",
    capabilities: {} as never, description: "A stub", setupHint: "",
    credentialFields: [{ key: "apiKey", label: "Key", type: "secret", required: true }],
    test: async () => ({ ok: true, detail: "Stub account" }),
    fetch: async () => ({ accounts: [], transactions: [], holdings: [], warnings: [] }),
  });
  await saveCredentials(c.scope, sid, { apiKey: "secret-key-1234" });
  await setStatus(c.scope, sid, "connected", "ok", true);
  return sid;
}

type Case = (c: Ctx) => Promise<{ reply: Reply; several?: boolean }>;
const post = (path: string | ((c: Ctx) => Promise<string>), json?: unknown): Case => async (c) => {
  const p = typeof path === "string" ? path : await path(c);
  return { reply: await callApi("POST", `${p}?dry_run=true`, { headers: c.headers, ...(json === undefined ? {} : { json }) }) };
};

const CASES: Record<string, Case> = {
  requestPriceRefresh: post("/api/price-refreshes"),
  requestRuleSuggestions: post("/api/rule-suggestions"),
  requestCategorySuggestions: post("/api/category-suggestions"),
  requestStructureSuggestions: post("/api/structure-suggestions"),
  suggestGoals: post("/api/goal-suggestions"),
  requestBudgetPlan: post("/api/budget-plan-suggestions"),
  requestAdviceRefresh: post("/api/advice-refreshes"),
  requestValuationResearch: post(
    async (c) => `/api/properties/${await created(c, "/api/properties", {
      name: "Flat", country_code: "DE", purchase_price: 400000, contract_date: "2025-06-01",
    })}/valuation-researches`,
    {},
  ),
  lookUpTerms: async (c) => {
    const sub = await created(c, "/api/subscriptions", { name: "Gym", amount: 30, cycle: "MONTHLY", kind: "MEMBERSHIP" });
    return { reply: await callApi("POST", "/api/subscription-term-lookups?dry_run=true", {
      headers: c.headers, json: { subscription_ids: [sub] },
    }) };
  },
  requestNewsCheck: async (c) => {
    const employer = await created(c, "/api/employers", { name: "Acme Widgets" });
    await callApi("PUT", `/api/employers/${employer}/news-watch`, { headers: c.headers, json: { watching: true } });
    return { reply: await callApi("POST", `/api/employers/${employer}/news-checks?dry_run=true`, { headers: c.headers }) };
  },
  /* --- #152 --- the newest year past its Wrapped cutoff on the real clock */
  wrapYear: async (c) => {
    const { today } = await import("@/lib/clock");
    const { isWrappable, wrappedCutoff } = await import("@/lib/wrapped/cutoff");
    const now = Number(today().slice(0, 4));
    const year = isWrappable(now, today(), wrappedCutoff()) ? now : now - 1;
    return post(`/api/wrapped/${year}`)(c);
  },
  /* --- end #152 --- */
  /* --- #47 --- a country whose pack classifies securities, which the research needs */
  proposeTaxClassifications: async (c) => {
    await saveProfile(c.scope, { residence: "DE" });
    return post("/api/tax/classifications/proposals")(c);
  },
  /* --- end #47 --- */
  /* --- #62 --- a country whose pack has work expenses, and the year's occupation confirmed */
  proposeWorkExpenses: async (c) => {
    const { taxYearOf } = await import("@/lib/tax/pack");
    const { today } = await import("@/lib/clock");
    const { updateTaxOccupation } = await import("@/services/tax");
    const year = taxYearOf(today());
    await saveProfile(c.scope, { residence: "DE" });
    await updateTaxOccupation(sessionContext(c.scope), { year, occupation: "Nurse" });
    return post(`/api/tax/years/${year}/work-expenses/proposals`)(c);
  },
  /* --- end #62 --- */
  // Two start together, so the reply is a list and `Location` is the collection.
  createSync: async (c) => {
    await connected(c);
    await connected(c);
    return { several: true, reply: await callApi("POST", "/api/syncs", { headers: c.headers, json: { all: true } }) };
  },
};

test("THE SPEC'S 202s ARE EXACTLY THE ONES THIS TEST KNOWS HOW TO START", () => {
  const ids = twoHundredAndTwos().map((o) => o.operationId).sort();
  assert.ok(ids.length >= 11, `only ${ids.length} 202s found; the spec read lost its place`);
  assert.deepEqual(ids, Object.keys(CASES).sort(),
    "an operation that answers 202 needs a case here, and a case needs an operation");
});

for (const op of twoHundredAndTwos()) {
  test(`${op.method} ${op.template} (${op.operationId}) ANSWERS 202 WITH LOCATION AT ITS JOB`, async () => {
    const run = CASES[op.operationId];
    assert.ok(run, `${op.operationId} has no case`);
    const { reply, several } = await run(await owner());
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    const location = reply.headers.get("location");
    if (several) {
      assert.equal(location, "/api/jobs");
      return;
    }
    assert.equal(location, `/api/jobs/${(reply.body as { id: string }).id}`);
    // The same base builds `result_href`, so a job read back through it resolves.
    const read = await callApi("GET", location!, { headers: (await owner()).headers });
    assert.ok([200, 404].includes(read.status), "the Location is a path the API serves");
  });
}
