import assert from "node:assert/strict";
import { test } from "node:test";
import { AggregatorError, type Aggregator } from "../../types";
import { enableBankingAggregator } from "../aggregator";
import { generateApplicationKey, rs256Signer } from "../signing";
import type { EbAccountResource, EbAspsp, EbBalance, EbTransaction } from "../wire";
import { fakeTransport, queryOf, type Scripted } from "./fake-transport";

/* ---------------------------------------------------------------------------
   Seam 2: Enable Banking BEHIND THE PORT, over a fake transport.

   What a caller of `Aggregator` sees: banks named as Sources, a Consent started
   and completed, a fetch in the importer's shapes with a report of what the bank
   sent, errors as port kinds. Every body is invented from the vendor's reference;
   no value comes from a real response.
--------------------------------------------------------------------------- */

const signer = rs256Signer(generateApplicationKey().privateKeyPem);
const APP = "00000000-0000-4000-8000-000000000001";
const SESSION = "00000000-0000-4000-8000-0000000000s1";
const NOW = Date.UTC(2026, 11, 9, 12) / 1000;
const DAY = 86_400;

function eb(routes: Record<string, Scripted[]>): { agg: Aggregator; sent: ReturnType<typeof fakeTransport>["sent"] } {
  const fake = fakeTransport(routes);
  return {
    agg: enableBankingAggregator({ applicationId: APP, signer, transport: fake.transport, now: () => NOW * 1000 }),
    sent: fake.sent,
  };
}

const aspsp = (name: string, over: Partial<EbAspsp> = {}): EbAspsp => ({
  name, country: "DE", maximum_consent_validity: 180 * DAY, beta: false, psu_types: ["personal"], ...over,
});

const resource = (n: number, over: Partial<EbAccountResource> = {}): EbAccountResource => ({
  uid: `uid-${n}`,
  account_id: { iban: `DE00 0000 0000 0000 0000 0${n}` },
  cash_account_type: "CACC",
  currency: "EUR",
  details: `Account ${n}`,
  identification_hash: `hash-${n}`,
  identification_hashes: [`hash-${n}`],
  ...over,
});

const row = (over: Partial<EbTransaction> = {}): EbTransaction => ({
  transaction_amount: { currency: "EUR", amount: "12.50" },
  credit_debit_indicator: "DBIT",
  status: "BOOK",
  booking_date: "2026-11-02",
  transaction_date: "2026-11-01",
  remittance_information: ["Invented shop"],
  creditor: { name: "Invented shop" },
  creditor_account: { iban: "DE00000000000000000099" },
  ...over,
});

const booked = (amount = "100.00"): EbBalance[] => [
  { name: "Booked", balance_type: "CLBD", balance_amount: { currency: "EUR", amount }, reference_date: "2026-12-08" },
];

const session = (uids: string[], status = "AUTHORIZED") => ({
  status,
  accounts: uids,
  accounts_data: uids.map((u) => ({ uid: u, identification_hash: `hash-${u.slice(4)}` })),
  aspsp: { name: "Example Bank", country: "DE" },
  psu_type: "personal",
  access: { valid_until: "2027-06-01T00:00:00+00:00" },
});

const consent = (accounts: string[] = [], validUntil = NOW + 90 * DAY) => ({ sessionId: SESSION, validUntil, accounts });

const rejects = async (p: Promise<unknown>, kind: string, ended?: string) => {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof AggregatorError, `expected an AggregatorError, got ${String(e)}`);
    assert.equal(e.kind, kind);
    if (ended) assert.equal(e.ended, ended);
    return true;
  });
};

/* --------------------------------- banks --------------------------------- */

test("BANKS ARE THE VENDOR'S LIST FOR A COUNTRY, NAMED AS SOURCES, WITH TRADE REPUBLIC LEFT OUT", async () => {
  const { agg, sent } = eb({
    "GET /aspsps": [{ status: 200, body: { aspsps: [
      aspsp("bunq", { bic: "BUNQDEXX" }),
      aspsp("Trade Republic", { beta: true }),
      aspsp("Example Bank", { beta: true, maximum_consent_validity: 90 * DAY, logo: "https://example.invalid/l.png" }),
    ] } }],
  });
  const banks = await agg.banks("DE");

  assert.deepEqual(queryOf(sent[0]), { country: "DE", psu_type: "personal", service: "AIS" });
  assert.deepEqual(banks.map((b) => b.name), ["bunq", "Example Bank"]);
  const [bunq, other] = banks;
  assert.equal(bunq.sourceId, "bunq");
  assert.equal(bunq.known, true);
  assert.equal(other.known, false);
  assert.match(other.sourceId, /^enablebanking:DE:example-bank-/);
  assert.equal(other.beta, true);
  assert.equal(other.maxConsentSeconds, 90 * DAY);
  assert.equal(other.logo, "https://example.invalid/l.png");
});

