import assert from "node:assert/strict";
import { test } from "node:test";
import { AggregatorError } from "@/lib/aggregators/types";
import { fakeAggregator, type FakeBank } from "./fake-aggregator";

/* ---------------------------------------------------------------------------
   THE FAKE SCRIPTS EVERY SEAM 1 CASE (spec #73 § Testing Decisions), and each is
   observed here only through the port, as a Service test will observe it.
--------------------------------------------------------------------------- */

const NOW = Date.UTC(2026, 11, 9, 12);
const DAY = 86_400;
const now = () => NOW;
const t = NOW / 1000;

const bank = (over: Partial<FakeBank> = {}): FakeBank => ({
  name: "Example Bank",
  country: "DE",
  accounts: [{
    iban: "DE00000000000000000001",
    balance: 100,
    rows: [{ date: "2026-12-01", amount: -10, description: "Invented shop", ref: "r1" }],
  }],
  ...over,
});

/** Start and complete a Consent the way the callback will. */
async function connect(fake: ReturnType<typeof fakeAggregator>, name = "Example Bank", validUntil = t + 90 * DAY) {
  await fake.startConsent({ bank: { name, country: "DE" }, validUntil, redirectUrl: "https://x.invalid/cb", state: `s-${name}` });
  return fake.completeConsent(fake.codeFor(`s-${name}`));
}

const kind = (k: string, ended?: string) => (e: unknown) => {
  assert.ok(e instanceof AggregatorError);
  assert.equal(e.kind, k);
  if (ended) assert.equal(e.ended, ended);
  return true;
};

test("THE HAPPY PATH: LIST, CONSENT, FETCH IN THE IMPORTER'S SHAPES, END", async () => {
  const fake = fakeAggregator({ now, banks: [bank(), bank({ name: "bunq" }), bank({ name: "Trade Republic" })] });
  const banks = await fake.banks("DE");
  assert.deepEqual(banks.map((b) => b.sourceId).slice(1), ["bunq"]);
  assert.ok(!banks.some((b) => b.sourceId === "traderepublic"));

  const consent = await connect(fake);
  assert.equal(consent.sourceId, banks[0].sourceId);
  assert.deepEqual(consent.accounts, ["DE00000000000000000001"]);

  const got = await fake.fetch(consent);
  assert.deepEqual(got.accounts.map((a) => [a.externalId, a.balance]), [["DE00000000000000000001", 100]]);
  assert.deepEqual(got.transactions.map((x) => [x.externalId, x.amount]), [["ref:r1", -10]]);

  await fake.endConsent(consent.sessionId);
  await assert.rejects(fake.fetch(consent), kind("consent-ended", "closed"));
  await fake.endConsent(consent.sessionId); // already ended: silent
});

test("A CODE IS GOOD ONCE, AND ONLY FOR A STARTED CONSENT", async () => {
  const fake = fakeAggregator({ now, banks: [bank()] });
  await connect(fake);
  await assert.rejects(fake.completeConsent(fake.codeFor("s-Example Bank")), kind("authorization-code"));
  assert.throws(() => fake.codeFor("never-started"));
});

test("CASE: A CONSENT PAST ITS DATE", async () => {
  const fake = fakeAggregator({ now, banks: [bank()] });
  const lapsed = await connect(fake, "Example Bank", t + DAY);
  await assert.rejects(fake.fetch({ ...lapsed, validUntil: t - 1 }), kind("consent-ended", "expired"));

  const c = await connect(fake);
  fake.expire(c.sessionId); // the vendor says so, whatever the stored date
  await assert.rejects(fake.fetch(c), kind("consent-ended", "expired"));
});

test("CASE: A CONSENT REVOKED AT THE BANK", async () => {
  const fake = fakeAggregator({ now, banks: [bank()] });
  const c = await connect(fake);
  fake.revoke(c.sessionId);
  await assert.rejects(fake.fetch(c), kind("consent-ended", "revoked"));
});

test("CASE: A CONSENT RETURNING NO ACCOUNTS, AS AN OUTCOME OR AS THE VENDOR'S REFUSAL", async () => {
  const fake = fakeAggregator({ now, banks: [bank({ accounts: [] })] });
  const c = await connect(fake);
  assert.deepEqual(c.accounts, []);
  assert.deepEqual((await fake.fetch(c)).accounts, []);

  fake.failNext("completeConsent", "no-accounts");
  await fake.startConsent({ bank: { name: "Example Bank", country: "DE" }, validUntil: t + DAY, redirectUrl: "https://x.invalid/cb", state: "again" });
  await assert.rejects(fake.completeConsent(fake.codeFor("again")), kind("no-accounts"));
});

test("CASE: AN ACCOUNT VANISHING BETWEEN FETCHES IS NAMED, AND THE REST STILL ARRIVES", async () => {
  const two = bank();
  two.accounts!.push({ hash: "h-2", rows: [{ date: "2026-12-02", amount: 5, ref: "r2" }] });
  const fake = fakeAggregator({ now, banks: [two] });
  const c = await connect(fake);
  assert.deepEqual(c.accounts, ["DE00000000000000000001", "eb-hash:h-2"]);
  assert.deepEqual((await fake.fetch(c)).missingAccounts, []);

  fake.dropAccount(c.sessionId, "eb-hash:h-2");
  const after = await fake.fetch(c);
  assert.deepEqual(after.missingAccounts, ["eb-hash:h-2"]);
  assert.deepEqual(after.accounts.map((a) => a.externalId), ["DE00000000000000000001"]);
});

