import assert from "node:assert/strict";
import { test } from "node:test";
import { count, FORBIDDEN, heroOf, mockNavigation, pageContract, privacyContract, render, text, tiles } from "./render";

mockNavigation("/accounts");

const { Accounts } = await import("@/views/Accounts");
import type { AccountOverview } from "@/lib/accounts";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   What the Accounts route actually renders.

   IT IS A NEW ROUTE AND THIS IS WHY IT HAS TESTS ON ITS FIRST COMMIT. The same
   reading spent its whole life inside a Settings rail panel, where nothing in
   the suite could see it: the page-contract loop walks routes, and eight of the
   nine readings behind that rail were invisible to every length and structure
   check there was. A reading with an address is measured; this file is the unit
   half of that.

   THE FIXTURES ARE THE POINT, as in every file here. The empty state is a
   first-run database that nobody can arrange locally, and the account with no
   readable balance is a state the real data may or may not be in on any given
   day. Both are one line of props.

   COPY IS NOT PINNED SENTENCE BY SENTENCE, deliberately. khipu-private#103's testing
   decisions say it plainly: a test that pins a sentence makes rewording a
   failure, and rewording is the point of the work this route came out of. What
   is asserted is what a reader can observe — the figure is the count, a gap has
   a figure of its own, the empty state explains itself, and nothing that could
   do the table's job has gone missing.
--------------------------------------------------------------------------- */

const account = (over: Partial<AccountOverview> = {}): AccountOverview => ({
  id: "a1", name: "Main", kind: "cash", currency: "EUR",
  institution: "ing", institutionLabel: "ING", origin: "api",
  externalId: null, transactions: 120, lastActivity: "2026-08-01",
  balance: 1_200, baseBalance: 1_200, convertible: true, balanceAsOf: "2026-08-01",
  balanceSource: "reported", derivedFrom: null, balanceWithheld: null, positions: null,
  lastImport: null, lastImportFile: null, ownershipShare: null,
  ...over,
});

const currencies: CurrencyOption[] = [
  { code: "EUR", name: "Euro", convertible: true, inUse: true },
  { code: "XYZ", name: "Nowhere dollar", convertible: false, inUse: true },
];

const draw = (accounts: AccountOverview[]) =>
  render(<Accounts accounts={accounts} currencies={currencies} baseCurrency="EUR" />);

test("THE PAGE CONTRACT: populated and empty alike", () => {
  pageContract(draw([account()]), "/accounts");
  pageContract(draw([]), "/accounts, nothing recorded");
  assert.equal(count(draw([account()]), "h1"), 1);
});

test("no view renders NaN, Infinity or undefined", () => {
  assert.doesNotMatch(draw([account(), account({ id: "a2", balance: null, baseBalance: null })]), FORBIDDEN);
  assert.doesNotMatch(draw([]), FORBIDDEN);
});

test("THE FIGURE IS THE COUNT OF ACCOUNTS, NOT A TOTAL OF THEIR BALANCES", () => {
  /* A total here would be a second definition of net worth, computed from
     snapshots taken on different days in currencies that do not all convert. The
     count is complete and checkable; the assertion is that it is the count. */
  const accounts = [
    account(),
    account({ id: "a2", name: "Savings", balance: 4_000, baseBalance: 4_000 }),
    account({ id: "a3", name: "Broker", institution: "ibkr", institutionLabel: "Interactive Brokers" }),
  ];

  assert.equal(heroOf(draw(accounts))?.value, "3");
});

test("THE COUNT INCLUDES THE ACCOUNTS WHOSE BALANCE CANNOT BE READ", () => {
  /* The count is the one figure on this page that leaves nothing out, and it has
     to stay that way: dropping the unreadable ones from it would make the
     headline disagree with the number of rows in the table below. */
  const accounts = [
    account(),
    account({ id: "a2", name: "Wallet", institution: null, institutionLabel: "Added by hand",
      origin: "manual", balance: null, baseBalance: null, balanceAsOf: null, transactions: 0 }),
  ];

  assert.equal(heroOf(draw(accounts))?.value, "2");
});

test("AN ACCOUNT WHOSE BALANCE CANNOT BE READ IS A FIGURE, NOT A SILENT ZERO", () => {
  /* Two ways of having no balance, and they are not the same fact: nothing has
     been imported, or there is no rate for the currency. Both are excluded from
     "balance known", and the reader is told how many rather than being left to
     count dashes in a column. */
  const html = draw([
    account(),
    account({ id: "a2", name: "Wallet", institution: null, institutionLabel: "Added by hand",
      origin: "manual", balance: null, baseBalance: null, balanceAsOf: null, transactions: 0 }),
    account({ id: "a3", name: "Offshore", currency: "XYZ", convertible: false,
      balance: 900, baseBalance: null }),
  ]);

  const known = tiles(html).find((t) => /balance/i.test(t.label));
  assert.ok(known, "the gap between accounts and readable balances has no tile");
  assert.equal(known.value, "1 of 3");

  /* NAMED, AND IN THE TEXT. The table renders an account's name as the value of
     an input, so the callout is the only place the name is readable text — which
     is why it must not fold, and why this asserts the names rather than only the
     count. Grouped by reason, because the two absences are different facts. */
  const reader = text(html);
  assert.match(reader, /2 accounts have/);
  assert.match(reader, /Wallet/);
  assert.match(reader, /Offshore/);
  assert.match(reader, /XYZ/);
  assert.doesNotMatch(reader, /€0\b/);
});

