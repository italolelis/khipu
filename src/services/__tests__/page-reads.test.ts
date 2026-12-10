import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { sessionContext } from "@/services/operation";
import { getAccountsOverview } from "@/services/accounts";
import { getInsights } from "@/services/advice";
import { getFrame, getOnboarding, getOverview } from "@/services/overview";
import { getNeedsReview } from "@/services/review";
import { getRulesPage } from "@/services/rules";
import { expectPanel, getSettings } from "@/services/settings";

/* ---------------------------------------------------------------------------
   THE SCREEN-SHAPED READS THE PAGES WERE GIVEN IN khipu-private#258. A page is a layout of
   what these return, so what is asserted is what a page cannot survive without:
   the shape on an empty reader, and that none is an API operation (the spec carries
   their substance through the feature reads).
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `pg-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

test("A READER WITH NOTHING YET GETS A FRAME THAT DRAWS: NO SYNC BUTTON, NO NAN", async () => {
  const { ctx } = await fresh();
  const { stats, profile, counts } = await getFrame(ctx);
  assert.equal(stats.syncable, false);
  assert.equal(stats.transactions, 0);
  assert.ok(profile.preferences.dateFormat);
  /* THE RAIL'S REVIEW COUNT IS THE TAB'S FIGURE, by construction (#102): both read
     `reviewQueueCount`. Asserted equal so a second definition cannot creep in, and
     zero here because an empty reader has nothing to review. */
  assert.equal(counts.review, 0);
  assert.equal(counts.review, (await getNeedsReview(ctx, { countOnly: true })).reviewCount);
});

test("EACH SETTINGS PANEL READS ITS OWN DATA AND DRAWS ONLY API SOURCES", async () => {
  const { scope, ctx } = await fresh();
  const connections = expectPanel(await getSettings(ctx, { panel: "connections" }), "connections");
  assert.ok(connections.apiSources.length > 0, "at least one institution has an API");
  for (const s of connections.apiSources) {
    assert.ok(s.credentialFields.length > 0, `${s.id} asks for credentials`);
    assert.doesNotThrow(() => JSON.stringify(s), `${s.id} crosses into a client component`);
  }

  /* BANK CONNECTIONS (#83): the Connections panel reads the application's state (a bank cannot be
     connected without one), the bank rows and the residence that defaults the country picker. */
  assert.equal(connections.bankApplication.state, "none");
  assert.deepEqual(connections.bank.connections, []);
  assert.equal(connections.residence, null);

  const providers = expectPanel(await getSettings(ctx, { panel: "providers" }), "providers");
  assert.ok(providers.coverage.resolved <= providers.coverage.total, "securities are shared, so only the shape is stable");
  /* The setup card's two reads, and no key in either: JSON.stringify is what crosses into a client component. */
  assert.equal(providers.bankApplication.state, "none");
  assert.equal(providers.bankApplication.hasKey, false);
  assert.equal(typeof providers.redirect.https, "boolean");
  assert.doesNotMatch(JSON.stringify(providers.bankApplication), /PRIVATE|BEGIN/);

  const profile = expectPanel(await getSettings(ctx, { panel: "financial-profile" }), "financial-profile");
  assert.ok(profile.jurisdictions.length > 0);
  assert.ok(Object.keys(profile.fieldsByCode).length > 0);

});

test("THE CATEGORIES AND RULES TAB COUNTS ITS TRANSACTIONS AND SORTS RULES BY PRIORITY", async () => {
  /* It was Settings' `rules` panel until the page moved under Transactions (ADR-0038);
     the read moved with it, so `getSettings` no longer answers for it. */
  const { scope, ctx } = await fresh();
  assert.equal((await getRulesPage(ctx, undefined)).transactionCount, 0);

  await scope.store.rules.create({ pattern: "b", categoryId: null, priority: 20, marksInternal: false } as never);
  await scope.store.rules.create({ pattern: "a", categoryId: null, priority: 10, marksInternal: false } as never);
  const sorted = (await getRulesPage(ctx, undefined)).rules.map((r) => r.priority);
  assert.deepEqual(sorted, [10, 20]);
});

test("A PANEL READ RUNS ONLY THAT PANEL'S READS, and a page cannot mistake one for another", async () => {
  /* The point of one route per panel (khipu-private#413): Preferences reads a profile and nothing
     else, so no other panel's fields exist on it to be paid for or drawn by mistake. */
  const { ctx } = await fresh();
  const prefs = await getSettings(ctx, { panel: "preferences" });
  assert.deepEqual(Object.keys(prefs).sort(), ["panel", "profile"]);
  assert.throws(() => expectPanel(prefs, "connections"), /asked for the connections panel and got preferences/);
});

