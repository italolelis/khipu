import assert from "node:assert/strict";
import { test } from "node:test";
import { goalPrompt } from "@/lib/ai/goal-proposals";
import { MIN_RATE_GAP, goalLadder, type LadderAccount, type LadderInput } from "@/lib/goals/ladder";
import type { CashContext } from "@/lib/goals/reach";
import { GENERIC } from "@/lib/tax/jurisdictions";

/* Pure: every figure a literal. Living 1,000 a month, six months, so the safety net
   is 6,000. */

const cash = (liquid: number, surplus = 2000): CashContext => ({ surplus, emergency: { target: 6000, liquid } });
const acct = (id: string, name: string, balance: number | null, rate: number | undefined, currency = "GBP"): LadderAccount =>
  ({ id, name, balance, rate, currency });
const base = (over: Partial<LadderInput> = {}): LadderInput => ({
  cash: cash(6000), living: 1000, emergencyMonths: 6, dependants: 0, currency: "GBP",
  jurisdiction: GENERIC, existing: [], today: "2026-01-01", ...over,
});
const run = (i: LadderInput) => {
  const l = goalLadder(i);
  assert.ok("candidates" in l);
  return l;
};
const betterRate = (i: LadderInput) => run(i).candidates.find((c) => c.kind === "better-rate");

const CURRENT = acct("1", "Everyday Current", 4000, 0.1);
const SAVER = acct("2", "Nest Saver", 2000, 2.5);

test("cash in a lower-paying account is offered a move to the best-paying one, with the gain computed", () => {
  const c = betterRate(base({ accounts: [CURRENT, SAVER] }))!;
  assert.equal(c.target, 4000);
  assert.equal(c.monthly, undefined, "a one-off move draws nothing monthly");
  assert.equal(
    c.basis[0],
    "Move £4,000 to Nest Saver, which pays 2.5% a year instead of 0.1% — about £96 more a year.");
});

test("the gain is amount x (best rate - current rate), summed per source account", () => {
  const c = betterRate(base({
    idle: { total: 0, accounts: 0, rate: 1 },
    cash: cash(10_000),
    accounts: [acct("1", "A", 3000, 0.1), acct("2", "B", 1000, 1), acct("3", "Best", 6000, 3)],
  }))!;
  /* 3000 x 2.9% = 87, 1000 x 2% = 20. */
  assert.equal(c.target, 4000);
  assert.ok(c.basis[0]!.includes("about £107 more a year"), c.basis[0]);
  assert.ok(c.basis[0]!.includes("an average of 0.33%"), c.basis[0]);
  assert.ok(c.basis[1]!.includes("£3,000 from A (0.1%)") && c.basis[1]!.includes("£1,000 from B (1%)"), c.basis[1]);
});

test("a gap at or under the minimum is not worth a move", () => {
  const near = acct("1", "Near", 4000, 2.5 - MIN_RATE_GAP);
  assert.equal(betterRate(base({ accounts: [near, SAVER] })), undefined);
  const far = acct("1", "Far", 4000, 2.5 - MIN_RATE_GAP - 0.01);
  assert.ok(betterRate(base({ accounts: [far, SAVER] })));
});

test("an account with no stated rate is excluded and named, never assumed", () => {
  const hidden = acct("3", "Hidden Rate Account", 9000, undefined);
  const l = run(base({ cash: cash(15_000), accounts: [CURRENT, SAVER, hidden] }));
  const c = l.candidates.find((x) => x.kind === "better-rate");
  assert.ok(c);
  assert.ok(!c.basis.join(" ").includes("Hidden Rate"), "it is not a source");
  assert.equal(c.target, 4000);
  const n = l.notApplicable.find((x) => x.kind === "better-rate")!;
  assert.ok(n.reason.includes("Hidden Rate Account") && n.reason.includes("no interest rate recorded"), n.reason);
  assert.ok(!n.forModel!.includes("Hidden Rate"));
});

test("only the reader's own liquid accounts count: no rate known anywhere means no candidate", () => {
  const l = run(base({ accounts: [acct("3", "Hidden", 5000, undefined)] }));
  assert.ok(!l.candidates.some((c) => c.kind === "better-rate"));
  assert.ok(l.notApplicable.some((n) => n.kind === "better-rate" && n.reason.includes("Hidden")));
});

test("a foreign-currency or unconverted account is not compared", () => {
  const usd = acct("3", "Dollar Saver", 5000, 5, "USD");
  const unconverted = acct("5", "No Rate Saver", null, 5);
  assert.equal(betterRate(base({ accounts: [CURRENT, usd, unconverted] })), undefined);
});

