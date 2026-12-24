import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import type { StoredApplication } from "@/domain/aggregator";
import { aggregatorFor, openEnableBanking, sealApplicationKey, useAggregator } from "@/lib/aggregators/registry";
import { AggregatorError, type Aggregator } from "@/lib/aggregators/types";
import { generateApplicationKey } from "@/lib/aggregators/enablebanking/signing";
import { fakeTransport } from "@/lib/aggregators/enablebanking/__tests__/fake-transport";

/* ---------------------------------------------------------------------------
   FROM A STORED APPLICATION TO AN AGGREGATOR. The key is sealed as the store
   holds it, under a test-only key set here, so nothing writes `data/.keyfile`.
--------------------------------------------------------------------------- */

process.env.KHIPU_KEY ??= randomBytes(32).toString("hex");

const APP_ID = "00000000-0000-4000-8000-000000000001";
const pair = generateApplicationKey();

const stored = (over: Partial<StoredApplication> = {}): StoredApplication => ({
  appId: APP_ID,
  keyAlgorithm: "RS256",
  keyType: "RSA-3072",
  keyCreatedAt: 1_765_000_000,
  status: "configured",
  statusDetail: null,
  lastTestedAt: null,
  secret: sealApplicationKey(pair.privateKeyPem),
  ...over,
});

const refused = (f: () => unknown, re: RegExp) =>
  assert.throws(f, (e: unknown) => e instanceof AggregatorError && e.kind === "application" && re.test(e.message));

test("A SEALED KEY AND AN APPLICATION ID OPEN INTO AN AGGREGATOR THAT SIGNS AS THAT APPLICATION", async () => {
  const fake = fakeTransport({ "GET /application": [{ status: 200, body: {
    name: "Mine", kid: APP_ID, environment: "SANDBOX", redirect_urls: [], active: true,
  } }] });
  const agg = openEnableBanking(stored(), { transport: fake.transport });
  assert.equal(agg.id, "enablebanking");
  await agg.checkApplication();
  const token = fake.sent[0].headers.authorization.split(" ")[1];
  assert.equal(JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString()).kid, APP_ID);
});

test("THE SEALED FORM NEVER CARRIES THE KEY IN THE CLEAR", () => {
  const sealed = sealApplicationKey(pair.privateKeyPem);
  assert.ok(!sealed.includes("PRIVATE KEY"));
  assert.ok(!sealed.includes(pair.privateKeyPem.split("\n")[1]));
});

test("AN APPLICATION THAT IS NOT READY IS REFUSED, SAYING WHAT IS MISSING", () => {
  refused(() => aggregatorFor(undefined), /no .*application/i);
  refused(() => aggregatorFor(stored({ appId: null })), /application id/i);
  refused(() => aggregatorFor(stored({ secret: null })), /key/i);
});

test("A KEY THAT CANNOT BE OPENED, OR OF AN ALGORITHM THIS BUILD CANNOT SIGN WITH, IS REFUSED", () => {
  refused(() => openEnableBanking(stored({ secret: "not.a.envelope" })), /could not be opened/i);
  refused(() => openEnableBanking(stored({ keyAlgorithm: "ML-DSA-65" })), /ML-DSA-65/);
});

test("A TEST HANDS IN ITS OWN AGGREGATOR, AND PUTS THE REAL ONE BACK", () => {
  const mine = { id: "fake" } as Aggregator;
  const restore = useAggregator(() => mine);
  try {
    assert.equal(aggregatorFor(stored()), mine);
    // The readiness checks still run: a Service test sees the same refusals production does.
    refused(() => aggregatorFor(stored({ appId: null })), /application id/i);
  } finally {
    restore();
  }
  assert.equal(aggregatorFor(stored()).id, "enablebanking");
});