/* -------------------------------- consents ------------------------------- */

test("STARTING A CONSENT SENDS THE BANK, THE DATE, THE STATE AND THE CALLBACK, AND RETURNS WHERE TO GO", async () => {
  const { agg, sent } = eb({
    "POST /auth": [{ status: 200, body: { url: "https://bank.example.invalid/consent?x=1", authorization_id: "a1" } }],
  });
  const got = await agg.startConsent({
    bank: { name: "Example Bank", country: "DE" },
    validUntil: NOW + 30 * DAY,
    redirectUrl: "https://khipu.example.invalid/callback",
    state: "raw-state",
  });
  assert.deepEqual(got, { url: "https://bank.example.invalid/consent?x=1" });
  const body = JSON.parse(sent[0].body!);
  assert.deepEqual(body.aspsp, { name: "Example Bank", country: "DE" });
  assert.equal(body.state, "raw-state");
  assert.equal(body.redirect_url, "https://khipu.example.invalid/callback");
  assert.equal(body.psu_type, "personal");
  assert.equal(Date.parse(body.access.valid_until) / 1000, NOW + 30 * DAY);
});

test("TRADE REPUBLIC CANNOT BE STARTED, AND THE VENDOR IS NEVER ASKED", async () => {
  const { agg, sent } = eb({});
  await rejects(
    agg.startConsent({ bank: { name: "Trade Republic", country: "DE" }, validUntil: NOW + DAY, redirectUrl: "https://x.invalid/cb", state: "s" }),
    "request",
  );
  assert.equal(sent.length, 0);
});

test("COMPLETING A CONSENT NAMES ITS SOURCE AND ITS ACCOUNTS BY IBAN, ELSE HASH, NEVER THE SESSION UID", async () => {
  const { agg } = eb({
    "POST /sessions": [{ status: 200, body: {
      session_id: SESSION,
      accounts: [resource(1), resource(2, { account_id: undefined, all_account_ids: [] })],
      aspsp: { name: "bunq", country: "NL" },
      psu_type: "personal",
      access: { valid_until: "2027-06-07T00:00:00.000000+00:00" },
    } }],
  });
  const got = await agg.completeConsent("code-1");
  assert.equal(got.sessionId, SESSION);
  assert.equal(got.sourceId, "bunq");
  assert.deepEqual(got.bank, { name: "bunq", country: "NL" });
  assert.equal(got.validUntil, Date.UTC(2027, 5, 7) / 1000);
  assert.deepEqual(got.accounts, ["DE00000000000000000001", "eb-hash:hash-2"]);
  assert.ok(!got.accounts.some((a) => a.startsWith("uid-")));
});

test("A CONSENT WITH NO ACCOUNTS IS AN OUTCOME, NOT AN ERROR", async () => {
  const { agg } = eb({
    "POST /sessions": [{ status: 200, body: {
      session_id: SESSION, accounts: [], aspsp: { name: "Example Bank", country: "DE" }, psu_type: "personal",
      access: { valid_until: "2027-06-07T00:00:00+00:00" },
    } }],
  });
  assert.deepEqual((await agg.completeConsent("c")).accounts, []);
});

test("A BAD CODE AND A REFUSAL FOR NOTHING LINKED ARRIVE AS PORT KINDS", async () => {
  const err = (error: string, status: number): Scripted => ({ status, body: { code: status, error, message: "no" } });
  await rejects(eb({ "POST /sessions": [err("WRONG_AUTHORIZATION_CODE", 400)] }).agg.completeConsent("c"), "authorization-code");
  await rejects(eb({ "POST /sessions": [err("NO_ACCOUNTS_ADDED", 422)] }).agg.completeConsent("c"), "no-accounts");
});

/* ---------------------------------- fetch -------------------------------- */

