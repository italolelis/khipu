import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
/* Aliased: oxlint's rules-of-hooks reads any call named `use*` as a React hook, outside a component too. */
import { useAggregator as installAggregator } from "@/lib/aggregators/registry";
import { ingest } from "@/lib/sources/importer";
import { fakeAggregator, type FakeAggregator, type FakeBank } from "@/lib/aggregators/__tests__/fake-aggregator";
import {
  OperationRefused, PermissionDenied, sessionContext,
  type Actor, type Ctx, type Permission,
} from "@/services/operation";
import {
  BankConsentRefused, bankConsentReturnUrl, completeBankConsent, disconnectBank, listBankConnections, listBanks, startBankConsent,
  RENEWAL_NOTICE_DAYS, type BankConnectionView,
} from "@/services/bank-connections";
import { requestSync, requestSyncAll } from "@/services/sources";

/* ---------------------------------------------------------------------------
   CONNECTING A BANK, DRIVEN AT SEAM 1 (spec #73 § Testing Decisions, #82): the
   Operations run against the in-process fake Aggregator and a real store, and
   assert what comes back and what the store holds afterwards. Each scenario the
   fake scripts has a test here. NO TEST REACHES THE NETWORK.

   The only call records asserted are what a Service SENT (the PSU headers, the
   window, a session ended), because those are statements about what was sent.
--------------------------------------------------------------------------- */

const BASE = "https://khipu.example.invalid";
process.env.APP_BASE_URL = BASE;

const DAY = 86_400;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const IBAN_A = "DE00000000000000000001";
const IBAN_B = "DE00000000000000000002";
const PSU = { "Psu-Ip-Address": "192.0.2.1", "Psu-User-Agent": "test-browser" };

async function user(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `bank-${scope.userId}@example.invalid` });
  /* The fake never opens the key: any sealed string passes the readiness checks. */
  await scope.store.aggregator.saveApplication({ secret: "sealed", appId: "app-1", keyAlgorithm: "RS256", status: "connected" });
  return scope;
}

const ctxOf = (scope: Scope): Ctx => sessionContext(scope);
const pat = (scope: Scope, permissions: Permission[]): Ctx =>
  ({ scope, actor: { kind: "PAT", id: "tok", permissions } as Actor });

