import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ACCOUNT_KINDS, ACCOUNT_KIND_LABEL, accountSchema, parseAccountKind,
  type FinanceData,
} from "@/lib/schema";
import { netWorth } from "@/lib/selectors";

/* ---------------------------------------------------------------------------
   An account kind whose balance can never become cash.

   NET WORTH COUNTS A COIN ONCE, AND THE KIND IS WHAT GUARANTEES IT. The total
   sums liquid accounts as cash, adds brokerage balances as cash, and separately
   sums every holding. A coin's value lives in its holding. So a custody account
   given the brokerage kind, carrying any balance at all, would be counted twice
   — once as cash, once as the coin — with nothing on screen to betray it. There
   is no shape to that failure: a net worth figure that is too high by the size
   of the position and looks exactly like a net worth figure.

   The answer is a kind in neither set, so the double count is structurally
   impossible rather than a rule somebody has to remember. That is the whole
   reason for adding a kind rather than reusing brokerage, and it is the first
   test below.

   THE VOCABULARY WAS ALREADY INCONSISTENT, which is why the rest of this file
   exists. The adapter port allowed `credit`, the accounts UI offered it, the
   amex adapter minted it and the real database holds one — and the zod enum did
   not list it, so `accountSchema` would have rejected a real account. The read
   model cast past the mismatch rather than failing, which is precisely why
   nobody found out. Adding a kind is the moment to make one list canonical.
--------------------------------------------------------------------------- */

/** A `FinanceData` with only the fields the net worth arithmetic reads. */
function data(accounts: Array<{
  id: string; name: string; kind: string; balance: number;
}>): FinanceData {
  return {
    accounts: accounts.map((a) => ({ ...a, currency: "EUR", baseBalance: a.balance })),
    holdings: [], properties: [], pensions: [], loans: [],
  } as unknown as FinanceData;
}

const CHECKING = { id: "a", name: "Current", kind: "checking", balance: 1000 };
const CUSTODY = { id: "b", name: "bunq crypto", kind: "custody", balance: 50_000 };

test("THE STRUCTURAL GUARANTEE: a custody balance reaches no total, whatever it holds", () => {
  /* The criterion this ticket exists for. €50,000 sitting in a custody account
     must move nothing, because whatever it is worth is already counted as the
     holding it belongs to.

     MUTATION GUARD. Put `custody` into `LIQUID_KINDS` and `liquid` moves; put it
     into the brokerage filter and `investments` moves. Both are asserted, so
     neither placement can pass. */
  const without = netWorth(data([CHECKING]));
  const with_ = netWorth(data([CHECKING, CUSTODY]));

  assert.equal(with_.liquid, without.liquid, "a custody balance was counted as cash");
  assert.equal(with_.investments, without.investments,
    "a custody balance was counted as brokerage cash, on top of the holding it duplicates");
  assert.equal(with_.assets, without.assets);
  assert.equal(with_.net, without.net);
  // And not because it was quietly dropped for want of a rate.
  assert.equal(with_.unconvertible.length, 0,
    "excluded as unconvertible rather than by its kind — that is a different guarantee");
});

test("and it is the KIND doing that, not the fixture forgetting to fund the account", () => {
  /* Without this, the test above passes against an implementation that ignores
     the account for any reason at all — including one that never reads it. */
  const asCash = netWorth(data([CHECKING, { ...CUSTODY, kind: "checking" }]));
  assert.equal(asCash.liquid, 51_000, "the fixture's balance is not reaching net worth at all");
});

test("A CREDIT CARD IS A VALID KIND, which the enum denied while the database held one", () => {
  /* Not a new feature — a live inconsistency found while adding `custody`. The
     amex adapter mints `credit` ("a card balance must not count as cash"), the
     accounts UI offers it, and the real database has one. `ACCOUNT_KINDS` did
     not list it, so this parse threw on a real account and only the cast in the
     read model kept the dashboard standing. */
  assert.ok(ACCOUNT_KINDS.includes("credit"));
  assert.equal(
    accountSchema.parse({
      id: "c", name: "Amex", kind: "credit", currency: "EUR", balance: -400, baseBalance: -400,
    }).kind,
    "credit",
  );
  // And a card is not cash either, for the same structural reason as custody.
  const card = netWorth(data([CHECKING, { id: "c", name: "Amex", kind: "credit", balance: -400 }]));
  assert.equal(card.liquid, 1000);
});

