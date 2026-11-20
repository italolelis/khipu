import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { derivedBalances } from "@/lib/balances";
import { ADAPTERS } from "@/lib/sources/registry";
import type { NewAccount } from "@/domain/store";

/* ---------------------------------------------------------------------------
   A balance nobody reported, worked out from the rows.

   SOME ACCOUNTS IN A REAL DATABASE HAVE NO BALANCE AT ALL, and one of them
   can hold thousands of euros of cash. Trade Republic's Transaction Export carries no
   balance column, so the adapter declines to emit one — which is honest, and
   costs more than it buys: `queries.ts` reads a missing snapshot as `0`, so the
   account contributes nothing to net worth while looking like an account with
   nothing in it.

   THE FIGURE IS A SUM OF THE ROWS, AND THE ROWS ARE ALREADY THERE. Summed over
   both Trade Republic accounts (cash and depot) it comes to the figure
   issue 114 derives by hand from the export's own rows as `Σ(amount) + Σ(fee) + Σ(tax)`. The two routes differ,
   which is what makes it a check: the hand version sums three columns of the file,
   this sums what the adapter stored with fee and tax already folded in.

   IT IS SUMMED FROM THE STORE AND NEVER FROM THE FILE, which is the whole
   reason this is possible at all. khipu-private#114 assumed a derived balance needed a way to
   tell a full export from a partial one, and nobody has built one; khipu-private#83 had the
   same problem for positions and answered it by rebuilding from stored history
   instead — "the rebuild sees the widest history there has ever been" — so a
   partial export can only ever ADD to the set being summed. Same argument, same
   place.

   WHAT MAKES IT SAFE IS KNOWING WHEN NOT TO. Deriving from the store removes the
   file's window and not the store's: a history that itself starts mid-life sums
   to the movement over that window and omits whatever was carried into it. khipu-private#114
   is explicit that replacing a visibly missing figure with a confidently wrong
   one is strictly worse. So the refusals are the substance of this file, and
   every test below asserting that NOTHING is derived is a test about that.

   THE DISCRIMINATOR IS A CASH ACCOUNT CANNOT BE OVERDRAWN, so a ledger reaching
   the opening has a running balance that never goes below zero. Measured on a
   real broker-cash history, the minimum running balance by day is exactly zero
   over the full history, which IS the opening, and negative for the same rows
   from a later start. Both partial windows are refused.

   IT REPLACED A WEAKER TEST AND THAT IS RECORDED RATHER THAN TIDIED AWAY. The
   first version asked only whether the earliest day was a net inflow, which
   sounds like the same idea and passed all three of those histories: any partial
   window landing on a deposit got a figure. The test named "…AND A DIP LATER IN
   THE HISTORY" is that case, and it is the one the old guard could not see.

   AMEX IS REFUSED ONE STEP EARLIER, for a structural reason rather than a data
   one: a card is overdrawn by design, so this test would refuse every card for
   ever while appearing to say something about its history.

   A SCOPE PER SCENARIO, because "one institution, one cash pot" is a rule this
   module enforces rather than an assumption it makes — so a fixture cannot give
   one user four Trade Republic current accounts without testing the wrong thing.

   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. khipu-private#147 rewrote `freshScope` off the SQLite query builder; `account`
   and `move` are async now because `scope.store` is async everywhere, on both
   adapters — so every call site below awaits them, where the version this
   replaced fired the insert and moved on because `better-sqlite3` is
   synchronous. `scripts/pg-pending.txt` listed this file for exactly the old
   shape.
--------------------------------------------------------------------------- */

let seq = 0;

/** A reader of their own, so each scenario owns its institutions. */
async function freshScope() {
  const id = `bal7${String(seq++).padStart(4, "0")}-1234-4234-8234-cccccccccccc`;
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email: `${id}@example.invalid` });

  const account = async (over: Partial<NewAccount>) =>
    (await scope.store.accounts.create({
      sourceKey: `k-${seq++}`, name: `acct-${seq}`,
      kind: "checking", currency: "EUR", ...over,
    })).id;

  const move = (accountId: string, date: string, amount: number) =>
    scope.store.transactions.create({
      accountId, date, amount, currency: "EUR",
      description: "x", externalId: `bal-${seq++}`,
    });

  return { userId: id, scope, account, move };
}