async function settle(scope: Scope, id: string) {
  for (let i = 0; i < 400; i++) {
    const j = await scope.store.jobs.find(Number(id));
    if (j && j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the job never finished");
}

const exampleBank = (over: Partial<FakeBank> = {}): FakeBank => ({
  name: "Example Bank",
  country: "DE",
  accounts: [{
    iban: IBAN_A, name: "Current", balance: 250,
    rows: [
      { date: "2026-11-02", amount: -12.5, description: "Coffee shop", counterparty: "Cafe", counterpartyIban: IBAN_B, ref: "r1" },
      { date: "2026-11-03", amount: 2000, description: "Salary", counterparty: "Employer", counterpartyIban: IBAN_B, ref: "r2" },
    ],
  }],
  ...over,
});

async function withFake<T>(fake: FakeAggregator, fn: () => Promise<T>): Promise<T> {
  const restore = installAggregator(() => fake);
  try { return await fn(); } finally { restore(); }
}

const stateOf = (url: string | null) => new URL(url ?? "about:blank").searchParams.get("state")!;

/** The whole connect flow, as the Settings button and the callback drive it. */
async function connect(scope: Scope, fake: FakeAggregator, bank = "Example Bank", opts: { validUntil?: number } = {}) {
  const ctx = ctxOf(scope);
  const started = await startBankConsent(ctx, { bank: { name: bank, country: "DE" }, validUntil: opts.validUntil });
  const state = stateOf(started.url);
  const outcome = await completeBankConsent(ctx, { state, code: fake.codeFor(state), psu: PSU });
  if (outcome.job) await settle(scope, outcome.job.id);
  return { started, outcome, state };
}

async function rowFor(scope: Scope, sourceId: string): Promise<BankConnectionView> {
  const row = (await listBankConnections(ctxOf(scope), undefined)).connections.find((c) => c.sourceId === sourceId);
  assert.ok(row, `no bank connection for ${sourceId}`);
  return row;
}

async function transactionsOf(scope: Scope, sourceId: string) {
  const accounts = (await scope.store.accounts.list()).filter((a) => a.institution === sourceId);
  const rows = (await Promise.all(accounts.map((a) => scope.store.transactions.list({ accountId: a.id })))).flat();
  return { accounts, rows };
}

/* ------------------------------- connecting -------------------------------- */

test("A TRANSFER TO THE READER'S OWN ACCOUNT AT ANOTHER SOURCE IS INTERNAL, NOT SPENDING (STORY 32)", async () => {
  const scope = await user();
  const OTHER = "DE00000000000000000009";
  /* The reader's account at a Source that is not this bank, known only from what it imported. */
  await ingest(scope, "ing", {
    accounts: [{ externalId: "ing-main", iban: OTHER, name: "Main", kind: "checking", currency: "EUR", balance: 10 }],
    transactions: [], holdings: [], warnings: [],
  });
  const fake = fakeAggregator({ banks: [exampleBank({ accounts: [{
    iban: IBAN_A, name: "Current", balance: 250,
    rows: [
      { date: "2026-11-02", amount: -500, description: "To my other account", counterparty: "Me", counterpartyIban: OTHER, ref: "t1" },
      { date: "2026-11-03", amount: -12.5, description: "Coffee shop", counterparty: "Cafe", counterpartyIban: IBAN_B, ref: "t2" },
    ],
  }] })] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    const { rows } = await transactionsOf(scope, outcome.sourceId);
    assert.equal(rows.find((r) => r.description === "To my other account")?.isInternal, true, "own account at another Source is internal");
    assert.equal(rows.find((r) => r.description === "Coffee shop")?.isInternal, false, "a stranger's IBAN is not");
  });
});

test("A BANK NEVER IMPORTED BEFORE APPEARS WITH ITS ACCOUNTS AND FULL HISTORY, UNDER ITS OWN NAME", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const { started, outcome } = await connect(scope, fake);
    assert.ok(started.url?.startsWith("https://bank.fake.invalid/"), String(started.url));
    assert.ok(outcome.job, "the full-history pull started as a job");

    const row = await rowFor(scope, outcome.sourceId);
    assert.equal(row.bankName, "Example Bank", "the bank's own name, never the minted key");
    assert.equal(row.country, "DE", "the country a renewal needs, read from the minted key and never shown as one");
    assert.equal(row.state, "connected", row.stateDetail ?? "");
    assert.ok(row.lastSyncedAt);

    const { accounts, rows } = await transactionsOf(scope, outcome.sourceId);
    assert.equal(accounts.length, 1);
    assert.equal(rows.length, 2);

    /* Full history (no `since`), sent as the reader present. */
    const fetches = fake.calls.filter((c) => c.op === "fetch");
    assert.deepEqual(fetches.map((c) => c.since), [undefined]);
    assert.deepEqual(fetches[0]?.psu, PSU);
  });
});

