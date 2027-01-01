import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { useAggregator as installAggregator } from "@/lib/aggregators/registry";
import { fakeAggregator, type FakeAggregator, type FakeRow } from "@/lib/aggregators/__tests__/fake-aggregator";
import { bunqAdapter } from "@/lib/sources/adapters/bunq";
import { getCredentials, saveCredentials, setStatus } from "@/lib/sources/credentials";
import { readerOwnIbans } from "@/lib/sources/own-ibans";
import { ownerOf, routeSpans } from "@/lib/sources/spans";
import { OperationRefused, sessionContext } from "@/services/operation";
import { completeBankConsent, listBankConnections, startBankConsent } from "@/services/bank-connections";
import {
  confirmBankKeyRevoked, switchBankToConnection,
} from "@/services/bank-switch";
import { disconnectSource, listConnections, requestSync, requestSyncAll } from "@/services/sources";
import type { FetchResult } from "@/lib/sources/types";

/* ---------------------------------------------------------------------------
   THE bunq SWITCH, DRIVEN AT SEAM 1 (spec #73 § Testing Decisions, #86): the
   Operations with the in-process fake Aggregator, and the stored API-Route history
   the comparison tests use. Asserted: that the switch is REFUSED NAMING EACH
   FAILING CONDITION and changes nothing when it is, that once it runs EACH DAY IS
   OWNED BY EXACTLY ONE ROUTE, that the API Route is retired with its rows and its
   Connection kept, that comparing stops, that a sync then imports through the bank
   connection, and that the reminder to revoke the key stays until it is marked.

   The clock is not injectable, so the fixtures are dated relative to today and the
   passing trial is seeded as the comparison lines a month of syncs would have stored
   (the comparison tests drive real syncs). The `day` input of the switch exists for
   the same reason: it is the switch day, never later than today.
--------------------------------------------------------------------------- */

process.env.APP_BASE_URL = "https://khipu.example.invalid";

const SOURCE = "bunq";
const IBAN_A = "DE00000000000000000001";
const IBAN_B = "DE00000000000000000002";
const DAY = 86_400_000;
const day = (back: number) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10);
const today = day(0);

type Row = { date: string; amount: number; id: string; cpIban?: string };
let apiFeed: Array<{ iban: string; name: string; balance: number; rows: Row[] }> = [];
const realFetch = bunqAdapter.fetch;
bunqAdapter.fetch = async (): Promise<FetchResult> => ({
  accounts: apiFeed.map((a, i) => ({
    externalId: `acc-${i}`, name: a.name, kind: "checking", currency: "EUR", balance: a.balance, iban: a.iban,
  })),
  transactions: apiFeed.flatMap((a, i) => a.rows.map((r) => ({
    externalId: r.id, accountExternalId: `acc-${i}`, date: r.date, amount: r.amount, currency: "EUR",
    description: "Payment", counterparty: "Shop", counterpartyIban: r.cpIban,
  }))),
  holdings: [], warnings: [],
});
after(() => { bunqAdapter.fetch = realFetch; });

const rowsOf = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({
  date: day(i + 1), amount: -(10 + i), id: `api-${i}`,
}));
const fakeRows = (rows: Row[]): FakeRow[] =>
  rows.map((r) => ({
    date: r.date, amount: r.amount, description: "Payment", counterparty: "Shop", counterpartyIban: r.cpIban, ref: r.id,
  }));

const ctxOf = (scope: Scope) => sessionContext(scope);

async function user(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `sw-${scope.userId}@example.invalid` });
  await scope.store.aggregator.saveApplication({ secret: "sealed", appId: "app-1", keyAlgorithm: "RS256", status: "connected" });
  await saveCredentials(scope, SOURCE, { apiKey: "secret-key-1234" });
  await setStatus(scope, SOURCE, "connected", "ok", true);
  return scope;
}