test("THE ADAPTERS AGREE WITH THIS FILE ABOUT WHO DERIVES", () => {
  /* Read off the registry rather than assumed, because every test below is about
     one of these three answers and a fixture cannot choose them: the capability
     is the adapter's statement about what its own export MEANS.

     ASSERTED FIRST, so the suite cannot pass by finding nothing — the
     `figure-audit` lesson, which `design-system.test.ts` records as "a grep over
     nothing passes forever". */
  const by = (id: string) => ADAPTERS.find((a) => a.id === id)?.capabilities.balances;

  assert.equal(by("traderepublic"), "derives",
    "the export has no balance column and its rows are a complete ledger of one cash pot");
  assert.equal(by("amex"), "derives",
    "a card statement is a ledger of its period too — what refuses Amex is the "
    + "account KIND, one level down, and the two facts are worth keeping apart");
  assert.equal(by("bunq"), "reports", "bunq's API states a balance, which always wins");
  assert.equal(by("ing"), "reports");
  assert.equal(by("bunq-crypto"), false, "a custody export has no cash in it to sum");
});

test("A SOURCE THAT DERIVES GETS THE SUM OF EVERY ROW IT HAS, ACROSS ITS ACCOUNTS", async () => {
  /* SPANNING BOTH ACCOUNTS IS THE WHOLE POINT. The cash/depot split is Khipu's,
     not Trade Republic's: `traderepublic.ts` routes `category = TRADING` to the
     depot, so the cash account never sees a purchase outflow and its own rows sum
     to +62,456.55 — which, as khipu-private#114 puts it, "is not a balance of anything". One
     institution, one cash pot, one figure. */
  const { scope, account, move } = await freshScope();
  const cash = await account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });
  const depot = await account({ sourceKey: "traderepublic-depot", institution: "traderepublic", kind: "brokerage" });

  await move(cash, "2020-02-27", 200);      // the opening deposit
  await move(cash, "2020-03-03", 350);
  await move(depot, "2020-03-03", -311.68); // a buy, booked against the depot
  await move(cash, "2021-01-04", -40);

  const got = (await derivedBalances(scope));
  const it = got.get(cash);

  assert.ok(it, "the cash account got no derived balance");
  /* 200 + 350 − 311.68 − 40. The depot's −311.68 IS in there, which is the point:
     the message used to say it had been "left out", so a failure would have sent
     the reader hunting for the opposite defect. */
  assert.equal(it.balance, 198.32,
    "the depot's trade leg is missing from the cash figure, or something else is");
  assert.equal(it.date, "2021-01-04", "dated to something other than the newest row it summed");
  assert.equal(it.from, "2020-02-27");
  assert.equal(it.rows, 4, "the row count is what lets a reader judge the figure");

  /* AND THE DEPOT GETS NOTHING, because it holds securities. A brokerage
     account's worth is its positions, which Portfolio reports; a cash balance of
     0 on it would be a claim rather than an absence, and `queries.ts` already
     turns a missing snapshot into a 0 without anybody asking. */
  assert.equal(got.get(depot), undefined, "the depot was given a cash balance");
});

test("A HISTORY THAT CANNOT BE A LEDGER FROM AN EMPTY ACCOUNT DERIVES NOTHING", async () => {
  /* THE REFUSAL THAT MATTERS. Summing a window that starts mid-life gives the
     MOVEMENT over that window and omits everything carried into it — a figure that
     looks like a balance, reads like a balance, and is wrong by whatever the
     opening balance was.

     A CASH ACCOUNT CANNOT BE OVERDRAWN, so a ledger that reaches the opening has a
     running balance that never goes below zero. This one spends 40 before anything
     funds it, which is only possible if the rows begin after money was already
     there. See `reachesTheOpening`. */
  const { scope, account, move } = await freshScope();
  const cash = await account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });

  await move(cash, "2024-03-01", -40);
  await move(cash, "2024-04-01", 500);

  assert.equal((await derivedBalances(scope)).get(cash), undefined,
    "a balance was derived from a history that starts mid-life");
});