test("THE VALIDITY DEFAULTS TO THE BANK'S MAXIMUM AND IS CLAMPED TO IT; A SHORTER ONE IS KEPT", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank({ maxConsentDays: 90 })] });
  await withFake(fake, async () => {
    const ctx = ctxOf(scope);
    const longest = nowSeconds() + 90 * DAY;
    const byDefault = await startBankConsent(ctx, { bank: { name: "Example Bank", country: "DE" } });
    assert.ok(Math.abs(byDefault.validUntil - longest) <= 2, "defaults to the maximum");
    const tooLong = await startBankConsent(ctx, { bank: { name: "Example Bank", country: "DE" }, validUntil: longest + 400 * DAY });
    assert.ok(tooLong.validUntil <= longest + 2, "clamped to the maximum");
    const shorter = nowSeconds() + 30 * DAY;
    const kept = await startBankConsent(ctx, { bank: { name: "Example Bank", country: "DE" }, validUntil: shorter });
    assert.equal(kept.validUntil, shorter);

    /* And what the bank granted is what the store holds as "renew by". */
    const state = stateOf(kept.url);
    await completeBankConsent(ctx, { state, code: fake.codeFor(state) }).then((o) => o.job && settle(scope, o.job.id));
    assert.equal((await rowFor(scope, kept.sourceId)).renewBy, shorter);
  });
});

test("WITHOUT HTTPS ON THE BASE URL, CONNECTING IS UNAVAILABLE AND SAYS SO BEFORE THE BANK IS ASKED", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    for (const base of ["http://khipu.example.invalid", "http://localhost:3000", undefined]) {
      if (base === undefined) delete process.env.APP_BASE_URL; else process.env.APP_BASE_URL = base;
      try {
        const { connect } = await listBankConnections(ctxOf(scope), undefined);
        assert.equal(connect.available, false, `${base}`);
        assert.match(connect.reason ?? "", /HTTPS|https:\/\//);
        await assert.rejects(startBankConsent(ctxOf(scope), { bank: { name: "Example Bank", country: "DE" } }), OperationRefused);
      } finally { process.env.APP_BASE_URL = BASE; }
    }
    assert.equal(fake.calls.filter((c) => c.op === "startConsent").length, 0, "the bank was never asked");
    const { connect } = await listBankConnections(ctxOf(scope), undefined);
    assert.deepEqual([connect.available, connect.url], [true, `${BASE}/banks/callback`]);
  });
});

test("A BAD, REUSED OR EXPIRED STATE IS REFUSED, AND A STATE IS ONE READER'S AND ONE BANK'S", async () => {
  const scope = await user();
  const other = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const ctx = ctxOf(scope);
    await assert.rejects(completeBankConsent(ctx, { state: "never-issued", code: "x" }), OperationRefused);
    await assert.rejects(completeBankConsent(ctx, { state: "", code: "x" }), OperationRefused);

    const { started, state } = await connect(scope, fake);
    assert.ok(started.url);
    await assert.rejects(completeBankConsent(ctx, { state, code: fake.codeFor(state) }), /already used/, "a replay is refused");

    /* Another reader's state is not this reader's. */
    const theirs = await startBankConsent(ctxOf(other), { bank: { name: "Example Bank", country: "DE" } });
    const s2 = stateOf(theirs.url);
    await assert.rejects(completeBankConsent(ctx, { state: s2, code: fake.codeFor(s2) }), OperationRefused);

    /* An expired one: issued more than thirty minutes ago. */
    const old = "an-old-state-value";
    const { createHash } = await import("node:crypto");
    await scope.store.aggregator.issueConsentState(
      createHash("sha256").update(old).digest("hex"), "enablebanking:DE:x-00000000", nowSeconds() - 31 * 60,
    );
    await assert.rejects(completeBankConsent(ctx, { state: old, code: "x" }), OperationRefused);
  });
});