test("one unreadable account is one account, not \"1 accounts\"", () => {
  const html = text(draw([
    account(),
    account({ id: "a2", name: "Wallet", balance: null, baseBalance: null, balanceAsOf: null }),
  ]));

  assert.match(html, /One account has/);
  assert.doesNotMatch(html, /1 accounts/);
});

test("with every balance readable the tile says so instead of going quiet", () => {
  /* Silence means "not checked" nowhere: a page that warns when something is
     missing and says nothing when nothing is makes those two states look
     identical. */
  const html = draw([account(), account({ id: "a2", name: "Savings" })]);
  const known = tiles(html).find((t) => /balance/i.test(t.label));

  assert.equal(known?.value, "2 of 2");
  assert.doesNotMatch(text(html), /no balance to read/);
});

test("THE EMPTY STATE SAYS WHAT AN ACCOUNT IS, RATHER THAN HEADING AN EMPTY TABLE", () => {
  const html = draw([]);

  /* No columns for nothing. Six headings over an empty body is a table claiming
     to show something. */
  assert.equal(count(html, "table"), 0);
  assert.match(text(html), /An account is/);
  /* The honest figure for a count of nothing is 0 — not a dash, and not a €0. */
  assert.equal(heroOf(html)?.value, "0");
});

test("EVERYTHING THE TABLE COULD DO UNDER SETTINGS IS STILL REACHABLE", () => {
  /* The acceptance criterion the move could quietly break. The controls belong
     to `AccountsTable`, so this asserts they arrived with it — including in the
     empty state, where a reader with no accounts is the one most likely to want
     to make one. */
  const populated = draw([account()]);

  assert.match(populated, /aria-label="Name of Main"/);
  assert.match(populated, /aria-label="Kind of Main"/);
  assert.match(populated, /aria-label="Currency of Main"/);
  assert.match(populated, /aria-label="Delete Main"/);
  assert.match(text(populated), /Add an account by hand/);
  assert.match(text(draw([])), /Add an account by hand/);
});

test("AN INVESTMENT ACCOUNT SAYS WHAT IT HOLDS, not only its cash", () => {
  /* A Kraken account that had spent its deposit on three coins read "€0", and
     the reader's first question was whether the sync had failed. The balance
     is cash and stays cash — net worth counts the positions as holdings — but
     the positions are stated beside it. */
  const html = draw([account({
    name: "Kraken EUR", kind: "brokerage", balance: 0.0005, baseBalance: 0.0005,
    positions: { count: 3, value: 1_873.85 },
  })]);
  assert.match(text(html), /in 3 positions/, "an account holding coins reads as empty");
  assert.match(text(html), /€1,874 in 3 positions/, "the value is not stated, or not in the app's own rounding");
});

test("and an account with none says nothing about positions", () => {
  assert.doesNotMatch(text(draw([account()])), /positions?\b/i);
});

test("A DATE IN THE TABLE IS WRITTEN IN THE READER'S FORMAT, not as the raw ISO string", () => {
  /* Last activity and the balance's date printed `2026-08-01` straight out of
     the database, and at a narrow width broke across two lines as "2026-" and
     "08-01". Every date is meant to go through `Dt`; the sweep that would have
     caught this is `@mutates` and does not run by default. `<time>` is what
     `Dt` renders, and what that sweep exempts. */
  const html = draw([account({ lastActivity: "2026-08-01", balanceAsOf: "2026-07-31" })]);
  assert.match(html, /<time dateTime="2026-08-01"/, "last activity is not rendered through Dt");
  assert.match(html, /<time dateTime="2026-07-31"/, "the balance date is not rendered through Dt");
});

test("AN ACCOUNT WITH HISTORY IS NEVER SAID TO HAVE HAD NOTHING IMPORTED", () => {
  /* "Nothing has been imported yet for … Trading 212 Invest" — over an account
     with 3,600 transactions and 11 positions. The rule was "no balance, so
     nothing imported", written when every account was a bank account. A
     broker whose key cannot read cash, a depot export with no balance column,
     and coins in custody all have data and no cash figure, and each needs to
     be told apart from an account that genuinely holds nothing yet. */
  const read = text(draw([
    account({ id: "e", name: "Fresh", transactions: 0, balance: null, baseBalance: null, balanceSource: null }),
    account({ id: "b", name: "Broker", kind: "brokerage", transactions: 3_645, balance: null, baseBalance: null,
      balanceSource: null, positions: { count: 11, value: 136_990 } }),
    account({ id: "c", name: "Card", kind: "credit", transactions: 456, balance: null, baseBalance: null, balanceSource: null }),
  ]));
  assert.match(read, /Nothing has been imported yet for Fresh\./);
  assert.doesNotMatch(read, /imported yet for[^.]*Broker/, "an account with 11 positions was called empty");
  assert.doesNotMatch(read, /imported yet for[^.]*Card/, "an account with 456 transactions was called empty");
  assert.match(read, /Broker holds positions/);
  assert.match(read, /Card has transactions/);
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/accounts", () => draw([account()])));

test("PRIVACY: the converted balance and the positions line blur their amounts too", (t) => {
  /* The two lines under a balance that the plain fixture does not draw: "≈ €…"
     on an account in another currency, and "+ €… in 3 positions". */
  privacyContract(t, "/accounts", () => draw([
    account({ currency: "XYZ", balance: 900, baseBalance: 810 }),
    account({ id: "a2", name: "Kraken EUR", kind: "brokerage", positions: { count: 3, value: 1_873.85 } }),
  ]));
});