async function settle(scope: Scope, id: string) {
  for (let i = 0; i < 400; i++) {
    const j = await scope.store.jobs.find(Number(id));
    if (j && j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the job never finished");
}

const sync = async (scope: Scope, route?: "api" | "aggregator") => {
  const job = await requestSync(ctxOf(scope), { sourceId: SOURCE, range: "recent", route });
  return settle(scope, job.id);
};

type FeedAccount = { iban: string; name?: string; balance: number | null; rows: Row[]; thin?: boolean };
const bunqFake = (accounts: FeedAccount[]): FakeAggregator => fakeAggregator({
  banks: [{
    name: "bunq", country: "NL",
    accounts: accounts.map((a) => ({
      iban: a.iban, name: a.name ?? "Current", balance: a.balance, rows: fakeRows(a.rows), thin: a.thin,
    })),
  }],
});

async function withFake<T>(fake: FakeAggregator, fn: () => Promise<T>): Promise<T> {
  const restore = installAggregator(() => fake);
  try { return await fn(); } finally { restore(); }
}

async function connectBunq(scope: Scope, fake: FakeAggregator) {
  const ctx = ctxOf(scope);
  const started = await startBankConsent(ctx, { bank: { name: "bunq", country: "NL" } });
  const state = new URL(started.url ?? "about:blank").searchParams.get("state")!;
  const out = await completeBankConsent(ctx, { state, code: fake.codeFor(state) });
  if (out.job) await settle(scope, out.job.id);
}

async function bunqRow(scope: Scope) {
  const r = (await listBankConnections(ctxOf(scope), undefined)).connections.find((c) => c.sourceId === SOURCE);
  assert.ok(r, "bunq has a bank connection row");
  return r;
}

const accountsOf = async (scope: Scope) => (await scope.store.accounts.list()).filter((a) => a.institution === SOURCE);
async function rowsOf_(scope: Scope) {
  const accounts = await accountsOf(scope);
  return (await Promise.all(accounts.map((a) => scope.store.transactions.list({ accountId: a.id })))).flat();
}

/** What a month of matching syncs would have stored: ten comparison days around a month-end, internal figures included. */
async function seedPassingTrial(scope: Scope, internal: { api: number; aggregator: number } = { api: 1, aggregator: 1 }) {
  const account = (await accountsOf(scope))[0]!;
  /* The last month-end at least nine days back. The trial's own sync compares the last four days (`rowsOf(4)`), and its
     newer reading supersedes a seeded one of the same day, so a nearer month-end loses lines from the 1st to the 8th. */
  const anchor = new Date(Date.now() - 8 * DAY);
  const monthEnd = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 0);
  const days = [-9, -7, -5, -3, -1, 0, 1, 2, 3, 4].map((k) => new Date(monthEnd + k * DAY).toISOString().slice(0, 10));
  await scope.store.aggregator.recordComparisons(SOURCE, days.map((d) => ({
    accountId: account.id, day: d, comparedOn: d, apiRows: 1, apiSum: -5, aggregatorRows: 1, aggregatorSum: -5,
    apiBalance: null, aggregatorBalance: null, apiInternal: internal.api, aggregatorInternal: internal.aggregator,
  })), 1);
}

/** bunq as a reader has it mid-trial: its API history stored, the bank connected, one matching comparison made. */
async function inTrial(opts: { extraBank?: Row[]; transfer?: boolean; thin?: boolean } = {}) {
  const scope = await user();
  const rows = rowsOf(4);
  const transfer: Row[] = opts.transfer ? [{ date: day(2), amount: -20, id: "api-transfer", cpIban: IBAN_B }] : [];
  apiFeed = [
    { iban: IBAN_A, name: "Current", balance: 250, rows: [...rows, ...transfer] },
    { iban: IBAN_B, name: "Savings", balance: 900, rows: [] },
  ];
  await sync(scope); // the API Route alone: the history that exists before the trial
  const fake = bunqFake([
    { iban: IBAN_A, balance: 250, rows: [...rows, ...transfer, ...(opts.extraBank ?? [])], thin: opts.thin },
    { iban: IBAN_B, name: "Savings", balance: 900, rows: [] },
  ]);
  return { scope, fake, rows };
}

const conditionOf = (v: Awaited<ReturnType<typeof bunqRow>>, key: string) => v.switch!.conditions.find((c) => c.key === key)!;

test("THE SWITCH IS REFUSED NAMING EACH FAILING CONDITION, AND NOTHING CHANGES", async () => {
  const { scope, fake } = await inTrial();
  await withFake(fake, async () => {
    await connectBunq(scope, fake); // connected, and one matching comparison
    const before = await rowsOf_(scope);

    await assert.rejects(
      () => switchBankToConnection(ctxOf(scope), { sourceId: SOURCE }),
      (e: unknown) => {
        assert.ok(e instanceof OperationRefused);
        assert.match(e.message, /reproduces the API's rows/, "condition 2 is named");
        assert.doesNotMatch(e.message, /Transfers between your own accounts/, "condition 3 has nothing to check, so it holds");
        assert.doesNotMatch(e.message, /running cost/, "condition 5 holds and is not named");
        assert.doesNotMatch(e.message, /Connecting works end to end/, "a condition that holds is not named");
        assert.doesNotMatch(e.message, /refused a fetch/, "nor is one that holds");
        return true;
      },
    );

    const api = await scope.store.connections.find(SOURCE, "api");
    assert.equal(api?.lastDay, null, "the API Route is not retired");
    assert.deepEqual(await rowsOf_(scope), before);
    const row = await bunqRow(scope);
    assert.equal(row.switch?.phase, "trial");
    assert.equal(row.switch?.canSwitch, false);
    assert.equal(row.switch?.conditions.length, 5);
    assert.equal(conditionOf(row, "connect").met, true, "connecting works end to end");
    assert.ok(row.comparison, "it is still comparing");
  });
});

test("THE OPERATION READS THE STORES, NOT THE SCREEN: A SWITCH WITH ONE CONDITION FAILING IS REFUSED, AND NOTHING IS ASKED OF THE READER FOR THE COST", async () => {
  /* There is no input to say "all hold": the Operation reads the stores. Everything but a rate-limit refusal passes. */
  const { scope, fake } = await inTrial({ transfer: true });
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    await seedPassingTrial(scope);
    const row = await bunqRow(scope);
    assert.equal(conditionOf(row, "comparison").met, true);
    assert.equal(conditionOf(row, "cost").met, true, "free tier: nothing to accept");
    assert.match(conditionOf(row, "cost").detail, /Free \(restricted\) tier: no running cost/);
    assert.equal(row.switch?.canSwitch, true);
    await scope.store.connections.patch(SOURCE, { rateLimitedAt: Math.floor(Date.now() / 1000) }, "aggregator");
    assert.equal((await bunqRow(scope)).switch?.canSwitch, false);
    await assert.rejects(() => switchBankToConnection(ctxOf(scope), { sourceId: SOURCE }), /refused a fetch for its rate limit/);
  });
});

