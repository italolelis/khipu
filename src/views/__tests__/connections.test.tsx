import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, heroOf, mockNavigation, pageContract, privacyContract, render, text } from "./render";

mockNavigation("/sources/connections");

const { Connections } = await import("@/views/Connections");
import type { ConnectionsReading } from "@/views/Connections";
import type { BankApplicationView } from "@/services/bank-application";
import type { BankConnectionView } from "@/services/bank-connections";

/* ---------------------------------------------------------------------------
   What Sources' Connections tab renders (#116, ADR-0038): the credentials Khipu
   fetches with on its own, and, INLINE WHERE IT IS NEEDED, the Providers step a bank
   cannot be connected without.

   THE STEP IS THE PROVIDERS PANEL'S OWN CARD, not a copy: one component, drawn on
   two routes, so the vendor's name (which a source scan allows in exactly one file)
   and the three steps a reader follows cannot drift into two versions. What is
   asserted is that a reader who cannot connect a bank yet is shown the step to fix
   that on this page, and one who can is shown the list of banks instead.

   INVENTED FIXTURES, and the reading is plain data: no database, no scope.
--------------------------------------------------------------------------- */

const app = (over: Partial<BankApplicationView> = {}): BankApplicationView => ({
  state: "none", stateDetail: null, hasKey: false, appId: null, keyAlgorithm: null, keyType: null,
  keyCreatedAt: null, keyAgeDays: null, rotationSuggested: false, lastTestedAt: null, ...over,
});

const HTTPS = { url: "https://khipu.example.invalid/banks/callback", https: true, reason: null, available: true };

const bunq = {
  id: "bunq", name: "bunq", description: "Accounts and payments.", setupHint: "Create an API key in the app.",
  capabilities: { accounts: true, transactions: true, balances: "reports", holdings: false, incremental: true } as const, backfill: undefined,
  credentialFields: [{ key: "apiKey", label: "API key", type: "secret" as const, required: true }],
};

const bankRow = (over: Partial<BankConnectionView> = {}): BankConnectionView => ({
  sourceId: "enablebanking:DE:example-bank-1a2b3c4d", bankName: "Example Bank", country: "DE", state: "connected",
  stateDetail: "Permission granted.", lastSyncedAt: null, renewBy: null, daysLeft: null, renewalNotice: null,
  consentStatus: "active", accounts: 1, sends: null, comparison: null, switch: null, ...over,
});

const reading = (over: Partial<ConnectionsReading> = {}): ConnectionsReading => ({
  connections: [], apiSources: [bunq], bankApplication: app({ state: "connected" }),
  bank: { connect: HTTPS, connections: [] }, residence: "DE", ...over,
});

const draw = (r: ConnectionsReading, result: { outcome?: string; reason?: string; source?: string } = {}) =>
  render(<Connections reading={r} result={result} />);

test("THE PAGE CONTRACT: it leads with its figure, one h1, and no title-only exemption", () => {
  pageContract(draw(reading()), "/sources/connections, nothing connected");
  pageContract(draw(reading({ bank: { connect: HTTPS, connections: [bankRow()] } })), "/sources/connections, a bank");
  assert.doesNotMatch(draw(reading()), FORBIDDEN);
});

test("THE FIGURE COUNTS THE CONNECTIONS DRAWN BELOW IT, banks through the Aggregator included", () => {
  const none = heroOf(draw(reading()));
  assert.ok(none && !none.withheld);
  assert.equal(none.value, "0", "nothing connected is a count of none, not a dash");

  const one = heroOf(draw(reading({
    connections: [{
      sourceId: "bunq", route: "api", label: null, fingerprint: "…ab12", status: "connected", statusDetail: null,
      lastTestedAt: 1, lastSyncedAt: null, feed: null, lastDay: null, keyRevokedAt: null, rateLimitedAt: null,
    }],
    bank: { connect: HTTPS, connections: [bankRow(), bankRow({ sourceId: "enablebanking:DE:other-2", bankName: "Other Bank", state: "expired" })] },
  })));
  assert.equal(one?.value, "2", "one API source and one live bank, and the expired bank is not live");
});

test("WITHOUT A WORKING BANK APPLICATION THE SETUP STEP IS ON THIS PAGE, not behind a link to another section", () => {
  for (const state of ["none", "configured", "error"] as const) {
    const html = draw(reading({ bankApplication: app({ state }) }));
    const t = text(html);
    /* The card's own steps, which only the Providers panel's component draws. */
    assert.match(t, /Bank connections/);
    assert.match(t, /redirect/i);
    assert.match(html, /khipu\.example\.invalid\/banks\/callback/, "the URL to whitelist is on the card");
    assert.doesNotMatch(html, /type="search"/, "no bank list before the application works");
    assert.doesNotMatch(html, /href="\/settings\/providers"/);
  }
});

test("WITH A WORKING APPLICATION THE BANK LIST REPLACES THE STEP", () => {
  const html = draw(reading());
  assert.match(text(html), /Connect a bank/);
  assert.doesNotMatch(html, /khipu\.example\.invalid\/banks\/callback/, "the setup card is not repeated once it has passed");
});

test("THE CALLBACK'S RESULT IS THE FIRST THING ON THE PAGE, as a fixed sentence and never the URL's own words", () => {
  const ok = draw(reading({ bank: { connect: HTTPS, connections: [bankRow()] } }),
    { outcome: "connected", reason: "connected", source: "enablebanking:DE:example-bank-1a2b3c4d" });
  assert.match(text(ok), /Example Bank is connected/);
  const crafted = draw(reading(), { outcome: "refused", reason: "<b>evil</b> words" });
  assert.doesNotMatch(crafted, /evil/);
});

test("THE API SOURCES AND THE LINE ABOUT STATEMENTS POINT AT THEIR TAB", () => {
  const html = draw(reading());
  assert.match(text(html), /bunq/);
  assert.match(html, /href="\/sources\/import"/);
  assert.doesNotMatch(html, /href="\/import"/);
});

test("PRIVACY: a connection's status sentence blurs the amounts an adapter quoted in it", (t) => {
  /* Trading 212's connection test says "N positions · €X": the account's value, in a
     sentence the adapter wrote and the card draws through `WithAmounts`. */
  privacyContract(t, "/sources/connections", () => draw(reading({
    connections: [{
      sourceId: "bunq", route: "api", label: null, fingerprint: "…ab12", status: "connected",
      statusDetail: "12 positions · €31,475 · cash €980.25", lastTestedAt: 1_700_000_000, lastSyncedAt: null,
      feed: null, lastDay: null, keyRevokedAt: null, rateLimitedAt: null,
    }],
  })));
});