test("…AND A DIP LATER IN THE HISTORY REFUSES IT TOO, which the old test could not", async () => {
  /* THE REGRESSION THIS GUARD REPLACED. The precondition used to be "the earliest
     day is a net inflow", and this history passes that: it opens on +500. It is
     still a window — spend 900 against a 500 opening and the account was
     funded before these rows begin — and the old test derived a figure from it.

     A broker cash history can show different minimum running balances by day
     depending on where the window opens: 0.00 over the full history, a small
     negative from a mid-life start, a larger one from a later start. The old
     test passed all three. */
  const { scope, account, move } = await freshScope();
  const cash = await account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });

  await move(cash, "2024-01-01", 500);     // opens with money arriving
  await move(cash, "2024-06-01", -900);    // spends more than has ever arrived
  await move(cash, "2024-07-01", 800);

  assert.equal((await derivedBalances(scope)).get(cash), undefined,
    "a mid-life window whose FIRST day was an inflow still derived a balance");
});

test("…and a true zero balance is not mistaken for an overdraft", async () => {
  /* A full history's minimum running balance can be EXACTLY
     zero — the account was funded, spent to nothing, and funded again. Hundreds of
     floating-point additions arrive at −0.0000000001 often enough that a `< 0`
     test would refuse the honest case, which is the one direction of failure
     nobody would think to look for. */
  const { scope, account, move } = await freshScope();
  const cash = await account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });

  await move(cash, "2024-01-01", 0.1);
  await move(cash, "2024-01-02", 0.2);
  await move(cash, "2024-01-03", -0.3);    // 0.1 + 0.2 − 0.3 is not 0 in binary
  await move(cash, "2024-02-01", 50);

  assert.equal((await derivedBalances(scope)).get(cash)?.balance, 50,
    "a balance that touched zero was read as an overdraft and refused");
});

test("…and the earliest DAY is weighed, because a row has no time on it", async () => {
  /* A transaction carries a date and no time, so rows sharing a date have no order
     to read. The running balance is therefore run over DAILY nets: "which row came
     first" would be whichever the query returned, and a same-day spend-then-fund
     would refuse or pass depending on an index. */
  const a = await freshScope();
  const ok = await a.account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });
  await a.move(ok, "2022-01-10", 500);
  await a.move(ok, "2022-01-10", -30);        // funded and spent the same day: net positive
  assert.equal((await derivedBalances(a.scope)).get(ok)?.balance, 470);

  const b = await freshScope();
  const bad = await b.account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });
  await b.move(bad, "2022-01-10", 20);
  await b.move(bad, "2022-01-10", -300);      // net negative on day one: it started mid-life
  assert.equal((await derivedBalances(b.scope)).get(bad), undefined);
});

test("A SOURCE SETTLING IN TWO CURRENCIES IS NOT SUMMED", async () => {
  /* `SUM(amount)` is currency-blind and both readers stamp the result with the
     account's own currency, so this would present dollars added to euros as a
     balance — the bug `sumInBase` exists to have fixed once, which overstated net
     worth by about 12% with nothing on screen to suggest it.

     Latent on this database, and asserted anyway: the schema stores a currency per
     ROW and the Trade Republic adapter reads it from the file, so the refusal has
     to be in place before a source that mixes them arrives rather than after. */
  const { scope, account, move } = await freshScope();
  const cash = await account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });
  await move(cash, "2024-01-01", 500);

  await scope.store.transactions.create({
    accountId: cash, date: "2024-02-01", amount: 100,
    currency: "USD", description: "x", externalId: `bal-usd-${seq++}`,
  });

  assert.equal((await derivedBalances(scope)).get(cash), undefined,
    "dollars were added to euros and presented as a balance");
});

test("A CREDIT CARD IS NOT SUMMED, and the reason is structural rather than data", async () => {
  /* A card opens on a PURCHASE, not a deposit — it is funded by the issuer's
     credit line — so the funding test above cannot speak for one and there is no
     cheap substitute. Amex is the live case and it keeps its dash: 394 rows
     starting at a €2.33 purchase on 2026-01-02, on a card years older than the
     earliest statement anybody exported.

     THE ADAPTER STILL SAYS `derives`, AND THAT IS NOT A CONTRADICTION. The
     capability describes what the export MEANS, exactly as `holdings: "derives"`
     does, and leaves what to do with it one level down. What refuses here is the
     account kind, so the day Amex hands over a current account it will derive. */
  const { scope, account, move } = await freshScope();
  const card = await account({ sourceKey: "amex-12345", institution: "amex", kind: "credit" });

  await move(card, "2025-01-01", 300);
  await move(card, "2025-06-02", -120);

  assert.equal((await derivedBalances(scope)).get(card), undefined,
    "a card's outstanding balance was summed out of an arbitrary window of statements");
});