test("custody is a kind the schema accepts, not merely one net worth ignores", () => {
  assert.ok(ACCOUNT_KINDS.includes("custody"));
  assert.equal(
    accountSchema.parse({
      id: "b", name: "bunq crypto", kind: "custody", currency: "EUR", balance: 0, baseBalance: 0,
    }).kind,
    "custody",
  );
});

test("EVERY KIND HAS A LABEL, so none falls through to a raw string on screen", () => {
  /* `custody` rendering as "custody" beside "Checking" and "Brokerage" is the
     small visible half of the same problem: the vocabulary lived in four files
     and adding to one of them was never adding to all four. */
  for (const kind of ACCOUNT_KINDS) {
    const label = ACCOUNT_KIND_LABEL[kind];
    assert.ok(label, `no label for "${kind}"`);
    assert.notEqual(label, kind, `"${kind}" renders as its own raw key`);
  }
  assert.equal(Object.keys(ACCOUNT_KIND_LABEL).length, ACCOUNT_KINDS.length,
    "a label exists for something that is not a kind");
});

test("AN UNRECOGNISED KIND IS REFUSED, and says which account and which value", () => {
  /* The read model used to cast past this. An unknown kind then fell through to
     "in neither set, so contributes nothing" — and after this ticket that is
     also what a CORRECT custody account does, so the two became
     indistinguishable. Silently understating net worth is the failure mode, and
     it is the one this app exists to avoid.

     A message with neither the account nor the offending value is a message
     that sends the reader to grep the database. */
  assert.throws(() => parseAccountKind("wallet", "Kraken"), (e: Error) => {
    assert.match(e.message, /wallet/, "the offending value is not in the message");
    assert.match(e.message, /Kraken/, "the account is not named");
    return true;
  });

  // Every real kind survives it unchanged — a guard that rejects the valid
  // vocabulary is worse than the cast it replaces.
  for (const kind of ACCOUNT_KINDS) assert.equal(parseAccountKind(kind, "x"), kind);
});

/* ---------------------------------------------------------------------------
   And the rule that keeps it one list. Prior art: `react-hazards.test.ts`, and
   the note already in `AccountsTable.tsx` about currencies — "a component that
   owns its own currency array is a component that is wrong the day someone
   opens an account somewhere nobody thought of". Kinds are the same argument.
--------------------------------------------------------------------------- */

const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== "__tests__") sourceFiles(path, out);
    } else if (/\.tsx?$/.test(path)) out.push(path);
  }
  return out;
}

test("ONE LIST OF KINDS, because four of them is how `custody` gets added to three", () => {
  /* Before this ticket the vocabulary was written out in five places — the zod
     enum, the adapter port's union, the accounts server action, the settings
     table and a label map in the net worth view — and no two of them agreed.

     A MEANINGFUL SUBSET IS NOT A COPY. `LIQUID_KINDS` names three kinds because
     three of them are cash, and `INVESTMENT_KINDS` names two; those are claims
     about what the kinds MEAN and they belong where they are used. What must
     not recur is the vocabulary itself, so the rule is near-completeness rather
     than a count: a file naming almost every kind is re-declaring the list.

     AND A `Record<AccountKind, …>` IS EXEMPT, because the compiler is already
     the enforcement there and it is a stronger one than this. A per-kind
     rendering that must decide something for every kind — the label map, the
     transaction dialog's note — should be exhaustive by TYPE, so adding a kind
     fails the build rather than this test. What this catches is the other
     shape: a bare list nothing checks. */
  const offenders = sourceFiles(SRC)
    .filter((f) => !f.endsWith(join("lib", "schema.ts")))
    .map((f) => ({ file: f.replace(SRC, "src"), text: readFileSync(f, "utf8") }))
    .filter((x) => !/Record<\s*AccountKind\s*,/.test(x.text))
    .map((x) => ({
      file: x.file,
      named: ACCOUNT_KINDS.filter((k) =>
        new RegExp(`(["'\`]${k}["'\`]|\\b${k}\\s*:)`).test(x.text)).length,
    }))
    .filter((x) => x.named >= ACCOUNT_KINDS.length - 1)
    .map((x) => `${x.file} names ${x.named} of ${ACCOUNT_KINDS.length} kinds`);

  assert.deepEqual(offenders, [],
    `the kind vocabulary belongs to lib/schema.ts alone:\n${offenders.join("\n")}`);
});