test("THE CALLBACK'S RESULT IS A CODE FROM A CLOSED SET, NEVER A SENTENCE", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const ctx = ctxOf(scope);
    const reasonOf = async (p: Promise<unknown>) => {
      try { await p; } catch (e) { assert.ok(e instanceof BankConsentRefused); return e.reason; }
      assert.fail("expected a refusal");
    };
    assert.equal(await reasonOf(completeBankConsent(ctx, { state: "never-issued", code: "x" })), "state-invalid");
    const started = await startBankConsent(ctx, { bank: { name: "Example Bank", country: "DE" } });
    assert.equal(await reasonOf(completeBankConsent(ctx, { state: stateOf(started.url), error: "access_denied", errorDescription: "Cancelled" })), "consent-refused");
    const s2 = stateOf((await startBankConsent(ctx, { bank: { name: "Example Bank", country: "DE" } })).url);
    assert.equal(await reasonOf(completeBankConsent(ctx, { state: s2 })), "no-code");

    const { outcome } = await connect(scope, fake);
    assert.equal(outcome.reason, "connected");

    /* The redirect carries the code and the Source, and no sentence: arbitrary text cannot be put there by the callback. */
    const url = new URL(bankConsentReturnUrl("https://khipu.example.invalid/banks/callback", { reason: outcome.reason, sourceId: outcome.sourceId }));
    assert.deepEqual([...url.searchParams.keys()].sort(), ["bank", "reason", "source"]);
    assert.equal(url.searchParams.get("bank"), "connected");
    assert.equal(url.searchParams.get("reason"), "connected");
    const refused = new URL(bankConsentReturnUrl("https://khipu.example.invalid/banks/callback", { reason: "state-invalid" }));
    assert.equal(refused.searchParams.get("bank"), "refused");
    assert.equal(refused.searchParams.has("message"), false);
  });
});

test("DECLINING AT THE BANK IS REFUSED AND STORES NOTHING", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const started = await startBankConsent(ctxOf(scope), { bank: { name: "Example Bank", country: "DE" } });
    await assert.rejects(
      completeBankConsent(ctxOf(scope), { state: stateOf(started.url), error: "access_denied", errorDescription: "Cancelled" }),
      /did not give permission/,
    );
    assert.deepEqual((await listBankConnections(ctxOf(scope), undefined)).connections, []);
  });
});

test("A CONSENT WITH NO ACCOUNTS LEAVES THE CONNECTION CONFIGURED WITH THE CONSOLE INSTRUCTION, BOTH WAYS", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank({ accounts: [] }), { name: "Second Bank", country: "DE", accounts: [] }] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    assert.equal(outcome.job, null, "nothing to pull");
    const row = await rowFor(scope, outcome.sourceId);
    assert.equal(row.state, "configured");
    /* "YOUR BANK APPLICATION'S CONSOLE", NOT THE VENDOR'S NAME (#83 decision 1): the vendor is named on the
       setup card only, and this sentence says where that card is. */
    assert.match(row.stateDetail ?? "", /Link them in your bank application's console \(see Bank connections\)/);
    assert.doesNotMatch(row.stateDetail ?? "", /vendor|enable ?banking/i);
    assert.equal(fake.calls.filter((c) => c.op === "fetch").length, 0);

    /* The vendor refusing with `no-accounts` reads the same. */
    fake.failNext("completeConsent", "no-accounts");
    const second = await connect(scope, fake, "Second Bank");
    assert.equal(second.outcome.job, null);
    const row2 = await rowFor(scope, second.outcome.sourceId);
    assert.equal(row2.state, "configured");
    assert.match(row2.stateDetail ?? "", /your bank application's console/);
  });
});

test("A CONSENT PAST ITS DATE MOVES THE CONNECTION TO EXPIRED, NOT ERROR, AND KEEPS EVERY ROW", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    const consent = (await scope.store.aggregator.consent(outcome.sourceId))!;
    /* The reader's Consent reached its date: the store says so, as time would. */
    await scope.store.aggregator.replaceConsent(outcome.sourceId, { ...consent, validUntil: nowSeconds() - 60 });
    assert.equal((await rowFor(scope, outcome.sourceId)).state, "expired", "derived on read before any sync");

    /* A LAPSED `active` CONSENT NEVER REACHES THE VENDOR: it is refused before a job is claimed, though nothing
       has yet stored it as expired (`consentInForce`). It used to be claimed, fetched and only then found out. */
    const before = fake.calls.length;
    const jobsBefore = (await scope.store.jobs.listRecent(50)).length;
    await assert.rejects(requestSync(ctxOf(scope), { sourceId: outcome.sourceId }), /Renew it/);
    assert.equal(fake.calls.length, before, "the vendor was not called");
    assert.equal((await scope.store.jobs.listRecent(50)).length, jobsBefore, "no job was claimed");
    const row = await rowFor(scope, outcome.sourceId);
    assert.equal(row.state, "expired");
    assert.equal((await transactionsOf(scope, outcome.sourceId)).rows.length, 2, "history stays");

    /* And a sync of an ended Consent is refused before it is claimed. */
    await assert.rejects(requestSync(ctxOf(scope), { sourceId: outcome.sourceId }), /Renew it/);
  });
});

