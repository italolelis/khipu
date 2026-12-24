import assert from "node:assert/strict";
import { test } from "node:test";
import { count, FORBIDDEN, heroOf, mockNavigation, pageContract, render, text, tiles } from "./render";

mockNavigation("/sources");

const { Sources } = await import("@/views/Sources");
const { freshnessAccount } = await import("@/lib/accounts");
const { sourceFreshness } = await import("@/lib/source-freshness");
import type { AccountOverview } from "@/lib/accounts";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   What the Sources route renders (#103, ADR-0038): every account, how it arrives
   and how fresh it is, with the page's one figure being the answer to "is my data
   current?".

   IT IS THE ACCOUNTS ROUTE, MOVED AND RE-LED. The table's controls (rename, kind,
   currency, delete, add by hand) came with it and are asserted to have arrived; what
   went is the balance column, because net worth is the one place a balance is drawn
   (a second table of balances is a second definition of the figure that can
   disagree with the first).

   THE FIXTURES ARE INVENTED AND `today` IS AN ARGUMENT. Staleness is a pure
   function of the accounts' latest days and a date; the view receives its result, so
   the hero, the rail's count and this page's rows cannot be asked different
   questions. A fixture is one line of props, and the "oldest" and "All current"
   heroes are two arrangements of the same rows.

   COPY IS NOT PINNED SENTENCE BY SENTENCE: what is asserted is what a reader can
   observe.
--------------------------------------------------------------------------- */

const TODAY = "2026-06-30";

const account = (over: Partial<AccountOverview> = {}): AccountOverview => ({
  id: "a1", name: "Main", kind: "cash", currency: "EUR",
  institution: "ing", institutionLabel: "ING", origin: "csv",
  externalId: null, transactions: 120, lastActivity: "2026-06-29",
  balance: 1_200, baseBalance: 1_200, convertible: true, balanceAsOf: "2026-06-29",
  balanceSource: "reported", derivedFrom: null, balanceWithheld: null, positions: null,
  lastImport: null, lastImportFile: null, ownershipShare: null,
  ...over,
});

const currencies: CurrencyOption[] = [
  { code: "EUR", name: "Euro", convertible: true, inUse: true },
];

const draw = (accounts: AccountOverview[], days = 14) =>
  render(<Sources
    accounts={accounts} currencies={currencies}
    freshness={sourceFreshness(accounts.map(freshnessAccount), TODAY, { sync: days, file: days })}
  />);

const bank = (over: Partial<AccountOverview> = {}) => account({
  id: "b1", name: "Giro", institution: "bunq", institutionLabel: "bunq", origin: "api", ...over,
});
const hand = (over: Partial<AccountOverview> = {}) => account({
  id: "h1", name: "Wallet", institution: null, institutionLabel: "Added by hand", origin: "manual",
  transactions: 0, lastActivity: null, balance: null, baseBalance: null, balanceAsOf: null, ...over,
});

test("THE PAGE CONTRACT: stale, current and empty alike", () => {
  pageContract(draw([account({ lastActivity: "2026-04-01" })]), "/sources, stale");
  pageContract(draw([account()]), "/sources, current");
  pageContract(draw([]), "/sources, nothing recorded");
  assert.equal(count(draw([account()]), "h1"), 1);
});

test("no view renders NaN, Infinity or undefined", () => {
  assert.doesNotMatch(draw([account(), hand(), bank({ lastActivity: null })]), FORBIDDEN);
  assert.doesNotMatch(draw([]), FORBIDDEN);
});

test("THE HERO'S FIGURE IS THE AGE, and the Source it is the age of is named in the label", () => {
  /* It read "bunq, 30 days" as one figure under the label "Oldest data": a name and
     a number set at display size with a comma between them, which is a list and not a
     figure, and which wrapped on a phone. The figure is what the page answers; the
     Source is what it is the figure OF, so it belongs to the label. */
  const html = draw([
    account({ lastActivity: "2026-06-29" }),
    bank({ lastActivity: "2026-05-31" }),
  ]);
  const hero = heroOf(html);
  assert.ok(hero && !hero.withheld);
  assert.equal(hero.value, "30 days");
  assert.doesNotMatch(hero.value, /bunq/);
  assert.match(text(html.match(/<h1[^>]*>[\s\S]*?<\/h1>/)?.[0] ?? ""), /^Oldest data.*bunq/);
  assert.doesNotMatch(hero.value, /All current/);
});

test("THE HERO SAYS \"All current\" WITH THE LATEST DAY WHEN NOTHING IS STALE, and no age", () => {
  const html = draw([account({ lastActivity: "2026-06-27" }), bank({ lastActivity: "2026-06-29" })]);
  const hero = heroOf(html);
  assert.equal(hero?.value, "All current");
  /* The latest day is the provenance line under the figure, through `Dt`, not a raw
     ISO string, so it follows the reader's chosen date format. */
  assert.match(html, /<time dateTime="2026-06-29"/);
  /* A PURE PROVENANCE LINE (a day, a count of where it came from) is the one kind of
     hero note that keeps the mono; a sentence or an amount never does (ADR-0039). */
  assert.match(html.match(/<[a-z]+[^>]*data-slot="hero-meta"[^>]*>/)?.[0] ?? "", /font-mono/);
  assert.doesNotMatch(text(html), /\d+ days?\b/, "an age is shown where nothing is stale");
});

test("THE HERO AND THE RAIL COUNT READ ONE FUNCTION, so the page cannot say \"All current\" over a stale Source", () => {
  const accounts = [account({ lastActivity: "2026-03-01" })];
  const freshness = sourceFreshness(accounts.map(freshnessAccount), TODAY, { sync: 14, file: 14 });
  assert.equal(freshness.stale.length, 1);
  assert.notEqual(heroOf(draw(accounts))?.value, "All current");
  /* And the threshold is an argument: the same rows under a longer one are current. */
  assert.equal(heroOf(draw(accounts, 365))?.value, "All current");
});