const twoAccounts = (over: Record<string, Scripted[]> = {}) => ({
  [`GET /sessions/${SESSION}`]: [{ status: 200, body: session(["uid-1", "uid-2"]) }],
  "GET /accounts/uid-1/details": [{ status: 200, body: resource(1) }],
  "GET /accounts/uid-2/details": [{ status: 200, body: resource(2, { cash_account_type: "SVGS" }) }],
  "GET /accounts/uid-1/balances": [{ status: 200, body: { balances: booked("250.00") } }],
  "GET /accounts/uid-2/balances": [{ status: 200, body: { balances: [
    { name: "x", balance_type: "ITAV", balance_amount: { currency: "EUR", amount: "9.00" } },
  ] } }],
  "GET /accounts/uid-1/transactions": [{ status: 200, body: { transactions: [
    row({ entry_reference: "e1" }),
    row({ status: "PDNG" }),
    row({ credit_debit_indicator: "CRDT", transaction_amount: { currency: "EUR", amount: "-3.00" } }),
  ], continuation_key: null } }],
  "GET /accounts/uid-2/transactions": [{ status: 200, body: { transactions: [
    row({ remittance_information: undefined, creditor: undefined, creditor_account: undefined }),
    row({ remittance_information: undefined, creditor: undefined, creditor_account: undefined }),
  ] } }],
  ...over,
});

test("A FETCH RETURNS THE IMPORTER'S SHAPES, BOOKED ROWS ONLY, AND SAYS WHAT EACH ACCOUNT SENT", async () => {
  const { agg } = eb(twoAccounts());
  const got = await agg.fetch(consent(["DE00000000000000000001", "DE00000000000000000002"]));

  assert.deepEqual(got.holdings, []);
  assert.deepEqual(got.accounts.map((a) => [a.externalId, a.kind, a.balance]), [
    ["DE00000000000000000001", "checking", 250],
    ["DE00000000000000000002", "savings", undefined],
  ]);
  assert.equal(got.transactions.length, 3);
  assert.ok(got.transactions.every((t) => t.amount === -12.5));
  assert.deepEqual(new Set(got.transactions.map((t) => t.accountExternalId)), new Set(["DE00000000000000000001", "DE00000000000000000002"]));
  // Two identical same-day rows without a reference stay two rows, under two ids.
  const second = got.transactions.filter((t) => t.accountExternalId === "DE00000000000000000002");
  assert.equal(new Set(second.map((t) => t.externalId)).size, 2);

  const [one, two] = got.feed;
  assert.equal(one.accountExternalId, "DE00000000000000000001");
  assert.equal(one.booked, 2);
  assert.equal(one.mapped, 1);
  assert.deepEqual(one.refused, { "sign-conflict": 1 });
  assert.deepEqual(one.notBooked, { PDNG: 1 });
  assert.deepEqual(one.balance, { reported: true, type: "CLBD" });
  assert.equal(two.missing.description, 2);
  assert.equal(two.missing.counterpartyIban, 2);
  assert.equal(two.balance.reported, false);
  assert.ok(!two.balance.reported && /ITAV/.test(two.balance.reason));
  assert.deepEqual(got.missingAccounts, []);
  assert.ok(got.warnings.some((w) => /refused/i.test(w)));
});

test("A FULL FETCH ASKS FOR THE LONGEST HISTORY; A FETCH SINCE A DAY ASKS FROM THAT DAY", async () => {
  const full = eb(twoAccounts());
  await full.agg.fetch(consent());
  const q = queryOf(full.sent.find((r) => r.url.includes("/uid-1/transactions"))!);
  assert.equal(q.strategy, "longest");
  assert.equal(q.date_from, undefined);

  const since = eb(twoAccounts());
  await since.agg.fetch(consent(), { since: "2026-11-01" });
  const s = queryOf(since.sent.find((r) => r.url.includes("/uid-1/transactions"))!);
  assert.equal(s.date_from, "2026-11-01");
  assert.notEqual(s.strategy, "longest");
});

test("A FETCH SINCE MORE THAN NINETY DAYS AGO ASKS FOR THE NINETY THE BANK GUARANTEES", async () => {
  /* NOW is 2026-12-09. "Today minus 90" (2026-09-10) is 91 days with today in it,
     which a bank refused as WRONG_TRANSACTIONS_PERIOD on every Sync press. */
  const { agg, sent } = eb(twoAccounts());
  await agg.fetch(consent(), { since: "2026-09-10" });
  const q = queryOf(sent.find((r) => r.url.includes("/uid-1/transactions"))!);
  assert.equal(q.date_from, "2026-09-11");
  assert.notEqual(q.strategy, "longest");
});