test("A CONSENT REVOKED AT THE BANK, OR CLOSED BY IT, IS EXPIRED TOO, AND THE CONSENT SAYS WHICH", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank(), { ...exampleBank(), name: "Second Bank" }] });
  await withFake(fake, async () => {
    const a = await connect(scope, fake);
    fake.revoke((await scope.store.aggregator.consent(a.outcome.sourceId))!.sessionId);
    await settle(scope, (await requestSync(ctxOf(scope), { sourceId: a.outcome.sourceId })).id);
    assert.equal((await rowFor(scope, a.outcome.sourceId)).state, "expired");
    assert.equal((await scope.store.aggregator.consent(a.outcome.sourceId))?.status, "revoked");
    assert.match((await rowFor(scope, a.outcome.sourceId)).stateDetail ?? "", /withdrawn at the bank/);

    const b = await connect(scope, fake, "Second Bank");
    fake.failNext("fetch", "consent-ended", { ended: "closed", code: "CLOSED_SESSION" });
    await settle(scope, (await requestSync(ctxOf(scope), { sourceId: b.outcome.sourceId })).id);
    assert.equal((await rowFor(scope, b.outcome.sourceId)).state, "expired");
    assert.equal((await scope.store.aggregator.consent(b.outcome.sourceId))?.status, "expired");
  });
});

test("A RATE-LIMIT REFUSAL IS REPORTED, NOT RETRIED, AND IS NOT A FAULT", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    const before = fake.calls.filter((c) => c.op === "fetch").length;
    fake.failNext("fetch", "rate-limited");
    const done = await settle(scope, (await requestSync(ctxOf(scope), { sourceId: outcome.sourceId })).id);
    assert.equal(done.status, "failed");
    assert.match(done.message ?? "", /does not retry/);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fake.calls.filter((c) => c.op === "fetch").length, before + 1, "asked once, never again on its own");
    const row = await rowFor(scope, outcome.sourceId);
    assert.equal(row.state, "connected", "the bank said not now, not broken");
    assert.match(row.stateDetail ?? "", /does not retry/);
  });
});

test("AN ACCOUNT THAT DISAPPEARS FROM THE FEED IS NAMED, AND ITS ROWS ARE KEPT", async () => {
  const scope = await user();
  const bank = exampleBank();
  bank.accounts!.push({ iban: IBAN_B, name: "Savings", balance: 1000, rows: [{ date: "2026-11-05", amount: 50, description: "Interest", ref: "s1" }] });
  const fake = fakeAggregator({ banks: [bank] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    assert.equal((await transactionsOf(scope, outcome.sourceId)).rows.length, 3);
    fake.dropAccount((await scope.store.aggregator.consent(outcome.sourceId))!.sessionId, IBAN_B);
    await settle(scope, (await requestSync(ctxOf(scope), { sourceId: outcome.sourceId })).id);

    const row = await rowFor(scope, outcome.sourceId);
    assert.equal(row.state, "connected");
    assert.match(row.stateDetail ?? "", /Not in this fetch: Savings/);
    assert.deepEqual(row.sends?.missingAccounts, ["Savings"]);
    const { accounts, rows } = await transactionsOf(scope, outcome.sourceId);
    assert.equal(accounts.length, 2);
    assert.equal(rows.length, 3, "the vanished account keeps its rows");
  });
});

