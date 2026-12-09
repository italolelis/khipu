import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnableBankingClient, selectPsuHeaders } from "../client";
import { ERROR_KINDS, EnableBankingError, errorKindOf, type EbErrorCode } from "../errors";
import { generateApplicationKey, rs256Signer } from "../signing";
import type { EbTransaction } from "../wire";
import { fakeTransport, queryOf, type Scripted } from "./fake-transport";

/* ---------------------------------------------------------------------------
   Seam 2: the Enable Banking client over a fake transport.

   Every response body is invented, shaped from the vendor's OpenAPI reference
   (enablebanking.com/docs/api/reference/). The cases are the ones the reference
   and FAQ warn about: a page that is empty but still carries a continuation key
   ("you must keep calling the API until no continuation key is returned"), and
   error bodies whose HTTP status says nothing reliable about what went wrong.
--------------------------------------------------------------------------- */

const signer = rs256Signer(generateApplicationKey().privateKeyPem);
const APP = "00000000-0000-4000-8000-000000000001";
const UID = "00000000-0000-4000-8000-0000000000a1";

const client = (routes: Record<string, Scripted[]>) => {
  const fake = fakeTransport(routes);
  return { ...fake, eb: createEnableBankingClient({ signer, applicationId: APP, transport: fake.transport }) };
};

const tx = (ref: string): EbTransaction => ({
  entry_reference: ref,
  transaction_amount: { currency: "EUR", amount: "1.00" },
  credit_debit_indicator: "DBIT",
  status: "BOOK",
  booking_date: "2026-11-02",
});

test("every call carries a bearer token naming the application, and asks for JSON", async () => {
  const { eb, sent } = client({ "GET /application": [{ status: 200, body: { name: "x", kid: APP, environment: "SANDBOX", redirect_urls: [], active: true } }] });
  await eb.application();
  const [req] = sent;
  assert.equal(new URL(req.url).origin, "https://api.enablebanking.com");
  assert.equal(req.headers.accept, "application/json");
  const [, token] = req.headers.authorization.split(" ");
  const header = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());
  assert.equal(header.kid, APP);
});

test("transactions follow continuation keys to the end, through an empty page that still carries one", async () => {
  const { eb, sent } = client({
    [`GET /accounts/${UID}/transactions`]: [
      { status: 200, body: { transactions: [tx("r1"), tx("r2")], continuation_key: "k1" } },
      { status: 200, body: { transactions: [], continuation_key: "k2" } },
      { status: 200, body: { transactions: [tx("r3")], continuation_key: null } },
    ],
  });
  const got = await eb.transactions(UID, { dateFrom: "2026-01-01", strategy: "longest" });

  assert.deepEqual(got.transactions.map((t) => t.entry_reference), ["r1", "r2", "r3"]);
  assert.equal(got.pages, 3);
  assert.equal(got.emptyPagesWithKey, 1);

  const qs = sent.map(queryOf);
  assert.deepEqual(qs.map((q) => q.continuation_key), [undefined, "k1", "k2"]);
  for (const q of qs) {
    assert.equal(q.date_from, "2026-01-01");
    assert.equal(q.strategy, "longest");
  }
});

test("a continuation key that comes back twice stops the walk instead of looping for ever", async () => {
  const { eb } = client({
    [`GET /accounts/${UID}/transactions`]: [{ status: 200, body: { transactions: [], continuation_key: "same" } }],
  });
  await assert.rejects(eb.transactions(UID, {}), /repeated/i);
});

test("PSU headers are forwarded on data calls exactly as given", async () => {
  const { eb, sent } = client({ [`GET /accounts/${UID}/balances`]: [{ status: 200, body: { balances: [] } }] });
  await eb.balances(UID, { "Psu-Ip-Address": "192.0.2.1", "Psu-User-Agent": "test-agent" });
  assert.equal(sent[0].headers["psu-ip-address"], "192.0.2.1");
  assert.equal(sent[0].headers["psu-user-agent"], "test-agent");
});

