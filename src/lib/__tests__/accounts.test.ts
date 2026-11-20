import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { accountImpact, accountsOverview, originOf } from "@/lib/accounts";
import { ADAPTERS } from "@/lib/sources/registry";
import { isApiAdapter, isFileAdapter } from "@/lib/sources/types";

/* ---------------------------------------------------------------------------
   Where an account came from, and what it would cost to delete it.

   Origin is not a label — it decides what the UI offers and what it warns
   about. Get it wrong and the app tells someone a rename is permanent when the
   next sync will undo it, or that a deletion is recoverable when it is not.

   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. khipu-private#147 rewrote it off the SQLite query builder — `db.insert(...)`
   off `@/db` — for its users, accounts, transactions and balances, and off a
   raw `INSERT OR REPLACE INTO fx_rates` for the one test that needed a rate;
   `scripts/pg-pending.txt` listed it for exactly that reason. Not one
   assertion below changed; only where the rows come from.
--------------------------------------------------------------------------- */

const USER = "acc70000-1234-4234-8234-bbbbbbbbbbbb";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "accounts@example.invalid" });

test("origin distinguishes an API bank, a CSV bank and a hand-made account", () => {
  // bunq has an API adapter; ING is CSV-only. The difference decides whether a
  // rename here survives, so it is read from the adapter rather than guessed.
  assert.equal(originOf("bunq-123", "bunq"), "api");
  assert.equal(originOf("ing-DE00", "ing"), "csv");
  /* A PDF STATEMENT IS A FILE TOO, and this read `kind === "csv"` until `/accounts`
     started reporting "Updated by file" as a figure. `isFileAdapter` accepts `csv`
     and `pdf`; the narrower test would have labelled the first PDF Source's
     accounts "syncs — Updates automatically" while they only ever changed when
     somebody uploaded something. Asserted against the adapter's own kinds rather
     than a real pdf adapter, because there is not one yet — which is exactly why
     this was invisible. */
  for (const a of ADAPTERS.filter(isFileAdapter)) {
    assert.equal(originOf(`${a.id}-1`, a.id), "csv",
      `${a.id} is a file adapter (${a.kind}) and its accounts are not marked as arriving by file`);
  }
  for (const a of ADAPTERS.filter(isApiAdapter)) {
    assert.equal(originOf(`${a.id}-1`, a.id), "api", `${a.id} is an API source`);
  }
  assert.ok(ADAPTERS.filter(isFileAdapter).length > 1, "the loop above saw nothing");
  assert.equal(originOf("manual-wallet", null), "manual");

  // No source key at all is the app's own row, whatever else is set.
  assert.equal(originOf(null, null), "manual");

  /* An institution no adapter claims. This happens after an adapter is
     renamed or removed, and the honest answer is "nothing syncs this" — the
     dangerous answer would be "api", which promises an update that will never
     arrive and marks a permanent deletion as recoverable. */
  assert.equal(originOf("gone-1", "a-bank-we-dropped"), "manual");
});

test("a manual- prefix wins over any institution, so the app's own rows are never mistaken", () => {
  // Belt and braces: a hand-made account could in principle carry an
  // institution if one were ever set on it. The prefix decides.
  assert.equal(originOf("manual-wallet", "bunq"), "manual");
});

test("the overview reports history, staleness and provenance per account", async () => {
  const bank = (await scope.store.accounts.create({
    sourceKey: "ing-DE99", name: "Girokonto", institution: "ing", kind: "checking", currency: "EUR",
  })).id;
  const wallet = (await scope.store.accounts.create({
    sourceKey: "manual-wallet", name: "Wallet", kind: "cash", currency: "EUR",
  })).id;

  let n = 0;
  for (const date of ["2025-01-05", "2025-02-05", "2025-03-05"]) {
    await scope.store.transactions.create({
      accountId: bank, date, amount: -10, currency: "EUR",
      description: "x", externalId: `acc-${n++}`,
    });
  }
  await scope.store.balances.record({ accountId: bank, date: "2025-03-06", balance: 1234.5 });

  const all = (await accountsOverview(scope));
  const giro = all.find((a) => a.id === bank)!;
  assert.equal(giro.origin, "csv");
  assert.equal(giro.institutionLabel, "ING (DE)", "the adapter id leaked into the UI");
  assert.equal(giro.transactions, 3);
  assert.equal(giro.lastActivity, "2025-03-05", "staleness cannot be seen without this");
  assert.equal(giro.balance, 1234.5);

  const cash = all.find((a) => a.id === wallet)!;
  assert.equal(cash.origin, "manual");
  assert.equal(cash.transactions, 0);
  assert.equal(cash.lastActivity, null);
  assert.equal(cash.balance, null, "a balance was invented for an account with no snapshot");
});

test("impact counts everything a delete would cascade to, before it happens", async () => {
  const acct = (await scope.store.accounts.create({
    sourceKey: "manual-doomed", name: "Doomed", kind: "cash",
  })).id;

  await scope.store.transactions.create({
    accountId: acct, date: "2025-05-01", amount: -5, currency: "EUR",
    description: "y", externalId: "acc-doom-1",
  });
  await scope.store.balances.record({ accountId: acct, date: "2025-05-01", balance: 5 });

  const impact = (await accountImpact(scope, acct))!;
  assert.equal(impact.transactions, 1);
  assert.equal(impact.balances, 1);
  assert.equal(impact.origin, "manual");
});

test("impact for another user's account is indistinguishable from one that does not exist", async () => {
  const other = "acc79999-5678-4678-8678-cccccccccccc";
  const otherScope = scopeFor(other);
  await otherScope.store.users.ensure({ email: "otheracct@example.invalid" });
  const mine = (await scope.store.accounts.create({
    sourceKey: "manual-private", name: "Private", kind: "cash",
  })).id;

  assert.equal(await accountImpact(otherScope, mine), null,
    "one user could see how much history another user's account holds");
  assert.equal(await accountImpact(scope, "no-such-id"), null);
});

test("a missing balance is reported as missing, not as a missing rate", async () => {
  /* THE BUG: a dollar account that had never synced showed "no rate — left
     out of totals" in amber. The rate was fine; there was no balance. Telling
     someone the wrong reason sends them to fix the wrong thing. */
  /* The rate is inserted HERE rather than relied on. An earlier version
     assumed USD rates existed because another test file happens to add them,
     which made this pass or fail on file ordering — a test that depends on a
     sibling's side effects is a test that will eventually lie.

     khipu-private#147: `scope.shared.fx.record` REPLACES A RAW `INSERT OR REPLACE INTO
     fx_rates`, which was SQLite syntax and the one line in this file that
     could never have run on Postgres whatever else was migrated. */
  await scope.shared.fx.record([{ quote: "USD", date: "2025-01-01", rate: 1.08 }]);

  const acct = (await scope.store.accounts.create({
    sourceKey: "nb-usd", name: "Dollars", institution: "bunq", kind: "checking", currency: "USD",
  })).id;

  const row = (await accountsOverview(scope)).find((a) => a.id === acct)!;
  assert.equal(row.balance, null, "no snapshot, so no balance");
  assert.equal(row.baseBalance, null);
  /* The distinction the UI needs: convertible says a rate EXISTS, and it must
     stay true even when there is nothing to apply it to. */
  assert.equal(row.convertible, true,
    "a currency with rates was marked unconvertible because the account was empty");
});