test("A THIN FEED IS STATED PER BANK AS A GAP IN THE DATA", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank({ accounts: [{ ...exampleBank().accounts![0]!, thin: true }] })] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    const sends = (await rowFor(scope, outcome.sourceId)).sends;
    assert.ok(sends);
    assert.equal(sends.booked, 2);
    assert.deepEqual(sends.gaps.map((g) => [g.field, g.missing, g.of]), [
      ["description", 2, 2], ["counterpartyName", 2, 2], ["counterpartyIban", 2, 2],
    ]);
    assert.match(sends.gaps.map((g) => g.sentence).join(" "), /gap in the data/);
    assert.match(sends.gaps.find((g) => g.field === "counterpartyIban")!.sentence, /Rules/);

    /* A full feed states no gap. */
    const full = await user();
    const fake2 = fakeAggregator({ banks: [exampleBank()] });
    await withFake(fake2, async () => {
      const o = await connect(full, fake2);
      assert.deepEqual((await rowFor(full, o.outcome.sourceId)).sends?.gaps, []);
    });
  });
});

test("ROWS WITHOUT AN ENTRY REFERENCE KEEP TWO IDENTICAL SAME-DAY PAYMENTS AS TWO, AND A RE-SYNC ADDS NOTHING", async () => {
  const scope = await user();
  const coffee = { date: "2026-11-10", amount: -3.2, description: "Coffee" };
  const fake = fakeAggregator({ banks: [exampleBank({ accounts: [{ iban: IBAN_A, balance: 5, rows: [coffee, { ...coffee }, { date: "2026-11-11", amount: -9, description: "Lunch" }] }] })] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    assert.equal((await transactionsOf(scope, outcome.sourceId)).rows.length, 3, "two coffees are two");

    for (const range of ["all", "recent"] as const) {
      await settle(scope, (await requestSync(ctxOf(scope), { sourceId: outcome.sourceId, range })).id);
    }
    assert.equal((await transactionsOf(scope, outcome.sourceId)).rows.length, 3, "an overlapping window adds no rows");
  });
});

test("RENEWING REATTACHES THE EXISTING ACCOUNTS: A NEW CONSENT, NO NEW ACCOUNT", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const first = await connect(scope, fake);
    const before = await scope.store.aggregator.consent(first.outcome.sourceId);
    fake.expire(before!.sessionId);
    await settle(scope, (await requestSync(ctxOf(scope), { sourceId: first.outcome.sourceId })).id);
    assert.equal((await rowFor(scope, first.outcome.sourceId)).state, "expired");

    fake.bank("Example Bank").accounts![0]!.rows!.push({ date: "2026-11-20", amount: -40, description: "Groceries", ref: "r3" });
    const renewed = await connect(scope, fake);
    assert.equal(renewed.outcome.sourceId, first.outcome.sourceId);
    const after = await scope.store.aggregator.consent(first.outcome.sourceId);
    assert.notEqual(after?.sessionId, before?.sessionId, "a new session replaced the old one");
    assert.equal(after?.status, "active");

    const row = await rowFor(scope, first.outcome.sourceId);
    assert.equal(row.state, "connected");
    const { accounts, rows } = await transactionsOf(scope, first.outcome.sourceId);
    assert.equal(accounts.length, 1, "no duplicate account");
    assert.equal(rows.length, 3);
  });
});