test("THE INSIGHTS READ SAYS NO ADVICE EXISTS AND NO MODEL IS CONNECTED, RATHER THAN INVENTING EITHER", async () => {
  const { ctx } = await fresh();
  const out = await getInsights(ctx);
  assert.equal(out.advice, null);
  assert.equal(out.aiConnected, false);
  assert.ok(Array.isArray(out.report.worthMoney));
});

test("THE OVERVIEW AND ONBOARDING READS ANSWER FOR AN EMPTY READER", async () => {
  const { ctx } = await fresh();
  assert.ok(await getOverview(ctx));
  assert.ok(await getOnboarding(ctx));
});

test("NO API OPERATION IS A SCREEN-SHAPED READ; THEIR SUBSTANCE IS SERVED BY THE FEATURE READS", async () => {
  /* These were `sessionOnly`, which ADR-0010 reserves for three groups they are not in.
     They are `UI_ONLY` in the parity test: not routes, with what an agent needs from
     them served by `GET /signals`, `GET /cash-position`, `GET /advice` and the features. */
  const { loadSpec, METHODS } = await import("@/api/spec");
  const ids = new Set<string>();
  for (const item of Object.values(loadSpec().paths)) for (const m of METHODS) { const id = item[m]?.operationId; if (id) ids.add(id); }
  for (const op of [getFrame, getSettings, getInsights, getOverview, getOnboarding]) {
    assert.equal(ids.has(op.operationName), false, op.operationName);
  }
  for (const served of ["getSignals", "getCashPosition", "getAdvice"]) assert.ok(ids.has(served), served);
});

test("A PROPERTY'S READING COMPUTES ONLY WHAT ITS TAB SHOWS (ADR-0030)", async () => {
  const { ctx } = await fresh();
  const { createProperty, getPropertyPage } = await import("@/services/property");
  const { id } = await createProperty(ctx, {
    input: { name: "Tab test", countryCode: "DE", purchasePrice: 300_000, contractDate: "2024-01-15" },
  });

  /* A tab that shows none of the detected suggestions is not handed them: the
     substring matching over the packs and the sweep for unclaimed payments are
     what each tab used to pay for on every render. */
  const loans = await getPropertyPage(ctx, { id, reading: "loans" });
  assert.equal(loans.property.id, id);
  assert.deepEqual([loans.proposals, loans.dismissed, loans.series, loans.unlinked], [[], [], [], []]);

  // No reading named is the whole page, which is what the API and scripts ask for.
  const all = await getPropertyPage(ctx, { id });
  assert.ok(Array.isArray(all.proposals) && Array.isArray(all.unlinked));
});

/* khipu-private#438 BEGIN */
test("THE FINANCIAL PROFILE PANEL CARRIES THE INFERRED TAKE-HOME, WITHHELD WITH A REASON ON AN EMPTY READER", async () => {
  const { ctx } = await fresh();
  const { inferredTakeHome } = expectPanel(await getSettings(ctx, { panel: "financial-profile" }), "financial-profile");
  assert.ok("withheld" in inferredTakeHome && inferredTakeHome.withheld.length > 0);
});
/* khipu-private#438 END */

test("THE RAIL'S STALE COUNT COMES THROUGH THE FRAME, from the function the Sources hero reads (#103)", async () => {
  const { scope, ctx } = await fresh();
  const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const open = async (institution: string | null, sourceKey: string, newest: string) => {
    const a = await scope.store.accounts.create({
      name: `${sourceKey}`, sourceKey, institution, kind: "checking", currency: "EUR",
    });
    await scope.store.transactions.create({
      accountId: a.id, date: newest, amount: -5, currency: "EUR", description: "coffee", externalId: `fr-${sourceKey}`,
    });
  };

  /* A reader with nothing has nothing stale: the slot is a number, not undefined. */
  assert.equal((await getFrame(ctx)).counts.stale, 0);

  await open("ing", `ing-${scope.userId}`, dayAgo(90));
  await open("ibkr", `ibkr-${scope.userId}`, dayAgo(1));
  /* AN ACCOUNT ADDED BY HAND IS NEVER STALE, however old its last row: no Route is
     late for it (`lib/source-freshness.ts`). */
  await open(null, `manual-${scope.userId}`, dayAgo(400));

  const { counts } = await getFrame(ctx);
  assert.equal(counts.stale, 1, "one Source is ninety days behind, one is current and one is by hand");

  /* AND THE PAGE'S HERO READS THE SAME ANSWER: the Sources page is fed by
     `getAccountsOverview`, so the rail and the hero cannot be asked different
     questions of the same accounts. */
  const page = await getAccountsOverview(ctx, undefined);
  assert.equal(page.freshness.stale.length, counts.stale);
  assert.deepEqual(page.freshness.headline.kind, "stale");
});