test("PSU headers go all or none: a bank's required set either is complete or nothing is sent", () => {
  const offered = { "Psu-Ip-Address": "192.0.2.1", "Psu-User-Agent": "test-agent", "Psu-Accept": "text/html" };
  // Names compared without case: the reference lists "Psu-User-Agent", a bank entry may say "psu-user-agent".
  assert.deepEqual(selectPsuHeaders(["psu-user-agent", "PSU-IP-ADDRESS"], offered), { ok: true, headers: offered });
  assert.deepEqual(selectPsuHeaders(["Psu-Ip-Address", "Psu-Geo-Location"], offered), {
    ok: false,
    missing: ["Psu-Geo-Location"],
  });
  assert.deepEqual(selectPsuHeaders(undefined, offered), { ok: true, headers: offered });
});

test("the bank list is asked for one country and for account information only", async () => {
  const { eb, sent } = client({
    "GET /aspsps": [{ status: 200, body: { aspsps: [{ name: "Mock ASPSP", country: "FI", maximum_consent_validity: 7_776_000, beta: false }] } }],
  });
  const list = await eb.aspsps({ country: "FI", psuType: "personal" });
  assert.equal(list.length, 1);
  assert.deepEqual(queryOf(sent[0]), { country: "FI", psu_type: "personal", service: "AIS" });
});

test("starting a consent posts the vendor's request body and returns the URL to send the reader to", async () => {
  const { eb, sent } = client({
    "POST /auth": [{ status: 200, body: { url: "https://auth.example.test/start", authorization_id: "a-1" } }],
  });
  const res = await eb.startAuthorization({
    access: { valid_until: "2027-06-01T00:00:00+00:00" },
    aspsp: { name: "Mock ASPSP", country: "FI" },
    state: "s-1",
    redirect_url: "https://khipu.example.test/callback",
    psu_type: "personal",
  });
  assert.equal(res.url, "https://auth.example.test/start");
  assert.equal(sent[0].headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(sent[0].body!), {
    access: { valid_until: "2027-06-01T00:00:00+00:00" },
    aspsp: { name: "Mock ASPSP", country: "FI" },
    state: "s-1",
    redirect_url: "https://khipu.example.test/callback",
    psu_type: "personal",
  });
});

test("a code from the callback becomes a session; ending one is a DELETE on it", async () => {
  const { eb, sent } = client({
    "POST /sessions": [{ status: 200, body: { session_id: "s-9", accounts: [], aspsp: { name: "Mock ASPSP", country: "FI" }, psu_type: "personal", access: { valid_until: "2027-06-01T00:00:00+00:00" } } }],
    "DELETE /sessions/s-9": [{ status: 200, body: { message: "OK" } }],
  });
  const s = await eb.authorizeSession("the-code");
  assert.equal(s.session_id, "s-9");
  assert.deepEqual(JSON.parse(sent[0].body!), { code: "the-code" });
  await eb.deleteSession("s-9");
  assert.equal(sent[1].method, "DELETE");
});

/* ------------------------------- errors ---------------------------------- */

/* The expected kind for EVERY code the reference enumerates, written out by hand
   rather than read back from the module, so a reclassification shows up here. */
const EXPECTED: Record<EbErrorCode, (typeof ERROR_KINDS)[number]> = {
  EXPIRED_SESSION: "consent-ended",
  REVOKED_SESSION: "consent-ended",
  CLOSED_SESSION: "consent-ended",
  ASPSP_RATE_LIMIT_EXCEEDED: "rate-limited",
  PSU_HEADER_NOT_PROVIDED: "psu-headers",
  PSU_HEADER_INVALID: "psu-headers",
  AUTHORIZATION_NOT_PROVIDED: "application",
  UNAUTHORIZED_ACCESS: "application",
  ACCESS_DENIED: "application",
  UNAUTHORIZED_IP: "application",
  INVALID_HOST: "application",
  REDIRECT_URI_NOT_ALLOWED: "redirect",
  NO_ACCOUNTS_ADDED: "no-accounts",
  EXPIRED_AUTHORIZATION_CODE: "authorization-code",
  WRONG_AUTHORIZATION_CODE: "authorization-code",
  ALREADY_AUTHORIZED: "authorization-code",
  ASPSP_ERROR: "bank",
  ASPSP_TIMEOUT: "bank",
  ASPSP_PSU_ACTION_REQUIRED: "bank",
  ASPSP_ACCOUNT_NOT_ACCESSIBLE: "account",
  ACCOUNT_DOES_NOT_EXIST: "account",
  SESSION_DOES_NOT_EXIST: "request",
  TRANSACTION_DOES_NOT_EXIST: "request",
  DATE_FROM_IN_FUTURE: "request",
  DATE_TO_WITHOUT_DATE_FROM: "request",
  INVALID_ACCOUNT_ID: "request",
  WRONG_ASPSP_PROVIDED: "request",
  WRONG_CONTINUATION_KEY: "request",
  WRONG_CREDENTIALS_PROVIDED: "request",
  WRONG_DATE_INTERVAL: "request",
  WRONG_REQUEST_PARAMETERS: "request",
  WRONG_SESSION_STATUS: "request",
  WRONG_TRANSACTIONS_PERIOD: "request",
  ASPSP_PAYMENT_NOT_ACCESSIBLE: "request",
  INVALID_PAYMENT: "request",
  PAYMENT_LIMIT_EXCEEDED: "request",
  PAYMENT_NOT_AUTHORIZED: "request",
  PAYMENT_NOT_FINALIZED: "request",
  PAYMENT_NOT_FOUND: "request",
  PAYMENT_SUBMISSION_NOT_DEFERRED: "request",
  PAYMENT_SUBMISSION_NOT_SUPPORTED: "request",
  UNTRUSTED_PAYMENT_PARTY: "request",
  WEBHOOK_URI_NOT_ALLOWED: "request",
};

