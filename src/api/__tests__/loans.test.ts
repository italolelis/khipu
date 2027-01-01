import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   LOANS AND INSTALMENTS OVER HTTP (khipu-private#255), through `callApi`, so every response is
   also checked against the spec. What is proved:

     - a loan and its events, and a property's instalments, are created, read,
       changed and removed, each write answering the way the property writes do
       (201 with `Location`, merge patch, 204) and audited with the token that
       made it;
     - `dry_run` answers what the real call answers and leaves the store and the
       audit log as they were; an `Idempotency-Key` replays;
     - A BALANCE IS A DERIVED FIGURE AND A SCHEDULE THAT CANNOT BE BUILT IS
       WITHHELD WITH THE REASON, the whole body walked for a hole;
     - a repaid loan is kept and still listed, with its status;
     - one user never sees, changes or links anything of another's: a foreign
       loan, event, instalment or property is a 404, and so is linking an
       instalment to ANOTHER USER'S TRANSACTION.
--------------------------------------------------------------------------- */

const { callApi } = await import("./harness");
const { assertNoHoles } = await import("./figure-guard");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");

const PROBLEMS = "https://khipu.money/problems/";
const MERGE = "application/merge-patch+json";
const ALL = ["khipu.property.read", "khipu.property.write"] as const;

async function owner(permissions: string[] = [...ALL]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `l-${scope.userId}@example.invalid` });
  const account = (await scope.store.accounts.create({
    sourceKey: `manual-l-${scope.userId}`, name: "Main", institution: null, kind: "checking", currency: "EUR",
  })).id;
  const tx = await scope.store.transactions.create({
    accountId: account, date: "2026-02-01", amount: -2000, currency: "EUR",
    description: "SELLER INSTALMENT", counterparty: "Seller", externalId: "e-1",
  });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" },
    name: "agent", permissions: permissions as Parameters<typeof createToken>[1]["permissions"],
  });
  return { scope, tokenId: t.id, tx: tx.id, headers: { authorization: `Bearer ${t.secret}` } };
}

/** What the token changed, less the property `setup` made so there is something to borrow against. */
const changes = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(100)).filter((r) => r.actor === "PAT" && r.operation !== "createProperty");

const flat = { name: "Flat", country_code: "DE", purchase_price: 400000, contract_date: "2025-06-01" };
const mortgage = {
  name: "Mortgage", lender: "Example Bank", facility: 300000, annual_rate_pct: 3.5, method: "ANNUITY",
  term_months: 240, first_payment_on: "2026-01-01",
};

type Fig = { status: string; value?: { amount: number; currency: string } };
type Loan = {
  id: number; property_id?: number; name: string; status: string; currency: string;
  facility: { amount: number; currency: string }; drawn: Fig; outstanding: Fig; method: string;
  events: Array<{ id: number; kind: string; amount: { amount: number } }>; dry_run?: boolean; note?: string;
  lender?: string; next_payment?: { amount: { amount: number } };
};
type Inst = {
  id: number; kind: string; state: string; base_amount: { amount: number }; paid_on?: string;
  paid_amount?: { amount: number }; transaction_id?: number; dry_run?: boolean;
};

async function setup() {
  const o = await owner();
  const p = await callApi("POST", "/api/properties", { headers: o.headers, json: flat });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  return { ...o, propertyId: (p.body as { id: number }).id };
}

