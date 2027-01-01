import assert from "node:assert/strict";
import { test } from "node:test";
import { callApi } from "@/api/__tests__/harness";
import { startMcp, textOf, unfilteredTools, type McpHarness } from "./harness";

/* ---------------------------------------------------------------------------
   THE PROPERTY WRITES AND THE HAND-KEPT ROWS, table-driven over the mechanism that
   write-tools.test.ts pins once. Per tool: a preview leaves every reading and the audit
   log as they were; a confirm commits once, audited under the token; a second confirm of
   the same handle writes nothing more. Then what a table cannot show: a run of
   instalments, clearing with null, paid and unpaid, the arguments a tool refuses itself,
   and a deletion that says what goes with it. Invented values only.
--------------------------------------------------------------------------- */

const PERMISSIONS: Parameters<typeof startMcp>[0] = {
  permissions: [
    "khipu.property.write", "khipu.transactions.write", "khipu.subscriptions.write", "khipu.accounts.write", "khipu.read",
  ],
};

type Seed = Awaited<ReturnType<typeof seed>>;

async function seed(mcp: McpHarness) {
  const post = async (path: string, json: unknown) => {
    const r = await callApi("POST", path, { headers: { authorization: `Bearer ${mcp.token}` }, json });
    assert.equal(r.status, 201, `${path}: ${JSON.stringify(r.body)}`);
    return r.body as { id: number };
  };
  const property = (await post("/api/properties", { name: "Flat", country_code: "DE", purchase_price: 400000, contract_date: "2025-06-01", note: "old" })).id;
  const cost = (await post(`/api/properties/${property}/costs`, { kind: "notary", amount: 4000, due_on: "2025-07-01", note: "first bill" })).id;
  const instalment = (await post(`/api/properties/${property}/instalments`, { kind: "INSTALMENT", due_on: "2025-09-01", base_amount: 50000 })).id;
  const valuation = ((await post(`/api/properties/${property}/valuations`, { value: 450000, method: "APPRAISAL", as_of: "2025-08-01", source: "Bank" })) as unknown as { valuation: { id: number } }).valuation.id;
  const loan = (await post("/api/loans", {
    name: "Mortgage", property_id: property, facility: 300000, annual_rate_pct: 3.5, method: "ANNUITY", term_months: 300, first_payment_on: "2026-01-01", lender: "Bank",
  })).id;
  const event = ((await post(`/api/loans/${loan}/events`, { kind: "DISBURSEMENT", date: "2025-07-01", amount: 200000 })) as unknown as { event: { id: number } }).event.id;
  const account = ((await post("/api/accounts", { name: "Wallet", kind: "cash", currency: "EUR" })) as unknown as { id: string }).id;
  const transaction = (await post("/api/transactions", { account_id: account, date: "2025-06-02", amount: -12, description: "Market" })).id;
  const subscription = (await post("/api/subscriptions", { name: "Stream", amount: 10, currency: "EUR", cycle: "MONTHLY", anchor_on: "2025-06-03" })).id;
  return { property, cost, instalment, valuation, loan, event, account, transaction, subscription };
}

const ok = async (mcp: McpHarness, tool: string, args: Record<string, unknown> = {}) => {
  const r = await mcp.callTool(tool, args);
  assert.notEqual(r.isError, true, `${tool}: ${textOf(r)}`);
  return r;
};

/** Every reading a write here could move, as one string to compare before and after. */
async function snapshot(mcp: McpHarness, s: Seed) {
  const out: unknown[] = [];
  out.push((await ok(mcp, "list_properties")).structuredContent);
  const rows = await mcp.callTool("get_property", { property_id: s.property });
  out.push(rows.isError ? "gone" : rows.structuredContent);
  out.push((await ok(mcp, "search_transactions")).structuredContent);
  out.push((await ok(mcp, "list_subscriptions")).structuredContent);
  return JSON.stringify(out);
}

const changes = async (mcp: McpHarness) => (await mcp.scope.store.audit.list(200)).filter((r) => r.actor === "PAT");

type Written = { status: string; confirmation?: string; result: Record<string, unknown> };
const written = (r: Awaited<ReturnType<McpHarness["callTool"]>>) => r.structuredContent as Written;