test("A BANK THAT STILL REFUSES THE WINDOW IS ASKED ONCE MORE FOR ITS LONGEST, AND THE FETCH SUCCEEDS", async () => {
  const refused = { status: 400, body: { code: 400, error: "WRONG_TRANSACTIONS_PERIOD", message: "Wrong transactions period requested" } };
  const ok = { status: 200, body: { transactions: [row({ entry_reference: "e1" })], continuation_key: null } };
  const { agg, sent } = eb(twoAccounts({ "GET /accounts/uid-1/transactions": [refused, ok] }));
  const got = await agg.fetch(consent(), { since: "2026-11-01" });
  const asked = sent.filter((r) => r.url.includes("/uid-1/transactions")).map(queryOf);
  assert.equal(asked.length, 2);
  assert.equal(asked[0].date_from, "2026-11-01");
  assert.equal(asked[1].strategy, "longest");
  assert.equal(asked[1].date_from, undefined);
  assert.ok(got.transactions.length > 0);
});

test("ANY OTHER REFUSAL OF THE WINDOW IS NOT RETRIED", async () => {
  const { agg, sent } = eb(twoAccounts({
    "GET /accounts/uid-1/transactions": [{ status: 400, body: { code: 400, error: "WRONG_DATE_INTERVAL", message: "no" } }],
  }));
  await rejects(agg.fetch(consent(), { since: "2026-11-01" }), "request");
  assert.equal(sent.filter((r) => r.url.includes("/uid-1/transactions")).length, 1);
});

test("AN ACCOUNT THE CONSENT COVERED AND THE FETCH DID NOT RETURN IS NAMED", async () => {
  const { agg } = eb(twoAccounts({ [`GET /sessions/${SESSION}`]: [{ status: 200, body: session(["uid-1"]) }] }));
  const got = await agg.fetch(consent(["DE00000000000000000001", "DE00000000000000000002"]));
  assert.deepEqual(got.missingAccounts, ["DE00000000000000000002"]);
  assert.deepEqual(got.accounts.map((a) => a.externalId), ["DE00000000000000000001"]);
});

test("ONE ACCOUNT THE BANK WILL NOT SERVE IS SKIPPED AND NAMED, NOT THE WHOLE FETCH LOST", async () => {
  const { agg } = eb(twoAccounts({
    "GET /accounts/uid-2/details": [{ status: 403, body: { code: 403, error: "ASPSP_ACCOUNT_NOT_ACCESSIBLE", message: "no" } }],
  }));
  const got = await agg.fetch(consent(["DE00000000000000000001", "DE00000000000000000002"]));
  assert.deepEqual(got.accounts.map((a) => a.externalId), ["DE00000000000000000001"]);
  assert.deepEqual(got.missingAccounts, ["DE00000000000000000002"]);
  assert.ok(got.warnings.some((w) => /could not be read/i.test(w)));
});

test("A CONSENT PAST ITS DATE IS REFUSED AS ENDED WITHOUT ASKING THE VENDOR", async () => {
  const { agg, sent } = eb({});
  await rejects(agg.fetch(consent([], NOW - 1)), "consent-ended", "expired");
  assert.equal(sent.length, 0);
});

test("AN ENDED SESSION IS consent-ended, BY ITS CODE OR ITS STATUS, AND A 401 ALONE IS NOT", async () => {
  const code = (error: string): Record<string, Scripted[]> => ({
    [`GET /sessions/${SESSION}`]: [{ status: 401, body: { code: 401, error, message: "no" } }],
  });
  await rejects(eb(code("EXPIRED_SESSION")).agg.fetch(consent()), "consent-ended", "expired");
  await rejects(eb(code("REVOKED_SESSION")).agg.fetch(consent()), "consent-ended", "revoked");
  await rejects(eb(code("CLOSED_SESSION")).agg.fetch(consent()), "consent-ended", "closed");
  await rejects(eb(code("UNAUTHORIZED_ACCESS")).agg.fetch(consent()), "application");

  const status = (s: string) => eb({ [`GET /sessions/${SESSION}`]: [{ status: 200, body: session([], s) }] }).agg.fetch(consent());
  await rejects(status("REVOKED"), "consent-ended", "revoked");
  await rejects(status("EXPIRED"), "consent-ended", "expired");
  await rejects(status("CLOSED"), "consent-ended", "closed");
});