test("THE PROVENANCE LINE COUNTS ACCOUNTS AND INSTITUTIONS, and the ones added by hand apart", () => {
  const read = text(draw([
    account(), account({ id: "a2", name: "Savings" }), bank(), hand(),
  ]));
  assert.match(read, /4 accounts/);
  assert.match(read, /2 institutions/);
  assert.match(read, /1 added by hand/);
});

test("A READER WITH ONLY HAND-MADE ACCOUNTS IS NOT TOLD ABOUT AN OLDEST SOURCE THAT DOES NOT EXIST", () => {
  /* No Source, no Route, nothing that could be late: the figure is withheld with the
     reason, rather than "All current" over nothing or a made-up age. */
  const hero = heroOf(draw([hand()]));
  assert.ok(hero?.withheld);
  assert.ok(hero.reason.length > 0, "a withheld hero owes a reason");
  assert.equal(count(draw([hand()]), "h1"), 1);
});

test("A SOURCE THAT HAS DELIVERED NO DAY IS NAMED, because it has no age to report", () => {
  const read = text(draw([account(), bank({ lastActivity: null, transactions: 0 })]));
  assert.match(read, /bunq/);
  assert.match(read, /nothing imported yet|no days? yet|no data yet/i);
});

test("EVERY ROW SAYS HOW IT ARRIVES: file, sync or by hand", () => {
  const read = text(draw([account(), bank(), hand()]));
  assert.match(read, /\bfile\b/);
  assert.match(read, /\bsync\b/);
  assert.match(read, /\bby hand\b/);
});

test("THERE IS NO BALANCE COLUMN, and no amount of any kind", () => {
  /* Net worth is the one place a balance is drawn. The column, the converted line,
     the positions line and the derived-from note all went with it. */
  const html = draw([
    account({ positions: { count: 3, value: 1_873.85 } }),
    account({ id: "a2", name: "Offshore", currency: "XYZ", balance: 900, baseBalance: null }),
    account({ id: "a3", name: "Derived", balanceSource: "derived",
      derivedFrom: { rows: 626, from: "2024-01-02", across: "2 accounts" } }),
  ]);
  assert.doesNotMatch(html, />\s*Balance\s*</);
  assert.doesNotMatch(text(html), /[€$£]\s?\d/);
  assert.doesNotMatch(text(html), /positions?\b/i);
  assert.doesNotMatch(text(html), /summed from/);
  assert.doesNotMatch(text(html), /balance/i, "the word belongs to Net worth");
});

test("EACH SOURCE HEADS ITS ACCOUNTS WITH ITS NEWEST DAY, and a stale one says so", () => {
  const html = draw([
    account({ lastActivity: "2026-06-29" }),
    bank({ lastActivity: "2026-05-01" }),
  ]);
  const read = text(html);
  assert.match(read, /ING/);
  assert.match(read, /bunq/);
  assert.match(read, /stale/i);
  /* ONE stale Source, not two: the current one carries no warning of its own. */
  assert.equal((read.match(/stale, \d+ days? old/g) ?? []).length, 1);
});

test("A DATE IN THE TABLE IS WRITTEN IN THE READER'S FORMAT, not as the raw ISO string", () => {
  const html = draw([account({ lastActivity: "2026-06-29" })]);
  assert.match(html, /<time dateTime="2026-06-29"/, "the latest day is not rendered through Dt");
});

test("EVERYTHING THE TABLE COULD DO UNDER ACCOUNTS IS STILL REACHABLE", () => {
  /* The move must not quietly drop the controls: rename, kind, currency, delete, and
     the way to make an account by hand, including with no rows at all. */
  const populated = draw([account()]);
  assert.match(populated, /aria-label="Name of Main"/);
  assert.match(populated, /aria-label="Kind of Main"/);
  assert.match(populated, /aria-label="Currency of Main"/);
  assert.match(populated, /aria-label="Delete Main"/);
  assert.match(text(populated), /Add an account by hand/);
  assert.match(text(draw([])), /Add an account by hand/);
});

test("THE EMPTY STATE SAYS WHAT A SOURCE IS FOR and leads with a count of nothing, not a dash", () => {
  const html = draw([]);
  assert.equal(count(html, "table"), 0);
  assert.equal(heroOf(html)?.value, "0");
  assert.match(text(html), /Bring a statement in/);
});

test("IMPORT AND CONNECTIONS ARE TABS NOW, so the page has no sentence of its own pointing at them (#116)", () => {
  /* The strip is the section's layout's and is asserted on the navigation table
     (`section-tabs.test.ts`); what this view owes is that it no longer repeats the
     strip under a populated table, and that an EMPTY one still says where to go, at
     the routes the tabs live at and never the old ones. */
  const populated = draw([account()]);
  assert.doesNotMatch(populated, /href="\/import"|href="\/settings"/);
  const empty = draw([]);
  assert.match(empty, /href="\/sources\/import"/);
  assert.match(empty, /href="\/sources\/connections"/);
  assert.doesNotMatch(empty, /href="\/import"|href="\/settings"/);
});

test("THE STAT ROW COUNTS ACCOUNTS BY HOW THEY ARRIVE, at most four tiles", () => {
  const t = tiles(draw([account(), account({ id: "a2" }), bank(), hand()]));
  assert.ok(t.length >= 1 && t.length <= 4);
  const file = t.find((x) => /file/i.test(x.label));
  assert.equal(file?.value, "2");
});