test("A SOURCE THAT REPORTS ITS OWN BALANCE IS NEVER SECOND-GUESSED", async () => {
  /* Not "reported wins where both exist" — nothing is computed for it at all. The
     bank's figure is what you can reconcile against, and a derived one beside it
     would be a second definition of the same number that disagrees the moment one
     row is missing. */
  const { scope, account, move } = await freshScope();
  /* A SYNTHETIC SOURCE KEY, matching `accounts.test.ts`'s `bunq-123`. The first
     version used a real bunq monetary-account id off a real database, which
     the pre-push secret scan reads as a `generic-api-key` — and it was right to
     object even though the id is not a credential: a test fixture is the wrong
     place for somebody's account number, and `ing-DE99` beside it is how the rest
     of this suite already says so. */
  const bunq = await account({ sourceKey: "bunq-123", institution: "bunq", kind: "checking" });
  await move(bunq, "2019-01-01", 1000);
  await move(bunq, "2019-02-01", -250);

  assert.equal((await derivedBalances(scope)).get(bunq), undefined,
    "a balance was derived for a source that reports one");
});

test("A SOURCE WITH NO ONE CASH ACCOUNT DERIVES NOTHING, rather than picking one", async () => {
  /* Two refusals, one rule. The sum spans the source because the split into cash
     and depot is Khipu's — so it is only attributable when there is exactly one
     place for it to go. None, and there is nowhere honest to put it; two, and
     either would be the whole institution's cash under one of its pots.

     Guarded because the alternative fails quietly: "the first cash account we
     found" is the shape of bug that survives for a year. */
  const none = await freshScope();
  const depot = await none.account({ sourceKey: "traderepublic-depot", institution: "traderepublic", kind: "brokerage" });
  await none.move(depot, "2020-01-01", 500);
  assert.equal((await derivedBalances(none.scope)).get(depot), undefined,
    "a cash figure was attributed to a brokerage account");

  const two = await freshScope();
  const one = await two.account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });
  const other = await two.account({ sourceKey: "traderepublic-cash-2", institution: "traderepublic", kind: "savings" });
  await two.move(one, "2020-01-01", 500);
  await two.move(other, "2020-02-01", 300);
  assert.equal((await derivedBalances(two.scope)).size, 0,
    "the whole institution's cash was filed under one of its two cash accounts");
});

test("a hand-made account is nobody's to derive", async () => {
  /* No institution, so no adapter, so no statement about what its rows mean. A
     hand-kept account's balance is the reader's to type, and `manual` origin is
     already the app's word for that. */
  const { scope, account, move } = await freshScope();
  const wallet = await account({ sourceKey: "manual-wallet", institution: null, kind: "cash" });
  await move(wallet, "2024-01-01", 60);

  assert.equal((await derivedBalances(scope)).get(wallet), undefined);
});

test("an account with no rows at all derives nothing, rather than zero", async () => {
  /* The bunq crypto account is this case on the real database: a custody account
     with 0 transactions. A sum over nothing is 0 in arithmetic and a claim on
     screen — "we looked and it came to nothing" — which is the confident zero
     this codebase refuses everywhere else. */
  const { scope, account } = await freshScope();
  const empty = await account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });

  assert.equal((await derivedBalances(scope)).get(empty), undefined);
});

test("ONE READER'S DERIVED BALANCE IS INVISIBLE TO ANOTHER", async () => {
  /* Every query in this module is scoped, and a sum is the shape of thing that
     silently spans users when a `where` is forgotten — see `isolation.test.ts`,
     which exists because that happened. */
  const mine = await freshScope();
  const theirs = await freshScope();

  const a = await mine.account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });
  await mine.move(a, "2020-01-01", 100);

  const b = await theirs.account({ sourceKey: "traderepublic-cash", institution: "traderepublic", kind: "checking" });
  await theirs.move(b, "2020-01-01", 9_999);

  const got = (await derivedBalances(mine.scope));
  assert.equal(got.get(a)?.balance, 100, "another reader's rows reached this figure");
  assert.equal(got.get(b), undefined, "another reader's account is in this map");

  assert.equal((await derivedBalances(theirs.scope)).get(b)?.balance, 9_999);
});