test("A RATE-LIMIT REFUSAL IS REPORTED AS rate-limited", async () => {
  const { agg } = eb(twoAccounts({
    "GET /accounts/uid-1/transactions": [{ status: 429, body: { code: 429, error: "ASPSP_RATE_LIMIT_EXCEEDED", message: "no" } }],
  }));
  await rejects(agg.fetch(consent()), "rate-limited");
});

test("THE READER'S HEADERS ARE SENT WHEN THEY COVER WHAT THE BANK REQUIRES, AND NONE ARE OTHERWISE", async () => {
  const psu = { "Psu-Ip-Address": "192.0.2.1", "Psu-User-Agent": "Invented/1.0" };
  const listing = (required: string[]): Record<string, Scripted[]> => ({
    "GET /aspsps": [{ status: 200, body: { aspsps: [aspsp("Example Bank", { required_psu_headers: required })] } }],
  });

  const covered = eb(twoAccounts(listing(["Psu-Ip-Address"])));
  await covered.agg.fetch(consent(), { psu });
  const sentTx = covered.sent.filter((r) => r.url.includes("/transactions"));
  assert.ok(sentTx.length > 0 && sentTx.every((r) => r.headers["psu-ip-address"] === "192.0.2.1" && r.headers["psu-user-agent"]));

  const partial = eb(twoAccounts(listing(["Psu-Ip-Address", "Psu-Geo-Location"])));
  await partial.agg.fetch(consent(), { psu });
  assert.ok(partial.sent.every((r) => !("psu-ip-address" in r.headers) && !("psu-user-agent" in r.headers)));

  const absent = eb(twoAccounts());
  await absent.agg.fetch(consent());
  assert.ok(!absent.sent.some((r) => r.url.includes("/aspsps")), "no listing is read when there are no headers to send");
});

test("RE-FETCHING AN OVERLAPPING WINDOW GIVES THE SAME IDS", async () => {
  const a = await eb(twoAccounts()).agg.fetch(consent());
  const b = await eb(twoAccounts()).agg.fetch(consent());
  assert.deepEqual(a.transactions.map((t) => t.externalId).sort(), b.transactions.map((t) => t.externalId).sort());
});

/* ----------------------------- end and check ------------------------------ */

test("ENDING A CONSENT DELETES THE SESSION, AND ONE ALREADY ENDED IS NOT AN ERROR", async () => {
  const ok = eb({ [`DELETE /sessions/${SESSION}`]: [{ status: 200, body: { message: "OK" } }] });
  await ok.agg.endConsent(SESSION);
  assert.equal(ok.sent[0].method, "DELETE");

  const gone = eb({ [`DELETE /sessions/${SESSION}`]: [{ status: 401, body: { code: 401, error: "EXPIRED_SESSION", message: "x" } }] });
  await gone.agg.endConsent(SESSION);

  const broken = eb({ [`DELETE /sessions/${SESSION}`]: [{ status: 401, body: { code: 401, error: "UNAUTHORIZED_ACCESS", message: "x" } }] });
  await rejects(broken.agg.endConsent(SESSION), "application");
});

test("CHECKING THE APPLICATION SAYS WHETHER IT IS PRODUCTION AND WHICH CALLBACKS IT ALLOWS", async () => {
  const { agg } = eb({ "GET /application": [{ status: 200, body: {
    name: "Mine", kid: APP, environment: "PRODUCTION", redirect_urls: ["https://khipu.example.invalid/cb"], active: true,
  } }] });
  assert.deepEqual(await agg.checkApplication(), {
    name: "Mine", production: true, active: true, redirectUrls: ["https://khipu.example.invalid/cb"],
  });
  const bad = eb({ "GET /application": [{ status: 401, body: { code: 401, error: "UNAUTHORIZED_ACCESS", message: "x" } }] });
  await assert.rejects(bad.agg.checkApplication(), (e: unknown) =>
    e instanceof AggregatorError && e.kind === "application" && e.code === "UNAUTHORIZED_ACCESS" && /UNAUTHORIZED_ACCESS/.test(e.message));
});

test("A NETWORK FAILURE IS NOT DRESSED UP AS A VENDOR REFUSAL", async () => {
  const agg = enableBankingAggregator({
    applicationId: APP, signer, now: () => NOW * 1000,
    transport: async () => { throw new Error("socket hang up"); },
  });
  await assert.rejects(agg.banks("DE"), (e: unknown) => !(e instanceof AggregatorError) && /socket hang up/.test(String(e)));
});