async function withLoan(extra: Record<string, unknown> = {}) {
  const o = await setup();
  const r = await callApi("POST", "/api/loans", {
    headers: o.headers, json: { ...mortgage, property_id: o.propertyId, ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { ...o, loanId: (r.body as Loan).id };
}

/* ---------------------------------- loans --------------------------------- */

test("CREATE ANSWERS 201 WITH LOCATION, THE BALANCE IS A DERIVED FIGURE, AND ONE AUDIT ROW NAMES THE TOKEN", async () => {
  const o = await setup();
  const r = await callApi("POST", "/api/loans", { headers: o.headers, json: { ...mortgage, property_id: o.propertyId } });
  assert.equal(r.status, 201);
  const l = r.body as Loan;
  assert.equal(r.headers.get("location"), `/api/loans/${l.id}`);
  assert.equal(l.status, "OPEN");
  assert.equal(l.currency, "EUR", "the property's own currency by default");
  assert.deepEqual(l.facility, { amount: 300000, currency: "EUR" });
  assert.equal(l.outstanding.status, "KNOWN");
  assert.ok(!("dry_run" in l) && !("note" in l), "absent is absent, never null");

  assert.deepEqual((await changes(o.scope)).map((x) => [x.actor, x.actorId, x.operation, x.target]),
    [["PAT", o.tokenId, "createLoan", `loan:${l.id}`]]);

  const one = await callApi("GET", `/api/loans/${l.id}`, { headers: o.headers });
  assert.equal(one.status, 200);
  assertNoHoles(one.body);
  const list = await callApi("GET", "/api/loans", { headers: o.headers });
  assertNoHoles(list.body);
  assert.equal((list.body as { items: Loan[] }).items.length, 1);
  assert.equal((await changes(o.scope)).length, 1, "reads append nothing");
});

test("A LOAN WITH NO PROPERTY IS A LOAN, AND property_id NARROWS THE LIST", async () => {
  const o = await setup();
  const car = await callApi("POST", "/api/loans", { headers: o.headers, json: { ...mortgage, name: "Car", currency: "EUR" } });
  assert.equal(car.status, 201);
  assert.ok(!("property_id" in (car.body as Loan)));
  await callApi("POST", "/api/loans", { headers: o.headers, json: { ...mortgage, property_id: o.propertyId } });
  const all = (await callApi("GET", "/api/loans", { headers: o.headers })).body as { items: Loan[] };
  assert.equal(all.items.length, 2);
  const forFlat = (await callApi("GET", `/api/loans?property_id=${o.propertyId}`, { headers: o.headers })).body as { items: Loan[] };
  assert.deepEqual(forFlat.items.map((x) => x.name), ["Mortgage"]);
});

test("DRY RUN: THE SAME BODY PLUS THE MARKER, AND NOTHING STORED OR LOGGED", async () => {
  const o = await setup();
  const dry = await callApi("POST", "/api/loans?dry_run=true", { headers: o.headers, json: mortgage });
  assert.equal(dry.status, 201);
  assert.equal((dry.body as Loan).dry_run, true);
  assert.equal((await o.scope.store.loans.list()).length, 0);
  assert.equal((await changes(o.scope)).length, 0);
});

test("A REFUSAL IS 422 WITH THE SENTENCE, A MALFORMED BODY NEVER REACHES THE OPERATION", async () => {
  const o = await setup();
  const blank = await callApi("POST", "/api/loans?dry_run=true", { headers: o.headers, json: { ...mortgage, name: "   " } });
  assert.equal(blank.status, 422);
  assert.equal((blank.body as { type: string }).type, `${PROBLEMS}refused`);
  assert.match((blank.body as { detail: string }).detail, /needs a name/);
  const bal = await callApi("POST", "/api/loans", { headers: o.headers, json: { ...mortgage, method: "BALLOON" } });
  /* An extensible enum: a value the contract does not list reaches the Operation,
     which names the ones it knows. */
  assert.equal(bal.status, 422);
  assert.match((bal.body as { detail: string }).detail, /Pick annuity, constant-principal or bullet/);
  assert.equal((await callApi("POST", "/api/loans", { headers: o.headers, json: { ...mortgage, facility: -1 } })).status, 400);
  assert.equal((await callApi("POST", "/api/loans", { headers: o.headers, json: { ...mortgage, first_payment_on: "2026-02-31" } })).status, 400);
  assert.equal((await o.scope.store.loans.list()).length, 0);
});

test("SAME IDEMPOTENCY-KEY REPLAYS: ONE LOAN, ONE AUDIT ROW", async () => {
  const o = await setup();
  const h = { ...o.headers, "idempotency-key": "loan-1" };
  const first = await callApi("POST", "/api/loans", { headers: h, json: mortgage });
  const second = await callApi("POST", "/api/loans", { headers: h, json: mortgage });
  assert.deepEqual(second.body, first.body);
  assert.equal(second.headers.get("idempotent-replayed"), "true");
  assert.equal((await o.scope.store.loans.list()).length, 1);
  assert.equal((await changes(o.scope)).length, 1);
});

test("PATCH IS A MERGE PATCH: null CLEARS AN OPTIONAL MEMBER, A REQUIRED ONE CANNOT BE CLEARED, THE TERMS SURVIVE A RENAME", async () => {
  const o = await withLoan();
  const patch = (body: unknown, query = "") =>
    callApi("PATCH", `/api/loans/${o.loanId}${query}`, { headers: o.headers, raw: { body: JSON.stringify(body), contentType: MERGE } });
  const renamed = await patch({ name: "Renamed", lender: null });
  assert.equal(renamed.status, 200);
  const l = renamed.body as Loan;
  assert.equal(l.name, "Renamed");
  assert.ok(!("lender" in l));
  const stored = (await o.scope.store.loans.list())[0]!;
  assert.deepEqual([stored.termMonths, stored.firstPaymentOn], [240, "2026-01-01"], "a rename erased nothing else");
  assert.equal((await patch({ name: null })).status, 400);
  assert.equal((await patch({ colour: "red" })).status, 400);

  const dry = await patch({ name: "Preview" }, "?dry_run=true");
  assert.deepEqual([(dry.body as Loan).name, (dry.body as Loan).dry_run], ["Preview", true]);
  assert.equal(((await callApi("GET", `/api/loans/${o.loanId}`, { headers: o.headers })).body as Loan).name, "Renamed");
});

test("CLOSING KEEPS THE LOAN AND SAYS SO; ONLY AN OPEN ONE COUNTS AS DEBT; DELETE IS 200 AND A DRY RUN KEEPS IT", async () => {
  const o = await withLoan();
  const debt = async () => {
    const p = (await callApi("GET", `/api/properties/${o.propertyId}`, { headers: o.headers })).body as { debt: Fig };
    return p.debt.value?.amount ?? 0;
  };
  assert.ok((await debt()) > 0);

  const dry = await callApi("PUT", `/api/loans/${o.loanId}/closure?dry_run=true`, { headers: o.headers });
  assert.deepEqual([(dry.body as Loan).status, (dry.body as Loan).dry_run], ["CLOSED", true]);
  assert.equal(((await callApi("GET", `/api/loans/${o.loanId}`, { headers: o.headers })).body as Loan).status, "OPEN");

  const closed = await callApi("PUT", `/api/loans/${o.loanId}/closure`, { headers: o.headers });
  assert.equal((closed.body as Loan).status, "CLOSED");
  assert.equal(await debt(), 0, "a repaid loan stops counting as owed");
  const listed = (await callApi("GET", "/api/loans", { headers: o.headers })).body as { items: Loan[] };
  assert.deepEqual(listed.items.map((x) => x.status), ["CLOSED"], "but stays on the record");

  const del = await callApi("DELETE", `/api/loans/${o.loanId}?dry_run=true`, { headers: o.headers });
  assert.equal(del.status, 200);
  assert.equal(del.headers.get("dry-run"), "true");
  assert.equal((await o.scope.store.loans.list()).length, 1);
  assert.equal((await callApi("DELETE", `/api/loans/${o.loanId}`, { headers: o.headers })).status, 200);
  assert.equal((await callApi("GET", `/api/loans/${o.loanId}`, { headers: o.headers })).status, 404);
});

/* ---------------------------------- events -------------------------------- */

test("A DISBURSEMENT RAISES WHAT IS DRAWN, AN OVERPAYMENT MOVES THE BALANCE, AND AN EVENT UNDER THE WRONG LOAN IS A 404", async () => {
  const o = await withLoan();
  const ev = (loanId: number, json: unknown, query = "") =>
    callApi("POST", `/api/loans/${loanId}/events${query}`, { headers: o.headers, json });

  const dry = await ev(o.loanId, { kind: "DISBURSEMENT", date: "2025-12-01", amount: 100000 }, "?dry_run=true");
  assert.equal(dry.status, 201);
  assert.equal((await o.scope.store.loans.events()).length, 0);
  assert.equal((await changes(o.scope)).filter((r) => r.operation === "addLoanEvent").length, 0);

  const made = await ev(o.loanId, { kind: "DISBURSEMENT", date: "2025-12-01", amount: 100000 });
  assert.equal(made.status, 201);
  const out = made.body as { event: { id: number; kind: string }; loan: Loan };
  assert.equal(made.headers.get("location"), `/api/loans/${o.loanId}/events/${out.event.id}`);
  assert.equal(out.event.kind, "DISBURSEMENT");
  assert.equal(out.loan.drawn.value?.amount, 100000);
  assertNoHoles(made.body);
  const outstandingBefore = out.loan.outstanding.value!.amount;

  const over = await ev(o.loanId, { kind: "OVERPAYMENT", date: "2026-03-01", amount: 20000 });
  assert.equal(over.status, 201);
  assert.ok((over.body as { loan: Loan }).loan.outstanding.value!.amount < outstandingBefore);
  assert.equal((await ev(o.loanId, { kind: "OVERPAYMENT", date: "2026-03-01", amount: 0 })).status, 400);

  const other = await callApi("POST", "/api/loans", { headers: o.headers, json: { ...mortgage, name: "Second" } });
  const otherId = (other.body as Loan).id;
  assert.equal((await callApi("DELETE", `/api/loans/${otherId}/events/${out.event.id}`, { headers: o.headers })).status, 404);
  assert.equal((await o.scope.store.loans.events()).length, 2);

  assert.equal((await callApi("DELETE", `/api/loans/${o.loanId}/events/${out.event.id}?dry_run=true`, { headers: o.headers })).status, 200);
  assert.equal((await o.scope.store.loans.events()).length, 2);
  assert.equal((await callApi("DELETE", `/api/loans/${o.loanId}/events/${out.event.id}`, { headers: o.headers })).status, 200);
  assert.equal((await o.scope.store.loans.events()).length, 1);
});

/* --------------------------------- schedule ------------------------------- */

test("THE SCHEDULE IS BY YEAR WITH ONE YEAR'S MONTHS ON REQUEST, AND IS WITHHELD WITH THE REASON WHEN THERE IS NOTHING TO AMORTISE", async () => {
  const o = await withLoan();
  const years = await callApi("GET", `/api/loans/${o.loanId}/schedule`, { headers: o.headers });
  assert.equal(years.status, 200);
  assertNoHoles(years.body);
  const s = years.body as { status: string; yearly: Array<{ year: number }>; months: unknown[]; total_interest: Fig };
  assert.equal(s.status, "KNOWN");
  assert.equal(s.yearly[0]!.year, 2026);
  assert.deepEqual(s.months, [], "no months unless a year is asked for");
  assert.ok(s.total_interest.value!.amount > 0);

  const year = (await callApi("GET", `/api/loans/${o.loanId}/schedule?year=2027`, { headers: o.headers })).body as typeof s;
  assert.equal(year.months.length, 12);

  const bare = await callApi("POST", "/api/loans", { headers: o.headers, json: { name: "Informal", facility: 5000, annual_rate_pct: 0, method: "BULLET" } });
  const none = await callApi("GET", `/api/loans/${(bare.body as Loan).id}/schedule`, { headers: o.headers });
  assertNoHoles(none.body);
  const w = none.body as { status: string; reason: string; reason_code: string };
  assert.deepEqual([w.status, w.reason_code], ["WITHHELD", "NO_TERMS"]);
  assert.match(w.reason, /no agreed term/);

  const undrawn = await callApi("POST", "/api/loans", {
    headers: o.headers, json: { ...mortgage, name: "Build", commitment_free_until: "2030-01-01", first_payment_on: "2030-01-01" },
  });
  await callApi("POST", `/api/loans/${(undrawn.body as Loan).id}/events`, {
    headers: o.headers, json: { kind: "DISBURSEMENT", date: "2099-01-01", amount: 1000 },
  });
  const later = await callApi("GET", `/api/loans/${(undrawn.body as Loan).id}/schedule`, { headers: o.headers });
  assert.equal(later.status, 200);
});

/* -------------------------------- instalments ----------------------------- */

test("INSTALMENTS: CREATE 201, A SERIES IS ONE WRITE, PAID KEEPS THE CONTRACT FIGURE, UNPAID IS THE UNDO", async () => {
  const o = await setup();
  const base = `/api/properties/${o.propertyId}`;
  const made = await callApi("POST", `${base}/instalments`, {
    headers: o.headers, json: { kind: "DEPOSIT", due_on: "2099-01-01", base_amount: 20000 },
  });
  assert.equal(made.status, 201);
  const i = made.body as Inst;
  assert.equal(made.headers.get("location"), `${base}/instalments/${i.id}`);
  assert.deepEqual([i.kind, i.state, i.base_amount.amount], ["DEPOSIT", "DUE", 20000]);
  assert.ok(!("paid_on" in i));

  const series = await callApi("POST", `${base}/instalment-series`, {
    headers: o.headers,
    json: { kind: "TOP_UP", first_due_on: "2099-02-01", count: 4, every_months: 3, base_amount: 5000 },
  });
  assert.equal(series.status, 201);
  assert.equal(series.headers.get("location"), `${base}/instalments`);
  const runs = (series.body as { items: Inst[] }).items;
  assert.deepEqual(runs.map((x) => x.kind), ["TOP_UP", "TOP_UP", "TOP_UP", "TOP_UP"]);
  const listed = (await callApi("GET", `${base}/instalments`, { headers: o.headers })).body as { items: Inst[]; currency: string };
  assert.equal(listed.items.length, 5);
  assertNoHoles(listed);

  const dryPaid = await callApi("PUT", `/api/instalments/${i.id}/payment?dry_run=true`, {
    headers: o.headers, json: { paid_on: "2026-02-01", paid_amount: 20150 },
  });
  assert.deepEqual([(dryPaid.body as Inst).state, (dryPaid.body as Inst).dry_run], ["PAID", true]);
  assert.equal((await o.scope.store.properties.findInstalment(i.id))?.paidOn, null);

  const paid = await callApi("PUT", `/api/instalments/${i.id}/payment`, {
    headers: o.headers, json: { paid_on: "2026-02-01", paid_amount: 20150 },
  });
  assert.equal(paid.status, 200);
  const p = paid.body as Inst;
  assert.deepEqual([p.state, p.base_amount.amount, p.paid_amount?.amount], ["PAID", 20000, 20150]);
  assert.equal((await callApi("PUT", `/api/instalments/${i.id}/payment`, {
    headers: o.headers, json: { paid_on: "2026-02-01", paid_amount: 0 },
  })).status, 400);

  const unpaid = await callApi("DELETE", `/api/instalments/${i.id}/payment`, { headers: o.headers });
  assert.equal(unpaid.status, 200);
  assert.equal((await o.scope.store.properties.findInstalment(i.id))?.paidOn, null);

  const patched = await callApi("PATCH", `/api/instalments/${i.id}`, {
    headers: o.headers, raw: { body: JSON.stringify({ base_amount: 21000, note: "agreed" }), contentType: MERGE },
  });
  assert.equal((patched.body as Inst).base_amount.amount, 21000);

  assert.equal((await callApi("DELETE", `/api/instalments/${i.id}?dry_run=true`, { headers: o.headers })).status, 200);
  assert.equal((await callApi("DELETE", `/api/instalments/${i.id}`, { headers: o.headers })).status, 200);
  assert.equal((await callApi("DELETE", `/api/instalments/${i.id}`, { headers: o.headers })).status, 404);

  /* Dry runs, the refused amount and the 404 delete logged nothing. */
  const rows = await changes(o.scope);
  assert.deepEqual(rows.map((r) => r.operation).sort(), [
    "addInstalment", "addInstalmentSeries", "removeInstalment",
    "setInstalmentPaid", "setInstalmentPaid", "updateInstalment",
  ]);
  assert.ok(rows.every((r) => r.actorId === o.tokenId));
});

test("A SERIES THAT IS TOO LONG OR ASKS FOR NOTHING IS REFUSED AND WRITES NOTHING", async () => {
  const o = await setup();
  const url = `/api/properties/${o.propertyId}/instalment-series`;
  const body = { kind: "INSTALMENT", first_due_on: "2099-01-01", every_months: 1, base_amount: 100 };
  assert.equal((await callApi("POST", url, { headers: o.headers, json: { ...body, count: 481 } })).status, 400);
  assert.equal((await callApi("POST", url, { headers: o.headers, json: { ...body, count: 0 } })).status, 400);
  const dry = await callApi("POST", `${url}?dry_run=true`, { headers: o.headers, json: { ...body, count: 3 } });
  assert.equal(dry.status, 201);
  assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
  assert.equal((await o.scope.store.properties.instalments()).length, 0);
});

test("LINKING A PAYMENT NEEDS IT TO BE PAID FIRST, KEEPS THE PAID FIGURES, AND SURVIVES CORRECTING THE AMOUNT", async () => {
  const o = await setup();
  const made = await callApi("POST", `/api/properties/${o.propertyId}/instalments`, {
    headers: o.headers, json: { kind: "INSTALMENT", due_on: "2026-02-01", base_amount: 2000 },
  });
  const id = (made.body as Inst).id;
  const link = (query = "") => callApi("PUT", `/api/instalments/${id}/payment-link${query}`, {
    headers: o.headers, json: { transaction_id: o.tx },
  });

  const early = await link();
  assert.equal(early.status, 422);
  assert.match((early.body as { detail: string }).detail, /Record it as paid first/);

  await callApi("PUT", `/api/instalments/${id}/payment`, { headers: o.headers, json: { paid_on: "2026-02-01", paid_amount: 2000 } });
  const dry = await link("?dry_run=true");
  assert.deepEqual([(dry.body as Inst).transaction_id, (dry.body as Inst).dry_run], [o.tx, true]);
  assert.equal((await o.scope.store.properties.findInstalment(id))?.transactionId, null);

  const linked = await link();
  assert.equal(linked.status, 200);
  assert.equal((linked.body as Inst).transaction_id, o.tx);

  const corrected = await callApi("PUT", `/api/instalments/${id}/payment`, {
    headers: o.headers, json: { paid_on: "2026-02-01", paid_amount: 1990 },
  });
  assert.equal((corrected.body as Inst).transaction_id, o.tx, "correcting an amount kept the link");
  assert.equal((corrected.body as Inst).paid_amount?.amount, 1990);

  await callApi("DELETE", `/api/instalments/${id}/payment`, { headers: o.headers });
  assert.equal((await o.scope.store.properties.findInstalment(id))?.transactionId, null, "unpaying clears the link");
});

/* --------------------------- permissions and isolation --------------------- */

test("PERMISSIONS: READ-ONLY CANNOT WRITE, WRITE-ONLY CANNOT READ, AND A REFUSED WRITE LOGS NOTHING", async () => {
  const ro = await owner(["khipu.read"]);
  assert.equal((await callApi("POST", "/api/loans", { headers: ro.headers, json: mortgage })).status, 403);
  assert.equal((await callApi("PUT", "/api/instalments/1/payment-link", { headers: ro.headers, json: { transaction_id: 1 } })).status, 403);
  assert.equal((await changes(ro.scope)).length, 0);
  assert.equal((await callApi("GET", "/api/loans", { headers: ro.headers })).status, 200);
  const wo = await owner(["khipu.property.write"]);
  assert.equal((await callApi("GET", "/api/loans", { headers: wo.headers })).status, 403);
  assert.equal((await callApi("GET", "/api/loans/1/schedule", { headers: wo.headers })).status, 403);
  assert.equal((await callApi("GET", "/api/loans", { headers: (await owner(["khipu.accounts.read"])).headers })).status, 403);
});

test("TWO-USER ISOLATION: A TOKEN NEVER SEES, CHANGES OR LINKS ANOTHER USER'S LOAN, EVENT, INSTALMENT OR TRANSACTION", async () => {
  const alice = await withLoan();
  const ev = await callApi("POST", `/api/loans/${alice.loanId}/events`, {
    headers: alice.headers, json: { kind: "DISBURSEMENT", date: "2025-12-01", amount: 1000 },
  });
  const eventId = (ev.body as { event: { id: number } }).event.id;
  const inst = await callApi("POST", `/api/properties/${alice.propertyId}/instalments`, {
    headers: alice.headers, json: { kind: "DEPOSIT", due_on: "2026-02-01", base_amount: 1000 },
  });
  const instId = (inst.body as Inst).id;
  await callApi("PUT", `/api/instalments/${instId}/payment`, {
    headers: alice.headers, json: { paid_on: "2026-02-01", paid_amount: 1000 },
  });

  const bob = await owner();
  const h = bob.headers;
  const loan = `/api/loans/${alice.loanId}`;
  const items = (await callApi("GET", "/api/loans", { headers: h })).body as { items: unknown[] };
  assert.deepEqual(items.items, []);
  const attempts: Array<[string, string, unknown?]> = [
    ["GET", loan], ["DELETE", loan], ["PUT", `${loan}/closure`], ["GET", `${loan}/schedule`],
    ["POST", `${loan}/events`, { kind: "OVERPAYMENT", date: "2026-03-01", amount: 1 }],
    ["DELETE", `${loan}/events/${eventId}`],
    ["GET", `/api/loans?property_id=${alice.propertyId}`],
    ["POST", "/api/loans", { ...mortgage, property_id: alice.propertyId }],
    ["GET", `/api/properties/${alice.propertyId}/instalments`],
    ["POST", `/api/properties/${alice.propertyId}/instalments`, { kind: "DEPOSIT", due_on: "2026-02-01", base_amount: 1 }],
    ["POST", `/api/properties/${alice.propertyId}/instalment-series`, { kind: "DEPOSIT", first_due_on: "2099-01-01", count: 2, every_months: 1, base_amount: 1 }],
    ["DELETE", `/api/instalments/${instId}`],
    ["PUT", `/api/instalments/${instId}/payment`, { paid_on: "2026-02-01", paid_amount: 1 }],
    ["DELETE", `/api/instalments/${instId}/payment`],
    ["PUT", `/api/instalments/${instId}/payment-link`, { transaction_id: bob.tx }],
  ];
  for (const [method, path, json] of attempts) {
    const r = await callApi(method, path, { headers: h, ...(json === undefined ? {} : { json }) });
    assert.equal(r.status, 404, `${method} ${path}`);
  }
  const patched = await callApi("PATCH", loan, { headers: h, raw: { body: JSON.stringify({ name: "Mine now" }), contentType: MERGE } });
  assert.equal(patched.status, 404);
  const patchedInst = await callApi("PATCH", `/api/instalments/${instId}`, { headers: h, raw: { body: JSON.stringify({ note: "x" }), contentType: MERGE } });
  assert.equal(patchedInst.status, 404);

  /* THE OTHER DIRECTION: Bob has his own loan and instalment, and Alice's
     transaction is not his to link. */
  const bobProperty = await callApi("POST", "/api/properties", { headers: h, json: flat });
  const bobInst = await callApi("POST", `/api/properties/${(bobProperty.body as { id: number }).id}/instalments`, {
    headers: h, json: { kind: "DEPOSIT", due_on: "2026-02-01", base_amount: 1000 },
  });
  const bobInstId = (bobInst.body as Inst).id;
  await callApi("PUT", `/api/instalments/${bobInstId}/payment`, { headers: h, json: { paid_on: "2026-02-01", paid_amount: 1000 } });
  const foreignLink = await callApi("PUT", `/api/instalments/${bobInstId}/payment-link`, { headers: h, json: { transaction_id: alice.tx } });
  assert.equal(foreignLink.status, 404, "another user's transaction is no such transaction");
  assert.equal((await bob.scope.store.properties.findInstalment(bobInstId))?.transactionId, null);
  const bobLoan = await callApi("POST", "/api/loans", { headers: h, json: mortgage });
  const foreignEvent = await callApi("POST", `/api/loans/${(bobLoan.body as Loan).id}/events`, {
    headers: h, json: { kind: "OVERPAYMENT", date: "2026-03-01", amount: 5, transaction_id: alice.tx },
  });
  assert.equal(foreignEvent.status, 404);

  /* Nothing of Alice's moved. */
  const still = (await callApi("GET", loan, { headers: alice.headers })).body as Loan;
  assert.deepEqual([still.name, still.status, still.events.length], ["Mortgage", "OPEN", 1]);
  assert.equal((await alice.scope.store.properties.findInstalment(instId))?.paidAmount, 1000);
  assert.deepEqual((await changes(bob.scope)).map((r) => r.operation).sort(),
    ["addInstalment", "createLoan", "setInstalmentPaid"]);
});

test("A LOAN DECLARES ITS DAY COUNT, AND A FORECAST ON AN ASSUMED ONE SAYS SO (#42)", async () => {
  const o = await setup();
  type Dated = Loan & { day_count?: string };
  const made = await callApi("POST", "/api/loans", {
    headers: o.headers, json: { ...mortgage, property_id: o.propertyId },
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const loan = made.body as Dated;
  assert.equal(loan.day_count, undefined, "nothing declared is absent, not a default");

  type Schedule = { total_interest: Fig & { derived_from?: string[] } };
  const schedule = async () =>
    (await callApi("GET", `/api/loans/${loan.id}/schedule`, { headers: o.headers })).body as Schedule;
  const assumed = await schedule();
  assert.ok(assumed.total_interest.derived_from!.some((s) => s.includes("assumed")));

  const patch = (day_count: string | null) => callApi("PATCH", `/api/loans/${loan.id}`, {
    headers: o.headers, raw: { body: JSON.stringify({ day_count }), contentType: MERGE },
  });
  assert.equal(((await patch("ACTUAL_360")).body as Dated).day_count, "ACTUAL_360");
  const declared = await schedule();
  assert.ok(!declared.total_interest.derived_from!.some((s) => s.includes("assumed because the loan declares")));
  assert.ok(declared.total_interest.derived_from!.some((s) => s.includes("act/360")),
    "a declared convention is named, so the schedule reads on its own");
  assert.ok(declared.total_interest.value!.amount > assumed.total_interest.value!.amount,
    "act/360 charges more days than 30/360");

  /* HOW THE FIRST PERIOD WAS CHARGED is said too: whole where no payout is recorded,
     and with what is left out where one predates the period. */
  const says = async (what: RegExp) =>
    (await schedule()).total_interest.derived_from!.some((s) => what.test(s));
  assert.equal(await says(/no payout date is recorded/), true);
  assert.equal(await says(/is not included/), false);
  // The first payment is 1 January, so the period opens on 1 December and this is before it.
  const paidOut = await callApi("POST", `/api/loans/${loan.id}/events`, {
    headers: o.headers, json: { kind: "DISBURSEMENT", date: "2025-11-15", amount: 300000 },
  });
  assert.equal(paidOut.status, 201, JSON.stringify(paidOut.body));
  assert.equal(await says(/interest before 2025-12-01 is not included/), true);
  assert.equal(await says(/no payout date is recorded/), false);

  assert.equal((await patch("LUNAR")).status, 422);
  assert.equal(((await patch(null)).body as Dated).day_count, undefined, "null takes the declaration back");
});