/** Preview, then confirm: what an agent does with a request it understood. */
async function commit(mcp: McpHarness, tool: string, args: Record<string, unknown>) {
  const p = await ok(mcp, tool, args);
  const done = await ok(mcp, tool, { ...args, confirm: written(p).confirmation });
  assert.equal(written(done).status, "COMMITTED");
  return { result: written(done).result as never, text: textOf(done), preview: textOf(p) };
}

const CASES: Array<{ name?: string; tool: string; args: (s: Seed) => Record<string, unknown> }> = [
  { tool: "create_property", args: () => ({ name: "House", country_code: "DE", purchase_price: 600000, contract_date: "2025-10-01", area_sqm: 120, ownership_share: 0.5 }) },
  { tool: "update_property", args: (s) => ({ property_id: s.property, name: "Flat 2", handover_date: "2026-02-01", ownership_share: 0.5 }) },
  { tool: "delete_property", args: (s) => ({ property_id: s.property }) },
  { tool: "add_property_cost", args: (s) => ({ property_id: s.property, kind: "transfer-tax", amount: 24000, due_on: "2025-08-01" }) },
  { tool: "update_property_cost", args: (s) => ({ property_id: s.property, cost_id: s.cost, amount: 4200, paid_on: "2025-07-02" }) },
  { tool: "add_instalments", args: (s) => ({ property_id: s.property, kind: "HANDOVER", due_on: "2026-02-01", base_amount: 90000 }) },
  { name: "a run", tool: "add_instalments", args: (s) => ({ property_id: s.property, kind: "INSTALMENT", due_on: "2026-01-15", base_amount: 1000, count: 3, every_months: 1 }) },
  { tool: "update_instalment", args: (s) => ({ instalment_id: s.instalment, due_on: "2025-10-01", base_amount: 55000 }) },
  { tool: "set_instalment_payment", args: (s) => ({ instalment_id: s.instalment, paid: true, paid_on: "2025-09-02", paid_amount: 50100 }) },
  { tool: "add_valuation", args: (s) => ({ property_id: s.property, value: 470000, method: "OWNER", as_of: "2025-12-01", source: "Me" }) },
  { tool: "choose_valuation", args: (s) => ({ property_id: s.property, valuation_id: s.valuation }) },
  { tool: "create_loan", args: (s) => ({ name: "Second", property_id: s.property, facility: 20000, annual_rate_pct: 5, method: "BULLET", term_months: 24, first_payment_on: "2026-01-01" }) },
  { tool: "update_loan", args: (s) => ({ loan_id: s.loan, annual_rate_pct: 3.2, lender: "Other bank" }) },
  { tool: "close_loan", args: (s) => ({ loan_id: s.loan }) },
  { tool: "add_loan_event", args: (s) => ({ loan_id: s.loan, kind: "OVERPAYMENT", date: "2025-12-01", amount: 5000 }) },
  { name: "COST", tool: "delete_property_item", args: (s) => ({ kind: "COST", id: s.cost, property_id: s.property }) },
  { name: "INSTALMENT", tool: "delete_property_item", args: (s) => ({ kind: "INSTALMENT", id: s.instalment }) },
  { name: "VALUATION", tool: "delete_property_item", args: (s) => ({ kind: "VALUATION", id: s.valuation, property_id: s.property }) },
  { name: "LOAN", tool: "delete_property_item", args: (s) => ({ kind: "LOAN", id: s.loan }) },
  { name: "LOAN_EVENT", tool: "delete_property_item", args: (s) => ({ kind: "LOAN_EVENT", id: s.event, loan_id: s.loan }) },
  { tool: "add_transaction", args: (s) => ({ account_id: s.account, date: "2025-06-05", amount: -8.5, description: "Bakery", note: "cash" }) },
  { tool: "delete_transaction", args: (s) => ({ transaction_id: s.transaction }) },
  { tool: "delete_subscription", args: (s) => ({ subscription_id: s.subscription }) },
];

