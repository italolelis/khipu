import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor, type Scope } from "@/lib/scope";
import { onboarding } from "@/lib/onboarding";
import type { Onboarding } from "@/lib/onboarding";
import { setSplits } from "@/db/allocations";
import { saveProfile } from "@/lib/profile";

/* ---------------------------------------------------------------------------
   Getting started, derived rather than remembered.

   The property worth testing is not "does it list four steps". It is that the
   list TRACKS THE DATA — completes itself when the work is done, and comes
   back when the data goes. A stored flag would pass a snapshot test and fail
   both of those.

   EVERY FIXTURE BELOW GOES THROUGH `scope.store` NOW, AND `onboarding.ts`
   ITSELF ALREADY DID — it reads `scope.store.reports.counts()`,
   `.connections.list()`, `.imports.list()` and two more, so the only thing
   keeping this file on `scripts/pg-pending.txt` was ITS OWN fixtures: minting
   the user, the account, the category, the statement and the transaction each
   test builds before asking `onboarding()` what it sees. Not one assertion
   below changed — the same steps are read back the same way, through the same
   function under test.

   ONE TEST WAS REMOVED RATHER THAN MIGRATED, AND THE ARGUMENT IS WORTH HAVING
   IN FULL. "DELETING THE IMPORT RECORD BRINGS THE STEP BACK" deleted an
   `imports` row with a raw statement and asserted the step went undone.
   `ImportWrites` has `record` and `list` and deliberately nothing else —
   "Append-only: a run that happened cannot un-happen" — so there is no port
   method for it, and khipu-private#149 will not add one: `src/domain/store.ts` warns against
   a method whose only caller is a test, and this one would also contradict the
   interface's stated design in the same repository.

   WHAT IT CLAIMED IS STILL CLAIMED, which is why removing it is not a hole.
   The property is that a step has no stored flag and is derived from the record
   each time it is asked — and the twin above it makes exactly that claim with a
   deletion the app really performs (`transactions.remove`, which is a button in
   the UI), while "importing a statement completes only the importer's own step"
   shows a reader with no `imports` row reporting the step undone. Between them
   the derivation is asserted, over a state the app can actually reach. The
   removed test asserted it over a state it cannot: an import row disappearing
   is not something this application can do, so the test was checking the
   behaviour of a database somebody had edited by hand.
--------------------------------------------------------------------------- */

