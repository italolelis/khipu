import assert from "node:assert/strict";
import { test } from "node:test";
import { idleCash } from "@/lib/selectors";
import type { FinanceData } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Idle cash claims a yield forgone only where the account's rate is KNOWN.

   THE DEFECT: `interestRate ?? 0` turned "the reader never said" into "pays
   nothing", so a savings account whose rate was simply not entered contributed
   its whole balance times the benchmark to "cash earning nothing". A signal
   quantifying money given up on the strength of a rate nobody stated is a
   number that cannot be defended; the right output for an unknown rate is to
   say it is unknown. Invented figures only.
--------------------------------------------------------------------------- */

const acct = (id: string, balance: number, interestRate?: number) =>
  ({
    id, name: id, institution: "Bank", kind: "savings", currency: "EUR",
    balance, baseBalance: balance, ...(interestRate === undefined ? {} : { interestRate }),
  });

const data = (...a: ReturnType<typeof acct>[]) => ({ accounts: a }) as unknown as FinanceData;

test("A KNOWN LOW RATE is idle, and the yield given up is counted", () => {
  const idle = idleCash(data(acct("known", 10_000, 0.5)), { cashBenchmarkRate: 3 });
  assert.equal(idle.total, 10_000);
  assert.equal(idle.accounts.length, 1);
  assert.equal(idle.forgone, 10_000 * (3 - 0.5) / 100);
  assert.deepEqual(idle.unrated, []);
});

test("AN UNSET RATE claims no forgone yield and is named as unrated, not as paying nothing", () => {
  /* MUTATION GUARD: with `?? 0` back in, `forgone` becomes 10,000 * 3% = 300
     for an account whose rate the reader never entered. */
  const idle = idleCash(data(acct("unset", 10_000)), { cashBenchmarkRate: 3 });
  assert.equal(idle.forgone, 0);
  assert.equal(idle.total, 0, "an unknown rate is not counted as idle");
  assert.deepEqual(idle.accounts, []);
  assert.deepEqual(idle.unrated.map((a) => a.id), ["unset"]);
  assert.equal(idle.unratedTotal, 10_000);
});

test("A ZERO RATE IS A KNOWN RATE: it is idle and counts, unlike an unset one", () => {
  const idle = idleCash(data(acct("zero", 4_000, 0), acct("unset", 6_000)), { cashBenchmarkRate: 3 });
  assert.deepEqual(idle.accounts.map((a) => a.id), ["zero"]);
  assert.equal(idle.forgone, 4_000 * 3 / 100);
  assert.deepEqual(idle.unrated.map((a) => a.id), ["unset"]);
});

test("AN EMPTY UNSET-RATE ACCOUNT IS NOT LISTED (nothing in it to say anything about)", () => {
  const idle = idleCash(data(acct("empty", 0)), { cashBenchmarkRate: 3 });
  assert.deepEqual(idle.unrated, []);
});