for (const c of CASES) {
  test(`${c.tool}${c.name ? ` (${c.name})` : ""}: A PREVIEW CHANGES NOTHING, A CONFIRM COMMITS ONCE, A SECOND CONFIRM WRITES NOTHING MORE`, async () => {
    const mcp = await startMcp(PERMISSIONS);
    try {
      const s = await seed(mcp);
      const args = c.args(s);
      const before = await snapshot(mcp, s);
      const auditBefore = (await changes(mcp)).length;

      const p = await ok(mcp, c.tool, args);
      assert.equal(written(p).status, "PREVIEW");
      assert.match(textOf(p), /nothing changed/);
      assert.equal(await snapshot(mcp, s), before, "the preview left every reading as it was");
      assert.equal((await changes(mcp)).length, auditBefore, "and the audit log");

      const confirmed = { ...args, confirm: written(p).confirmation };
      const done = await ok(mcp, c.tool, confirmed);
      assert.equal(written(done).status, "COMMITTED");
      const after = await snapshot(mcp, s);
      assert.notEqual(after, before, "the confirm changed what is read");
      const rows = await changes(mcp);
      assert.equal(rows.length, auditBefore + 1, "one audit row");
      assert.equal(rows[0]?.actorId, mcp.tokenId, "naming the token");

      await ok(mcp, c.tool, confirmed);
      assert.equal(await snapshot(mcp, s), after, "a second confirm writes nothing more");
      assert.equal((await changes(mcp)).length, auditBefore + 1);
    } finally { await mcp.close(); }
  });
}

test("get_property LISTS EVERY ROW WITH THE ID THE WRITES TAKE", async () => {
  const mcp = await startMcp(PERMISSIONS);
  try {
    const s = await seed(mcp);
    const r = (await ok(mcp, "get_property", { property_id: s.property })).structuredContent as Record<"costs" | "instalments" | "valuations", Array<{ id: number }>>;
    assert.deepEqual([r.costs, r.instalments, r.valuations].map((l) => l.map((x) => x.id)), [[s.cost], [s.instalment], [s.valuation]]);
    const none = await mcp.callTool("get_property", { property_id: 999999 });
    assert.equal(none.isError, true, "a property that is not the owner's is an error, not an empty one");
  } finally { await mcp.close(); }
});

test("A FIELD LEFT OUT STAYS AND NULL CLEARS IT", async () => {
  const mcp = await startMcp(PERMISSIONS);
  try {
    const s = await seed(mcp);
    const kept = await commit(mcp, "update_property_cost", { property_id: s.property, cost_id: s.cost, amount: 4200 });
    assert.equal((kept.result as { cost: { note?: string } }).cost.note, "first bill");
    const cleared = await commit(mcp, "update_property_cost", { property_id: s.property, cost_id: s.cost, note: null });
    assert.equal("note" in (cleared.result as { cost: object }).cost, false);
  } finally { await mcp.close(); }
});

test("A RUN OF INSTALMENTS IS WRITTEN WHOLE, AND HALF A RUN IS REFUSED BEFORE ANYTHING IS SENT", async () => {
  const mcp = await startMcp(PERMISSIONS);
  try {
    const s = await seed(mcp);
    const base = { property_id: s.property, kind: "INSTALMENT", due_on: "2026-01-15", base_amount: 1000 };
    const run = await commit(mcp, "add_instalments", { ...base, count: 3, every_months: 1 });
    assert.deepEqual((run.result as { instalments: Array<{ due_on: string }> }).instalments.map((i) => i.due_on), ["2026-01-15", "2026-02-15", "2026-03-15"]);
    assert.match(run.text, /3 instalments of 1,000\.00 EUR from 2026-01-15 to 2026-03-15/);

    const sentBefore = mcp.requests.length;
    for (const half of [{ count: 3 }, { every_months: 1 }]) {
      const r = await mcp.callTool("add_instalments", { ...base, ...half });
      assert.equal(r.isError, true);
      assert.match(textOf(r), /both count and every_months/);
    }
    assert.equal(mcp.requests.length, sentBefore);
  } finally { await mcp.close(); }
});

test("AN INSTALMENT IS PAID FOR WHAT LEFT THE ACCOUNT, AND CAN BE MADE UNPAID AGAIN", async () => {
  const mcp = await startMcp(PERMISSIONS);
  try {
    const s = await seed(mcp);
    const bad = await mcp.callTool("set_instalment_payment", { instalment_id: s.instalment, paid: true });
    assert.equal(bad.isError, true);
    assert.match(textOf(bad), /needs paid_on and paid_amount/);

    await commit(mcp, "set_instalment_payment", { instalment_id: s.instalment, paid: true, paid_on: "2025-09-02", paid_amount: 50100 });
    const read = async () => ((await ok(mcp, "get_property", { property_id: s.property })).structuredContent as { instalments: Array<{ state: string; base_amount: { amount: number }; paid_amount?: { amount: number } }> }).instalments[0]!;
    assert.deepEqual([(await read()).state, (await read()).base_amount.amount, (await read()).paid_amount?.amount], ["PAID", 50000, 50100]);
    const undone = await commit(mcp, "set_instalment_payment", { instalment_id: s.instalment, paid: false });
    assert.match(undone.text, /unpaid again/);
    assert.notEqual((await read()).state, "PAID");
  } finally { await mcp.close(); }
});