test("CONDITION 3: A TRANSFER THE API FLAGS INTERNAL AND THE BANK CONNECTION WOULD NOT IS NAMED", async () => {
  /* The bank connection's rows are never filed, so the flag is measured with the importer's own rule. A thin
     feed carries no counterparty IBAN, so the transfer to the reader's own savings would count as spending. */
  const { scope, fake } = await inTrial({ transfer: true, thin: true });
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    const lines = await scope.store.aggregator.comparisons(SOURCE);
    const flagged = lines.filter((l) => (l.apiInternal ?? 0) > 0);
    assert.equal(flagged.length, 1);
    assert.equal(flagged[0]?.day, day(2));
    assert.equal(flagged[0]?.aggregatorInternal, 0);
    const c = conditionOf(await bunqRow(scope), "internal");
    assert.equal(c.met, false);
    assert.match(c.detail, /1 of 1 transfer the API flags as internal would not be flagged/);
  });
});

test("CONDITION 3 HOLDS WHEN THE BANK CONNECTION FLAGS THE SAME TRANSFER FROM ITS COUNTERPARTY IBAN", async () => {
  const { scope, fake } = await inTrial({ transfer: true });
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    const c = conditionOf(await bunqRow(scope), "internal");
    assert.equal(c.met, true, c.detail);
    assert.match(c.detail, /All 1 transfer the API flags as internal are flagged through the bank connection too\./);
  });
});