test("CASE: A THIN FEED WITH NO DESCRIPTIONS OR COUNTERPARTY IBANS", async () => {
  const fake = fakeAggregator({ now, banks: [bank({ accounts: [{
    iban: "DE00000000000000000001",
    thin: true,
    rows: [
      { date: "2026-12-01", amount: -10, description: "dropped", counterparty: "dropped", counterpartyIban: "DE00000000000000000099" },
      { date: "2026-12-02", amount: 20 },
    ],
  }] })] });
  const got = await fake.fetch(await connect(fake));
  const [feed] = got.feed;
  assert.equal(feed.missing.description, 2);
  assert.equal(feed.missing.counterpartyName, 2);
  assert.equal(feed.missing.counterpartyIban, 2);
  assert.ok(got.transactions.every((x) => x.counterpartyIban === null && !/dropped/.test(x.description)));
});

test("CASE: ROWS WITHOUT AN ENTRY REFERENCE, INCLUDING IDENTICAL SAME-DAY ROWS, KEEP STABLE DISTINCT IDS", async () => {
  const coffee = { date: "2026-12-03", amount: -3.2, description: "Coffee" };
  const fake = fakeAggregator({ now, banks: [bank({ accounts: [{ iban: "DE00000000000000000001", rows: [coffee, coffee, { ...coffee, date: "2026-12-04" }] }] })] });
  const c = await connect(fake);
  const a = await fake.fetch(c);
  const ids = a.transactions.map((x) => x.externalId);
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every((id) => id.startsWith("h:")));
  assert.equal(a.feed[0].missing.entryReference, 3);
  // Re-fetching an overlapping window: the same ids, so the importer adds nothing.
  const b = await fake.fetch(c, { since: "2026-12-03" });
  assert.deepEqual(b.transactions.map((x) => x.externalId).sort(), [...ids].sort());
});

test("CASE: A RATE-LIMIT REFUSAL, ONCE, THEN THE BANK ANSWERS AGAIN", async () => {
  const fake = fakeAggregator({ now, banks: [bank()] });
  const c = await connect(fake);
  fake.failNext("fetch", "rate-limited");
  await assert.rejects(fake.fetch(c), (e: unknown) => kind("rate-limited")(e) && (e as AggregatorError).code === "ASPSP_RATE_LIMIT_EXCEEDED");
  assert.equal((await fake.fetch(c)).transactions.length, 1);
});

test("ROWS THAT ARE NOT BOOKED, AND ROWS SINCE A DAY, ARE THE PORT'S BUSINESS, AS IN PRODUCTION", async () => {
  const fake = fakeAggregator({ now, banks: [bank({ accounts: [{ iban: "DE00000000000000000001", rows: [
    { date: "2026-11-30", amount: -1, ref: "old" },
    { date: "2026-12-05", amount: -2, ref: "new" },
    { date: "2026-12-06", amount: -3, ref: "pending", status: "PDNG" },
  ] }] })] });
  const got = await fake.fetch(await connect(fake), { since: "2026-12-01" });
  assert.deepEqual(got.transactions.map((x) => x.externalId), ["ref:new"]);
  assert.deepEqual(got.feed[0].notBooked, { PDNG: 1 });
});

test("A BALANCE THE BANK DOES NOT BOOK IS WITHHELD WITH A REASON", async () => {
  const fake = fakeAggregator({ now, banks: [bank({ accounts: [{ iban: "DE00000000000000000001", balance: null }] })] });
  const got = await fake.fetch(await connect(fake));
  assert.equal(got.accounts[0].balance, undefined);
  assert.equal(got.feed[0].balance.reported, false);
});

test("WHAT A SERVICE SENT IS RECORDED: THE READER'S HEADERS AND THE WINDOW", async () => {
  const fake = fakeAggregator({ now, banks: [bank()] });
  const c = await connect(fake);
  await fake.fetch(c, { since: "2026-12-01", psu: { "Psu-Ip-Address": "192.0.2.1" } });
  const last = fake.calls.at(-1)!;
  assert.equal(last.op, "fetch");
  assert.equal(last.since, "2026-12-01");
  assert.deepEqual(last.psu, { "Psu-Ip-Address": "192.0.2.1" });
});

test("A FETCH CAN BE HELD OPEN, FOR A TEST THAT STANDS INSIDE A RUNNING SYNC", async () => {
  const fake = fakeAggregator({ now, banks: [bank()] });
  const c = await connect(fake);
  fake.hold();
  let done = false;
  const p = fake.fetch(c).then(() => { done = true; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(done, false);
  fake.release();
  await p;
  assert.equal(done, true);
});

test("ANY OPERATION CAN BE MADE TO FAIL BY KIND, AND TEST'S ANSWER IS SCRIPTABLE", async () => {
  const fake = fakeAggregator({ now, banks: [bank()], application: { name: "Mine", production: false, active: true, redirectUrls: [] } });
  assert.equal((await fake.checkApplication()).production, false);
  fake.failNext("checkApplication", "application", { code: "UNAUTHORIZED_ACCESS" });
  await assert.rejects(fake.checkApplication(), kind("application"));
  fake.failNext("banks", "bank");
  await assert.rejects(fake.banks("DE"), kind("bank"));
  assert.equal((await fake.banks("DE")).length, 1);
});