let seq = 0;
async function freshUser(): Promise<Scope> {
  const id = `0b0a0000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
  const sc = scopeFor(id);
  await sc.store.users.ensure({ email: `onb${seq}@example.invalid` });
  return sc;
}

async function account(sc: Scope): Promise<string> {
  return (await sc.store.accounts.create({
    sourceKey: `onb-${sc.userId}`, name: "Giro", institution: "ing", kind: "checking",
  })).id;
}

async function category(sc: Scope, name: string, bucket = "variable"): Promise<string> {
  return (await sc.store.categories.create({
    name, slug: `${name}-${sc.userId.slice(-4)}`, bucket, sortOrder: 1,
  })).id;
}

let imp = 0;
/** An Import of a Statement: an audit row that names the file it came from. */
async function statement(sc: Scope, fileName = `export-${imp++}.csv`): Promise<number> {
  return (await sc.store.imports.record({ source: "ing", fileName, rowsInserted: 12 })).id;
}

/** The same audit row an unattended fetch writes: no file, because there was none. */
async function syncRun(sc: Scope): Promise<number> {
  return (await sc.store.imports.record({ source: "bunq", rowsInserted: 12 })).id;
}

let tx = 0;
async function spend(
  sc: Scope, accountId: string, categoryId: string | null, amount = -50,
): Promise<number> {
  return (await sc.store.transactions.create({
    accountId, date: "2025-05-01", amount, currency: "EUR",
    description: "shop", externalId: `onb-tx-${tx++}`, categoryId,
  })).id;
}

test("an empty database says so, and step one is the only one that matters", async () => {
  const sc = await freshUser();
  const o = (await onboarding(sc));
  assert.equal(o.empty, true);
  assert.equal(o.done, 0);
  assert.equal(o.steps[0]!.id, "connect");
  assert.equal(o.steps[0]!.done, false);
  // Ordered by dependency: budgeting before any spending exists is nonsense.
  // Import sits with connect and fetch because it is the other path to the same
  // precondition, and ahead of every step that reads transactions.
  assert.deepEqual(o.steps.map((x) => x.id),
    ["connect", "fetch", "import", "streams", "categorise", "people", "income", "budget"]);
});

test("importing transactions completes step one by itself", async () => {
  const sc = await freshUser();
  const acct = await account(sc);
  await spend(sc, acct, null);

  const o = (await onboarding(sc));
  assert.equal(o.empty, false, "transactions exist but the app still says it is empty");
  assert.equal(o.steps.find((x) => x.id === "fetch")!.done, true);
  assert.match(o.steps.find((x) => x.id === "fetch")!.detail ?? "", /1 transaction/);
});

test("DELETING THE DATA BRINGS THE STEP BACK", async () => {
  /* The reason there is no completion flag. A flag set on first import keeps
     claiming the work is done after the data is gone — which happened here for
     real, when a database was emptied and every screen carried on as though
     the history were still there. */
  const sc = await freshUser();
  const acct = await account(sc);
  const id = await spend(sc, acct, null);
  /* THE READ IS NOT A DEFAULT ARGUMENT ANY MORE. It was
     `(o = onboarding(sc)) => …`, and an await cannot appear in a parameter
     initializer — so the fresh read is taken inside the body and the caller
     that already has one passes it. */
  const fetchStep = async (o?: Onboarding) =>
    (o ?? await onboarding(sc)).steps.find((x) => x.id === "fetch")!;
  assert.equal((await fetchStep()).done, true);

  await sc.store.transactions.remove(id);
  const after = (await onboarding(sc));
  assert.equal((await fetchStep(after)).done, false,
    "the step stayed done after its data was deleted");
  assert.equal(after.empty, true);
});

test("categorising is judged by share, not perfection", async () => {
  /* Insisting on zero uncategorised would leave the step permanently open —
     there is always one stray row — and a checklist that can never finish is
     one people stop reading. */
  const sc = await freshUser();
  const acct = await account(sc);
  const cat = await category(sc, "Shopping");

  for (let i = 0; i < 19; i++) await spend(sc, acct, cat);
  await spend(sc, acct, null);   // one stray, 5%

  const o = (await onboarding(sc));
  assert.equal(o.steps.find((x) => x.id === "categorise")!.done, true,
    "a single stray row blocked the step for ever");
  assert.match(o.steps.find((x) => x.id === "categorise")!.detail ?? "", /1 of 20/);
});

test("a half-categorised account does NOT count as done", async () => {
  const sc = await freshUser();
  const acct = await account(sc);
  const cat = await category(sc, "Shopping");
  for (let i = 0; i < 5; i++) await spend(sc, acct, cat);
  for (let i = 0; i < 5; i++) await spend(sc, acct, null);

  assert.equal((await onboarding(sc)).steps.find((x) => x.id === "categorise")!.done, false);
});

test("a split payment is not counted as uncategorised work", async () => {
  /* A split parent's own category is deliberately null — the parts carry the
     categories. Counting parents would nag for ever about work already done. */
  const sc = await freshUser();
  const acct = await account(sc);
  const a = await category(sc, "One");
  const b = await category(sc, "Two");

  const id = await spend(sc, acct, null, -100);
  await setSplits(sc, id, [
    { categoryId: a, amount: -60 },
    { categoryId: b, amount: -40 },
  ]);

  const step = (await onboarding(sc)).steps.find((x) => x.id === "categorise")!;
  assert.equal(step.done, true, "a fully split payment was reported as uncategorised");
});

test("stating an income completes its step; inferring one does not", async () => {
  const sc = await freshUser();
  const acct = await account(sc);
  await spend(sc, acct, null);

  assert.equal((await onboarding(sc)).steps.find((x) => x.id === "income")!.done, false);
  (await saveProfile(sc, { preferences: { netMonthlyIncome: 4000 } }));
  assert.equal((await onboarding(sc)).steps.find((x) => x.id === "income")!.done, true);
});

test("one user's progress is not another's", async () => {
  const a = await freshUser();
  const b = await freshUser();
  const acct = await account(a);
  await spend(a, acct, null);

  assert.equal((await onboarding(a)).empty, false);
  assert.equal((await onboarding(b)).empty, true, "one user's import completed another user's checklist");
});

test("CONNECTING AND FETCHING ARE SEPARATE, so a connected source reads as progress", async () => {
  /* THE BUG THIS CATCHES, reported from the live app: three working
     connections and the checklist said nothing had been started, because the
     step was keyed on transactions existing. Connecting is real progress and
     saying otherwise reads as though the app has not noticed what you did. */
  const sc = await freshUser();
  await sc.store.connections.save("bunq", { secret: "x", status: "connected" });

  const o = (await onboarding(sc));
  const connect = o.steps.find((x) => x.id === "connect")!;
  const fetch = o.steps.find((x) => x.id === "fetch")!;

  assert.equal(connect.done, true, "a connected source was not counted as connected");
  assert.equal(fetch.done, false, "nothing was fetched, so this cannot be done");

  /* And the offered action must RUN the sync, not link back to the settings
     page they just came from. That link was the actual complaint. */
  assert.equal(fetch.action, "sync");
  assert.equal(fetch.href, undefined, "still sending the reader off to find the button");
  assert.match(fetch.detail ?? "", /nothing fetched/);
});

test("with no connections at all, fetching offers NOTHING rather than the step below it", async () => {
  const sc = await freshUser();
  const steps = (await onboarding(sc)).steps;
  const fetch = steps.find((x) => x.id === "fetch")!;
  const importStep = steps.find((x) => x.id === "import")!;

  /* Nothing to sync, so a Sync button would be a button that does nothing. The
     honest next move is a statement file — and that is now a STEP, immediately
     below this one, with the title and destination this fallback had. Two adjacent
     steps proposing the identical action in the identical words is worse than one
     step that admits it has nothing to offer yet.

     ASSERTED AGAINST ITS NEIGHBOUR rather than against a literal, because the
     defect is a duplication: pinning `href: undefined` would go on passing if the
     import step's own destination changed out from under it. */
  assert.equal(fetch.action, undefined, "a Sync button was offered with nothing to sync");
  assert.equal(fetch.href, undefined,
    "the fetch step still points somewhere, which duplicates the step below it");
  assert.notEqual(fetch.cta, importStep.cta,
    "two adjacent steps offer the reader the same words");
  assert.equal(importStep.href, "/sources/import", "the step that DOES mean it lost its destination");
});

test("an account with no connection still counts as connected", async () => {
  // A CSV-only bank never creates a connection row, but importing one plainly
  // means the first step is done.
  const sc = await freshUser();
  await account(sc);
  assert.equal((await onboarding(sc)).steps.find((x) => x.id === "connect")!.done, true);
});

test("A READER WITH NOTHING IS OFFERED IMPORT, AND IT LEADS TO THE IMPORT ROUTE", async () => {
  /* THE GAP THIS CLOSES. The checklist told every new reader to connect a
     Source. Most of the institutions Khipu reads have no API, so for most
     readers there was nothing to connect and the only way in — a Statement they
     export themselves — was named nowhere on the app's first screen. */
  const sc = await freshUser();
  const step = (await onboarding(sc)).steps.find((x) => x.id === "import")!;

  assert.equal(step.done, false);
  assert.equal(step.href, "/sources/import");
  assert.equal(step.action, undefined, "there is no button that can import a file for you");
  // The reason, not an instruction — the convention the whole list follows.
  assert.doesNotMatch(step.why, /^(Go|Click|Open|Upload|Import|Press)\b/);
});

test("importing a statement completes the step, and nothing else does", async () => {
  const sc = await freshUser();
  const importStep = async (scope = sc) =>
    (await onboarding(scope)).steps.find((x) => x.id === "import")!;
  assert.equal((await importStep()).done, false);

  /* AN UNATTENDED FETCH IS NOT A STATEMENT. Both write the same audit row, and
     counting every row in `imports` would tell a reader who has only ever
     pressed Sync that they had imported a file they never had. */
  await syncRun(sc);
  assert.equal((await importStep()).done, false, "a sync was counted as an imported statement");
  assert.equal((await importStep()).detail, undefined);

  await statement(sc);
  assert.equal((await importStep()).done, true);
  assert.match((await importStep()).detail ?? "", /1 statement imported/);

  await statement(sc);
  assert.match((await importStep()).detail ?? "", /2 statements imported/);
});

test("importing a statement completes only the importer's own step", async () => {
  /* AND THIS IS ALSO WHERE THE DERIVATION IS ASSERTED, since khipu-private#149 removed the
     test that made the same claim by deleting an `imports` row — see the header
     for why that state is unreachable and the method to reach it will not be
     added. A reader with no import record reports the step undone, which is the
     property: there is no stored flag, so the step is whatever the records say
     at the moment it is asked. */
  const a = await freshUser();
  const b = await freshUser();
  await statement(a);

  assert.equal((await onboarding(a)).steps.find((x) => x.id === "import")!.done, true);
  assert.equal((await onboarding(b)).steps.find((x) => x.id === "import")!.done, false,
    "one reader's statement completed another reader's step");
});

test("CONNECTING IS ABOUT CONNECTIONS ONLY, and says where they are kept", async () => {
  /* The step used to offer both ways in — "or pick a file to upload" — behind
     one link to the Sources panel, which is where both lived. Upload has left
     for its own route, so a step still offering it would send the readers who
     acted on it to a panel that no longer does it. */
  const sc = await freshUser();
  const connect = (await onboarding(sc)).steps.find((x) => x.id === "connect")!;

  assert.equal(connect.href, "/sources/connections");
  assert.doesNotMatch(connect.title, /upload|file|statement/i);
});

test("the existing steps still mean what they meant", async () => {
  /* khipu-private#110 is an INSERTION. Import is a sixth step; it does not take over a
     neighbour's job, so every other step's completion rule has to be
     untouched — and the cheap way to say that is to complete them one at a
     time and watch only the intended step move. */
  const sc = await freshUser();
  const ids = async () => (await onboarding(sc)).steps.filter((x) => x.done).map((x) => x.id);
  assert.deepEqual((await ids()), []);

  // One account per user: `accounts` is unique on (user, source key).
  const acct = await account(sc);
  assert.deepEqual((await ids()), ["connect"], "an account still, and only, completes connect");

  await statement(sc);
  assert.deepEqual((await ids()), ["connect", "import"],
    "an imported statement completed a step other than its own");

  await spend(sc, acct, await category(sc, "Shopping"));
  assert.deepEqual((await ids()), ["connect", "fetch", "import", "categorise", "people"],
    "a categorised transaction no longer completes fetch and categorise (and, with no inflow to judge, people)");

  await category(sc, "Salary", "income");
  assert.deepEqual((await ids()), ["connect", "fetch", "import", "streams", "categorise", "people"]);

  (await saveProfile(sc, { preferences: { netMonthlyIncome: 4000 } }));
  assert.deepEqual((await ids()), ["connect", "fetch", "import", "streams", "categorise", "people", "income"]);

  // Budget last, and the only step nothing else can complete.
  const o = (await onboarding(sc));
  assert.equal(o.total, 8);
  assert.equal(o.done, 7);
  assert.equal(o.steps.find((x) => x.id === "budget")!.done, false);
});

/* ---------------------------------------------------------------------------
   THE GUIDED FIRST RUN (khipu-private#421, spec khipu-private#407). The three steps added to the checklist
   and the two properties the guide is for: every step says why, and leaving and
   coming back resumes without anything having been stored.
--------------------------------------------------------------------------- */

async function inflow(sc: Scope, accountId: string, categoryId: string | null, amount = 120) {
  return (await sc.store.transactions.create({
    accountId, date: "2025-05-02", amount, currency: "EUR",
    description: "transfer from a friend", externalId: `onb-in-${tx++}`, categoryId,
  })).id;
}

const stepOf = async (sc: Scope, id: string) =>
  (await onboarding(sc)).steps.find((x) => x.id === id)!;

test("EVERY STEP SAYS WHY IT MATTERS, in a sentence rather than a label", async () => {
  for (const step of (await onboarding(await freshUser())).steps) {
    assert.ok(step.why.trim().split(/\s+/).length >= 8, `${step.id} has no real reason`);
  }
});

test("naming an income stream is a Category in the income Bucket, and a spending one does not count", async () => {
  const sc = await freshUser();
  await category(sc, "Groceries");
  assert.equal((await stepOf(sc, "streams")).done, false, "a spending Category is not an income stream");
  await category(sc, "Salary", "income");
  const s = await stepOf(sc, "streams");
  assert.equal(s.done, true);
  assert.match(s.detail ?? "", /1 stream/);
});

test("the merchant step points at Review, and is not done while the model's Rules await the reader", async () => {
  const sc = await freshUser();
  const acct = await account(sc);
  const groceries = await category(sc, "Groceries");
  await spend(sc, acct, groceries);
  assert.equal((await stepOf(sc, "categorise")).href, "/transactions/review");
  assert.equal((await stepOf(sc, "categorise")).done, true);

  const rule = await sc.store.rules.create({
    pattern: "shop", matchField: "description", categoryId: groceries, priority: 60,
    author: "model", confirmed: false,
  } as Parameters<typeof sc.store.rules.create>[0]);
  const waiting = await stepOf(sc, "categorise");
  assert.equal(waiting.done, false, "a Rule the model wrote and nobody confirmed is still a question");
  assert.match(waiting.detail ?? "", /1 rule to confirm/);

  await sc.store.rules.update(rule.id, { confirmed: true });
  assert.equal((await stepOf(sc, "categorise")).done, true, "confirming it answers the question");
});

test("refunds and payments to people: open while an inflow has no answer, done once every one has", async () => {
  const sc = await freshUser();
  const acct = await account(sc);
  assert.equal((await stepOf(sc, "people")).done, false, "nothing imported: nothing has been judged");
  await spend(sc, acct, await category(sc, "Groceries"));
  assert.equal((await stepOf(sc, "people")).done, true, "no inflow to judge is not an open question");
  const friend = await inflow(sc, acct, null);
  const open = await stepOf(sc, "people");
  assert.equal(open.done, false);
  assert.match(open.detail ?? "", /1 deposit/);
  assert.match(open.href ?? "", /direction=in/);
  assert.ok(friend > 0);

  // Answered: the same deposit filed (here under a Category, as a refund would be).
  const sc2 = await freshUser();
  const acct2 = await account(sc2);
  await inflow(sc2, acct2, await category(sc2, "Refunds"));
  assert.equal((await stepOf(sc2, "people")).done, true);
});

test("RESUMING: leaving and coming back reads the same progress from the data, and nothing is stored", async () => {
  const sc = await freshUser();
  const acct = await account(sc);
  await spend(sc, acct, await category(sc, "Groceries"));
  await category(sc, "Salary", "income");
  const before = await onboarding(sc);
  // "Leaving" is a different request, and a different scope over the same user.
  const after = await onboarding(scopeFor(sc.userId));
  assert.deepEqual(after, before);
  assert.deepEqual(after.steps.filter((x) => x.done).map((x) => x.id),
    ["connect", "fetch", "categorise", "people", "streams"].sort(
      (a, b) => after.steps.findIndex((x) => x.id === a) - after.steps.findIndex((x) => x.id === b)));

  // And the schema has nowhere to keep it: no column anywhere records completion.
  const { readFileSync } = await import("node:fs");
  for (const f of ["src/db/schema.ts", "src/db/schema.pg.ts"]) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /onboard|setup_?complete|setupDone/i, `${f} stores setup state`);
  }
});

test("A BANK CONNECTION THROUGH THE READER'S OWN APPLICATION COUNTS AS CONNECTED (STORY 39)", async () => {
  const sc = await freshUser();
  await sc.store.connections.save("enablebanking:DE:example-bank", { label: "Example Bank", status: "connected" }, "aggregator");
  const o = await onboarding(sc);
  assert.equal(o.steps.find((x) => x.id === "connect")!.done, true);
  assert.equal(o.steps.find((x) => x.id === "fetch")!.action, "sync");

  /* bunq holding both Routes is one connection, and a retired API row with a live bank row is still one. */
  const both = await freshUser();
  await both.store.connections.save("bunq", { secret: "x", status: "connected", lastDay: "2026-11-01" });
  await both.store.connections.save("bunq", { label: "bunq", status: "connected" }, "aggregator");
  assert.match((await onboarding(both)).steps.find((x) => x.id === "connect")!.detail ?? "", /^1 connected/);
});