test("CONDITION 3 READS NOTHING TO CHECK, AND PASSES, WHEN NEITHER ROUTE FLAGGED A TRANSFER IN THE DAYS COMPARED", async () => {
  const { scope, fake } = await inTrial();
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    const c = conditionOf(await bunqRow(scope), "internal");
    assert.equal(c.met, true, c.detail);
    assert.match(c.detail, /^Nothing to check: no transfer between your own accounts/);
  });
});

test("CONDITION 3 STILL FAILS WHEN THE BANK CONNECTION FLAGS A TRANSFER THE API DID NOT", async () => {
  const { scope, fake } = await inTrial();
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    await seedPassingTrial(scope, { api: 0, aggregator: 1 });
    const c = conditionOf(await bunqRow(scope), "internal");
    assert.equal(c.met, false);
    assert.match(c.detail, /flags 10 transfers as internal that the API does not/);
  });
});

test("CONDITION 4: A RATE-LIMIT REFUSAL DURING THE TRIAL IS RECORDED AND STAYS", async () => {
  const { scope, fake } = await inTrial();
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    assert.equal(conditionOf(await bunqRow(scope), "rateLimit").met, true);

    fake.failNext("fetch", "rate-limited");
    await sync(scope);
    /* The next sync overwrites the Connection's detail, which is why the refusal is a column of its own. */
    await sync(scope);
    const c = conditionOf(await bunqRow(scope), "rateLimit");
    assert.equal(c.met, false);
    assert.match(c.detail, new RegExp(`refused a fetch on ${today}`));
    await assert.rejects(() => switchBankToConnection(ctxOf(scope), { sourceId: SOURCE }), /refused a fetch for its rate limit/);
  });
});

test("CONDITION 5 HOLDS ON THE FREE TIER WITH NOTHING FOR THE READER TO ACCEPT", async () => {
  const { scope, fake } = await inTrial();
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    const c = conditionOf(await bunqRow(scope), "cost");
    assert.equal(c.met, true);
    assert.equal(c.detail, "Free (restricted) tier: no running cost.");
  });
});

/** Everything holding, then the switch on the last day the API delivered. */
async function switched() {
  const { scope, fake, rows } = await inTrial({ transfer: true });
  await withFake(fake, () => connectBunq(scope, fake));
  await seedPassingTrial(scope);
  const before = await rowsOf_(scope);
  const out = await switchBankToConnection(ctxOf(scope), { sourceId: SOURCE, day: day(1) });
  return { scope, fake, rows, before, out };
}

test("ALL FIVE HOLDING, THE SWITCH RETIRES THE API ROUTE AND KEEPS ITS ROWS AND ITS CONNECTION", async () => {
  const { scope, fake, before, out } = await switched();
  await withFake(fake, async () => {
    assert.equal(out.lastDay, day(1));
    const api = await scope.store.connections.find(SOURCE, "api");
    assert.ok(api, "the Connection is kept");
    assert.equal(api.lastDay, day(1));
    assert.equal(api.status, "connected", "retired is a state of the Route's span, not a fifth Connection state");
    assert.deepEqual(await rowsOf_(scope), before, "every row it delivered is still there");

    const row = await bunqRow(scope);
    assert.equal(row.switch?.phase, "retired");
    assert.equal(row.switch?.lastDay, day(1));
    assert.equal(row.switch?.canSwitch, false);
    assert.equal(row.comparison, null, "it stopped comparing");
    assert.equal((await listConnections(ctxOf(scope), undefined)).some((c) => c.sourceId === SOURCE), false,
      "a retired Route is not offered as a connection that fetches");

    await assert.rejects(() => switchBankToConnection(ctxOf(scope), { sourceId: SOURCE }), /already retired/);
  });
});