test("delete_property_item NAMES THE PARENT IT IS MISSING, AND DELETES NOTHING UNDER THE WRONG ONE", async () => {
  const mcp = await startMcp(PERMISSIONS);
  try {
    const s = await seed(mcp);
    const before = await snapshot(mcp, s);
    for (const [args, what] of [
      [{ kind: "COST", id: s.cost }, /needs its property_id/],
      [{ kind: "VALUATION", id: s.valuation }, /needs its property_id/],
      [{ kind: "LOAN_EVENT", id: s.event }, /needs its loan_id/],
    ] as const) {
      const r = await mcp.callTool("delete_property_item", args);
      assert.equal(r.isError, true);
      assert.match(textOf(r), what);
    }
    const wrong = await mcp.callTool("delete_property_item", { kind: "COST", id: s.cost, property_id: 999999 });
    assert.equal(wrong.isError, true);
    assert.equal(await snapshot(mcp, s), before);
  } finally { await mcp.close(); }
});

test("A LOAN'S DAY COUNT REACHES THE API: SET ON A NEW LOAN, CHANGED, AND CLEARED WITH NULL", async () => {
  const mcp = await startMcp(PERMISSIONS);
  try {
    const s = await seed(mcp);
    const dayCount = (r: { result: unknown }) => (r.result as { loan: { day_count?: string } }).loan.day_count;
    const made = await commit(mcp, "create_loan", { name: "Second", facility: 20000, annual_rate_pct: 5, method: "BULLET", day_count: "ACTUAL_360" });
    assert.equal(dayCount(made), "ACTUAL_360");
    assert.equal(dayCount(await commit(mcp, "update_loan", { loan_id: s.loan, day_count: "ACTUAL_365" })), "ACTUAL_365");
    assert.equal(dayCount(await commit(mcp, "update_loan", { loan_id: s.loan, day_count: null })), undefined);
  } finally { await mcp.close(); }
});

test("A REPAID LOAN STAYS AS HISTORY AND STOPS COUNTING AS OWED", async () => {
  const mcp = await startMcp(PERMISSIONS);
  try {
    const s = await seed(mcp);
    await commit(mcp, "close_loan", { loan_id: s.loan });
    const p = ((await ok(mcp, "list_properties")).structuredContent as { items: Array<{ debt: { value?: { amount: number } }; loans: Array<{ id: number }> }> }).items[0]!;
    assert.deepEqual(p.loans.map((l) => l.id), [s.loan]);
    assert.equal(p.debt.value?.amount, 0);
  } finally { await mcp.close(); }
});

test("A TRANSACTION A BANK REPORTED IS NOT DELETED, AND THE REFUSAL SAYS SO", async () => {
  const mcp = await startMcp(PERMISSIONS);
  try {
    const s = await seed(mcp);
    const { id } = await mcp.scope.store.transactions.create({
      accountId: s.account, date: "2025-06-09", amount: -20, currency: "EUR", description: "CINEMA", counterparty: "Cinema", externalId: "b-1",
    });
    const r = await mcp.callTool("delete_transaction", { transaction_id: id });
    assert.equal(r.isError, true, textOf(r));
    assert.ok(await mcp.scope.store.transactions.find(id));
  } finally { await mcp.close(); }
});

for (const [tool, args, permission] of [
  ["update_property", { property_id: 1, name: "x" }, /khipu\.property\.write/],
  ["get_property", { property_id: 1 }, /khipu\.property\.read/],
  ["delete_transaction", { transaction_id: 1 }, /khipu\.transactions\.write/],
  ["delete_subscription", { subscription_id: 1 }, /khipu\.subscriptions\.write/],
] as const) {
  test(`${tool}: A TOKEN WITHOUT THE PERMISSION GETS AN ERROR NAMING IT`, async () => {
    const mcp = await startMcp({ permissions: ["khipu.accounts.read"], tools: unfilteredTools() });
    try {
      const r = await mcp.callTool(tool, args);
      assert.equal(r.isError, true);
      assert.match(textOf(r), permission);
    } finally { await mcp.close(); }
  });
}