test("every error code the reference lists is classified, whatever HTTP status it arrives with", async () => {
  /* Deliberately the WRONG status for most codes: the vendor reuses statuses, so
     a session that expired can arrive as a 422 and a rate limit as a 401. */
  const statuses = [400, 401, 403, 404, 408, 422, 429, 500];
  const codes = Object.keys(EXPECTED) as EbErrorCode[];
  for (const [i, code] of codes.entries()) {
    const status = statuses[i % statuses.length];
    const { eb } = client({ [`GET /accounts/${UID}/balances`]: [{ status, body: { message: "m", code: status, error: code } }] });
    const err = await eb.balances(UID).then(() => null, (e: unknown) => e);
    assert.ok(err instanceof EnableBankingError, `${code} should throw EnableBankingError`);
    assert.equal(err.code, code);
    assert.equal(err.status, status);
    assert.equal(err.kind, EXPECTED[code], `${code} at ${status}`);
  }
});

test("the same HTTP status means different things by code, and no code means unknown", async () => {
  const at401 = async (body: unknown) => {
    const { eb } = client({ [`GET /accounts/${UID}/balances`]: [{ status: 401, body }] });
    return eb.balances(UID).then(() => null, (e: EnableBankingError) => e);
  };
  assert.equal((await at401({ message: "m", error: "EXPIRED_SESSION" }))!.kind, "consent-ended");
  assert.equal((await at401({ message: "m", error: "UNAUTHORIZED_ACCESS" }))!.kind, "application");
  // A 401 with no code is NOT an expired consent: only the code may say that.
  assert.equal((await at401({ message: "m" }))!.kind, "unknown");
  assert.equal((await at401("<html>gateway</html>"))!.kind, "unknown");
  // A code the reference does not list yet is unknown too, and keeps its name.
  const novel = (await at401({ message: "m", error: "SOMETHING_NEW" }))!;
  assert.equal(novel.kind, "unknown");
  assert.equal(novel.code, "SOMETHING_NEW");
});

test("an application not yet active is refused with no code, and is still named an application problem", async () => {
  /* The body is the one a production application gave before an account was
     linked to it (spike #76): a 403, a message, and no `error` code. */
  const at403 = async (body: unknown) => {
    const { eb } = client({ "GET /aspsps": [{ status: 403, body }] });
    return eb.aspsps({ country: "NL" }).then(() => null, (e: EnableBankingError) => e);
  };
  const inactive = (await at403({ message: "Application is not active", code: 403 }))!;
  assert.equal(inactive.kind, "application");
  assert.equal(inactive.code, null);
  assert.match(inactive.message, /link an account/i);
  // A code always decides, whatever the message says.
  assert.equal((await at403({ message: "Application is not active", error: "ASPSP_ERROR" }))!.kind, "bank");
  // Any other codeless 403 stays unknown: the message is matched, not the status.
  assert.equal((await at403({ message: "Forbidden" }))!.kind, "unknown");
});

test("errorKindOf is total over the listed codes", () => {
  for (const [code, kind] of Object.entries(EXPECTED)) assert.equal(errorKindOf(code), kind);
  assert.equal(errorKindOf(undefined), "unknown");
});