test("AFTER THE SWITCH EACH DAY IS OWNED BY EXACTLY ONE ROUTE, AND A SYNC IMPORTS THROUGH THE BANK CONNECTION", async () => {
  /* The bank connection's feed repeats the API's four days and, after the switch, adds today's two rows (the day
     after the switch day) and one older than the API's history. The API keeps through the switch day; the bank connection owns what
     follows and fills what the API never had. */
  const newToday: Row[] = [
    { date: today, amount: -4, id: "agg-today-1" }, { date: today, amount: -6, id: "agg-today-2" },
  ];
  const older: Row = { date: day(12), amount: -40, id: "agg-older" };
  const { scope, fake, before } = await switched();
  /* The trial matched, so the feed matched. Only now does the bank book what the API will never see. */
  fake.bank("bunq", "NL").accounts![0]!.rows!.push(...fakeRows([...newToday, older]));
  await withFake(fake, async () => {
    const lines = (await scope.store.aggregator.comparisons(SOURCE)).length;
    const job = await sync(scope);
    assert.equal(job.status, "done", String(job.message));
    assert.doesNotMatch(String(job.message), /Compared with the bank connection/, "it does not compare any more");
    assert.equal((await scope.store.aggregator.comparisons(SOURCE)).length, lines, "and stores no line");

    const after = await rowsOf_(scope);
    assert.equal(after.length, before.length + 3, "today's two rows and the older one; nothing on the API's days");
    const byDay = new Map<string, Set<string | null>>();
    for (const t of after) byDay.set(t.date, (byDay.get(t.date) ?? new Set()).add(t.route));
    for (const [d, routes] of byDay) assert.equal(routes.size, 1, `${d} was delivered by ${[...routes].join(" and ")}`);
    assert.deepEqual([...(byDay.get(today) ?? [])], ["aggregator"]);
    assert.deepEqual([...(byDay.get(day(12)) ?? [])], ["aggregator"]);
    assert.deepEqual([...(byDay.get(day(1)) ?? [])], ["api"], "the switch day is the API's, whole");

    /* Ownership, as the importer reads it: the API's span closed at the switch day, the other begins after. */
    const account = (await accountsOf(scope)).find((a) => a.name === "Current")!;
    const spans = (await routeSpans(scope, [account.id])).get(account.id)!;
    assert.equal(spans.find((s) => s.route === "api")?.to, day(1));
    assert.equal(ownerOf(spans, day(14)), undefined, "a day before either Route delivered anything has no owner, not two");
    for (let back = 12; back >= 0; back--) {
      const owner = ownerOf(spans, day(back));
      assert.ok(owner, `${day(back)} has an owner`);
      assert.equal(owner.route, back >= 1 && back <= 4 ? "api" : "aggregator", day(back));
    }

    /* A second sync adds nothing, and the default route is the bank connection. */
    const again = await sync(scope);
    assert.equal(again.status, "done");
    assert.equal((await rowsOf_(scope)).length, after.length);
  });
});

test("A RETIRED API ROUTE CANNOT BE SYNCED BY NAME, TESTED OR DISCONNECTED; THE BATCH PULLS THE BANK ONCE", async () => {
  const { scope, fake } = await switched();
  await withFake(fake, async () => {
    await assert.rejects(() => sync(scope, "api"), /API route is retired/);
    await assert.rejects(() => disconnectSource(ctxOf(scope), { sourceId: SOURCE }), /API route is retired/);
    assert.ok(await scope.store.connections.find(SOURCE, "api"), "so the row, and with it the reminder, stays");

    const all = await requestSyncAll(ctxOf(scope), {});
    assert.equal(all.jobs.length, 1, "one pull for the bank, through the bank connection");
    for (const j of all.jobs) await settle(scope, j.id);
  });
});