test("an empty rated account the reader holds is a valid destination, never a source", () => {
  const empty = acct("4", "Empty Saver", 0, 5);
  const c = betterRate(base({ accounts: [CURRENT, empty] }))!;
  assert.ok(c, "the best rate among held accounts wins even with nothing in it yet");
  assert.equal(c.target, 4000);
  assert.ok(c.basis[0]!.includes("5%"), c.basis[0]);
  assert.equal(betterRate(base({ accounts: [empty] })), undefined, "nothing to move");
});

test("the model is sent no account name", () => {
  const l = run(base({ accounts: [CURRENT, SAVER] }));
  const c = l.candidates.find((x) => x.kind === "better-rate")!;
  assert.equal(c.forModel!.name, c.name);
  const sent = c.forModel!.basis.join(" ");
  assert.ok(sent.includes("your best-paying savings account"), sent);
  assert.ok(!/Nest|Everyday/.test(sent), sent);
  const prompt = goalPrompt(l.candidates, { riskTolerance: "balanced", horizonYears: 15, dependants: 0 }, l.notApplicable);
  assert.ok(!/Nest|Everyday/.test(prompt));
});

test("it comes right after the emergency fund and before debt", () => {
  const l = run(base({
    cash: cash(5000), accounts: [CURRENT, SAVER],
    debts: [{ id: "account-1", name: "Card", balance: 1200, rate: 24, kind: "card" }],
  }));
  assert.deepEqual(l.candidates.map((c) => c.kind).slice(0, 3), ["emergency", "better-rate", "high-interest-debt"]);
});

test("it does not count the same money as idle cash: only cash up to the safety net moves", () => {
  /* Liquid 10,000 against a 6,000 net: 4,000 is spare. The 4,000 in the low account is
     what idle cash proposes to invest, so none of it is offered a better rate. */
  const accounts = [acct("1", "Everyday Current", 4000, 0.1), acct("2", "Nest Saver", 6000, 2.5)];
  const input = base({ cash: cash(10_000), accounts, idle: { total: 4000, accounts: 1, rate: 1 } });
  const l = run(input);
  const idle = l.candidates.find((c) => c.kind === "idle-cash")!;
  assert.equal(idle.target, 4000);
  assert.ok(!l.candidates.some((c) => c.kind === "better-rate"));

  /* A bigger low-rate account: 7,000 there, 4,000 reserved for idle, 3,000 can move. */
  const bigger = base({
    cash: cash(13_000),
    accounts: [acct("1", "Everyday Current", 7000, 0.1), acct("2", "Nest Saver", 6000, 2.5)],
    idle: { total: 7000, accounts: 1, rate: 1 },
  });
  const both = run(bigger);
  const i = both.candidates.find((c) => c.kind === "idle-cash")!;
  const b = both.candidates.find((c) => c.kind === "better-rate")!;
  assert.equal(i.target, 7000, "idle cash is capped at the cash above the net: 13,000 - 6,000");
  assert.equal(b, undefined, "the whole account is spoken for");

  /* Put 3,000 more in the low account than idle cash may claim. */
  const split = base({
    cash: cash(9000),
    accounts: [acct("1", "Everyday Current", 6000, 0.1), acct("2", "Nest Saver", 3000, 2.5)],
    idle: { total: 6000, accounts: 1, rate: 1 },
  });
  const s = run(split);
  const si = s.candidates.find((c) => c.kind === "idle-cash")!;
  const sb = s.candidates.find((c) => c.kind === "better-rate")!;
  assert.equal(si.target, 3000);
  assert.equal(sb.target, 3000);
  /* The two together never exceed what the low account holds. */
  assert.ok(si.target + sb.target <= 6000 + 0.005);
});

test("when the idle check was not run, everything above the safety net is left to it", () => {
  const l = run(base({ cash: cash(10_000), accounts: [acct("1", "Everyday Current", 4000, 0.1), acct("2", "Nest Saver", 6000, 2.5)] }));
  assert.ok(!l.candidates.some((c) => c.kind === "better-rate"));
});

test("without the accounts the check says it was not run, and an existing Goal of that name hides it", () => {
  assert.ok(run(base()).notApplicable.some((n) => n.kind === "better-rate"));
  const named = run(base({ accounts: [CURRENT, SAVER], existing: [{ name: "Move cash to a better rate" }] }));
  assert.ok(!named.candidates.some((c) => c.kind === "better-rate"));
});