test("A NOTICE APPEARS FOURTEEN DAYS BEFORE A CONSENT ENDS, AND NOT BEFORE", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake, "Example Bank", { validUntil: nowSeconds() + (RENEWAL_NOTICE_DAYS + 2) * DAY - 60 });
    const far = await rowFor(scope, outcome.sourceId);
    assert.equal(far.renewalNotice, null);
    assert.equal(far.daysLeft, RENEWAL_NOTICE_DAYS + 1);

    const consent = (await scope.store.aggregator.consent(outcome.sourceId))!;
    await scope.store.aggregator.replaceConsent(outcome.sourceId, { ...consent, validUntil: nowSeconds() + 10 * DAY + 60 });
    const near = await rowFor(scope, outcome.sourceId);
    assert.equal(near.daysLeft, 10);
    assert.match(near.renewalNotice ?? "", /Example Bank ends on \d{4}-\d{2}-\d{2}, in 10 days/);
  });
});

test("DISCONNECTING ENDS THE SESSION AT THE VENDOR AND KEEPS EVERY ROW", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    const sessionId = (await scope.store.aggregator.consent(outcome.sourceId))!.sessionId;

    fake.failNext("endConsent", "bank");
    await assert.rejects(disconnectBank(ctxOf(scope), { sourceId: outcome.sourceId }), /could not be ended/);
    assert.ok(await scope.store.connections.find(outcome.sourceId, "aggregator"), "a refusal leaves it connected");

    const out = await disconnectBank(ctxOf(scope), { sourceId: outcome.sourceId });
    assert.equal(out.sessionEnded, true);
    assert.deepEqual(fake.calls.filter((c) => c.op === "endConsent").map((c) => c.sessionId), [sessionId, sessionId]);
    assert.equal(await scope.store.connections.find(outcome.sourceId, "aggregator"), undefined);
    assert.equal(await scope.store.aggregator.consent(outcome.sourceId), undefined);
    assert.equal((await transactionsOf(scope, outcome.sourceId)).rows.length, 2);
  });
});

test("A SYNC FROM A PERSON FORWARDS THE PSU HEADERS; ONE FROM A TOKEN SENDS NONE", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    await settle(scope, (await requestSync(ctxOf(scope), { sourceId: outcome.sourceId, psu: PSU })).id);
    await settle(scope, (await requestSync(pat(scope, ["khipu.sources.write"]), { sourceId: outcome.sourceId })).id);
    const psus = fake.calls.filter((c) => c.op === "fetch").map((c) => c.psu);
    assert.deepEqual(psus, [PSU, PSU, undefined]);
  });
});

test("SYNC ALL PULLS A CONNECTED BANK ON THE AGGREGATOR ROUTE TOO", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    const out = await requestSyncAll(ctxOf(scope), { psu: PSU });
    assert.deepEqual(out.jobs.map((j) => j.target), [outcome.sourceId]);
    await settle(scope, out.jobs[0]!.id);
    assert.deepEqual(fake.calls.filter((c) => c.op === "fetch").at(-1)?.psu, PSU);
  });
});

test("THE BANK LIST DEFAULTS TO THE READER'S RESIDENCE; WITH NONE, A COUNTRY MUST BE CHOSEN", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank(), { name: "Banque Exemple", country: "FR" }, { name: "Trade Republic", country: "DE" }] });
  await withFake(fake, async () => {
    await assert.rejects(listBanks(ctxOf(scope)), /Choose a country/);
    const { saveProfile } = await import("@/lib/profile");
    await saveProfile(scope, { residence: "DE" });
    const de = await listBanks(ctxOf(scope));
    assert.equal(de.country, "DE");
    assert.deepEqual(de.banks.map((b) => b.name), ["Example Bank"], "Trade Republic is never offered");
    assert.deepEqual((await listBanks(ctxOf(scope), { country: "fr" })).banks.map((b) => b.name), ["Banque Exemple"]);
    await assert.rejects(startBankConsent(ctxOf(scope), { bank: { name: "Trade Republic", country: "DE" } }), /statement/);
  });
});