test("THE REMINDER TO REVOKE THE KEY STAYS UNTIL THE READER MARKS IT DONE", async () => {
  const { scope, fake } = await switched();
  await withFake(fake, async () => {
    assert.equal((await bunqRow(scope)).switch?.keyRevoked, false);
    await sync(scope);
    await sync(scope);
    assert.equal((await bunqRow(scope)).switch?.keyRevoked, false, "syncing, or anything else, does not dismiss it");
    assert.equal((await bunqRow(scope)).switch?.phase, "retired");

    assert.ok((await scope.store.connections.find(SOURCE, "api"))?.secret, "until then the sealed key is still stored");
    await confirmBankKeyRevoked(ctxOf(scope), { sourceId: SOURCE });
    assert.equal((await bunqRow(scope)).switch?.keyRevoked, true);
    assert.equal((await scope.store.connections.find(SOURCE, "api"))?.secret, null, "the revoked key is wiped from the row");
    await confirmBankKeyRevoked(ctxOf(scope), { sourceId: SOURCE });
    assert.equal((await bunqRow(scope)).switch?.keyRevoked, true, "marking it again changes nothing");
  });
});

test("THE KEY CANNOT BE MARKED REVOKED BEFORE THERE IS A RETIRED ROUTE TO REVOKE IT FOR", async () => {
  const { scope, fake } = await inTrial();
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    await assert.rejects(() => confirmBankKeyRevoked(ctxOf(scope), { sourceId: SOURCE }), /no retired API route/);
  });
});

test("THE SWITCH DAY IS NEVER BEFORE THE API'S LAST ROW AND NEVER IN THE FUTURE", async () => {
  const { scope, fake } = await inTrial({ transfer: true });
  await withFake(fake, async () => {
    await connectBunq(scope, fake);
    await seedPassingTrial(scope);
    /* The API delivered rows on day(1): a switch day before it would leave rows on a day the bank connection may fill. */
    await assert.rejects(() => switchBankToConnection(ctxOf(scope), { sourceId: SOURCE, day: day(3) }), /cannot be earlier/);
    await assert.rejects(() => switchBankToConnection(ctxOf(scope), { sourceId: SOURCE, day: day(-2) }), /future/);
    await assert.rejects(() => switchBankToConnection(ctxOf(scope), { sourceId: SOURCE, day: "yesterday" }), /YYYY-MM-DD/);
    assert.equal((await scope.store.connections.find(SOURCE, "api"))?.lastDay, null, "nothing was retired");
    const ok = await switchBankToConnection(ctxOf(scope), { sourceId: SOURCE });
    assert.equal(ok.lastDay, today, "by default the switch day is today");
  });
});

test("REVOKING THE KEY WIPES IT BUT KEEPS THE READER'S OWN-IBANS SETTING, WHICH THE BANK CONNECTION STILL USES", async () => {
  const { scope, fake } = await inTrial({ transfer: true });
  await saveCredentials(scope, SOURCE, {
    apiKey: "secret-key-1234", ownIbans: "DE00 0000 0000 0000 0000 77", _session: '{"sessionToken":"live-session-token"}',
  });
  await withFake(fake, () => connectBunq(scope, fake));
  await seedPassingTrial(scope);
  await switchBankToConnection(ctxOf(scope), { sourceId: SOURCE, day: day(1) });
  await confirmBankKeyRevoked(ctxOf(scope), { sourceId: SOURCE });
  const creds = await getCredentials(scope, SOURCE);
  assert.equal(creds?.apiKey, undefined, "the key is gone");
  assert.equal(creds?._session, undefined, "and so is the bunq session it opened: it is as good as the key until bunq expires it");
  assert.deepEqual([...await readerOwnIbans(scope, SOURCE)].filter((i) => i.endsWith("77")), ["DE00000000000000000077"]);
  assert.doesNotMatch((await scope.store.connections.find(SOURCE, "api"))?.secret ?? "", /secret-key/);
});