test("A TOKEN THAT MAY ONLY READ CANNOT START, COMPLETE OR DISCONNECT", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank()] });
  await withFake(fake, async () => {
    const reader = pat(scope, ["khipu.sources.read"]);
    await assert.rejects(startBankConsent(reader, { bank: { name: "Example Bank", country: "DE" } }), PermissionDenied);
    await assert.rejects(completeBankConsent(reader, { state: "x", code: "y" }), PermissionDenied);
    await assert.rejects(disconnectBank(reader, { sourceId: "x" }), PermissionDenied);
    await listBankConnections(reader, undefined);
  });
});

test("A WITHHELD BALANCE STAYS ABSENT, NEVER ZERO, AND THE ACCOUNTS READ SAYS WHAT THE BANK SENT", async () => {
  const scope = await user();
  const fake = fakeAggregator({ banks: [exampleBank({ accounts: [{ iban: IBAN_A, name: "Current", balance: null, rows: [{ date: "2026-11-02", amount: -5, description: "x", ref: "w1" }] }] })] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    const { getAccountsOverview } = await import("@/services/accounts");
    const account = (await getAccountsOverview(ctxOf(scope), undefined)).accounts.find((a) => a.institution === outcome.sourceId);
    assert.ok(account);
    assert.equal(account.balance, null);
    assert.equal(account.origin, "api", "a bank that syncs, not an account added by hand");
    assert.equal(account.institutionLabel, "Example Bank");
    assert.match(account.balanceWithheld ?? "", /ITAV/);
    assert.deepEqual((await rowFor(scope, outcome.sourceId)).sends?.withheld.map((w) => w.account), ["Current"]);
  });
});

test("NET WORTH NAMES A BANK ACCOUNT WHOSE BALANCE THE BANK WITHHELD, AND DOES NOT COUNT IT AS A ZERO", async () => {
  /* The read model carried `balance: 0` for it, and net worth summed that as
     an empty account. The account now says why it has no figure, from the feed
     the Connection stored, and the total names it beside itself. The other
     account of the same bank reports a balance and must be untouched. */
  const scope = await user();
  const rows = [{ date: "2026-11-02", amount: -5, description: "x", ref: "w1" }];
  const fake = fakeAggregator({ banks: [exampleBank({ accounts: [
    { iban: IBAN_A, name: "Current", balance: null, rows },
    { iban: IBAN_B, name: "Reported", balance: 400, rows: [{ ...rows[0], ref: "w2" }] },
  ] })] });
  await withFake(fake, async () => {
    const { outcome } = await connect(scope, fake);
    const { getFinanceData } = await import("@/db/queries");
    const { netWorth } = await import("@/lib/selectors");
    const data = await getFinanceData(scope);
    const mine = data.accounts.filter((a) => a.institution === outcome.sourceId);
    const withheld = mine.filter((a) => a.balanceWithheld !== undefined);
    const reported = mine.filter((a) => a.balanceWithheld === undefined);

    assert.equal(withheld.length, 1);
    assert.match(withheld[0].balanceWithheld ?? "", /ITAV/, "the reason is the one the feed recorded");
    assert.deepEqual(reported.map((a) => a.balance), [400]);

    const nw = netWorth(data);
    assert.deepEqual(nw.unvalued.map((u) => u.name), [withheld[0].name]);
    assert.match(nw.unvalued[0].reason, /ITAV/);
    assert.equal(nw.liquid, 400, "only the account with a known balance is in the total");
  });
});

test("AN ACCOUNT TYPED IN WITH NO BALANCE IS A GAP TOO, WITH A REASON THAT NEEDS NO BANK", async () => {
  const scope = await user();
  await scope.store.accounts.create({
    sourceKey: `manual-${scope.userId}`, name: "Jar", institution: null, kind: "cash", currency: "EUR",
  });
  const { getFinanceData } = await import("@/db/queries");
  const [jar] = (await getFinanceData(scope)).accounts;

  assert.ok(jar.balanceWithheld && jar.balanceWithheld.length > 0);
});
