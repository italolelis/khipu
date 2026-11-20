import assert from "node:assert/strict";
import { test } from "node:test";
import type { Candidate } from "@/lib/goals/ladder";
import { checkGoalProposals, ladderHash } from "@/lib/goals/proposals";

/* Plain candidates and plain proposal objects: no model, no database. */

const cand = (over: Partial<Candidate> & Pick<Candidate, "id" | "kind" | "name">): Candidate => ({
  target: 6000, by: "2026-07-01", currency: "EUR", basis: ["a fact"], ...over,
});
const EMERGENCY = cand({ id: "emergency", kind: "emergency", name: "Emergency fund" });
const LONG = cand({ id: "long-horizon", kind: "long-horizon", name: "Long-term savings", target: 90000 });
const ISA = cand({ id: "tax-isa", kind: "tax-advantaged", name: "ISA", target: 20000 });

const ISA2 = cand({ id: "tax-pension", kind: "tax-advantaged", name: "Pension wrapper", target: 8000 });
const DEBT = cand({ id: "debt-card", kind: "high-interest-debt", name: "Card balance", target: 2400 });
const IDLE = cand({ id: "idle-cash", kind: "idle-cash", name: "Invest idle cash", target: 5000 });

const ask = (ids: string[]) => ids.map((id) => ({ id, reason: `why ${id}` }));

test("a clean set passes in the model's order, with the candidates' own figures", () => {
  const r = checkGoalProposals([EMERGENCY, ISA, LONG], [], ask(["emergency", "long-horizon", "tax-isa"]));
  assert.equal(r.rejected, null);
  assert.deepEqual(r.proposals.map((p) => [p.id, p.target, p.reason]),
    [["emergency", 6000, "why emergency"], ["long-horizon", 90000, "why long-horizon"], ["tax-isa", 20000, "why tax-isa"]]);
  assert.deepEqual(r.proposals[0]!.basis, ["a fact"]);
});

test("an unknown id is dropped and named", () => {
  const r = checkGoalProposals([EMERGENCY, LONG], [], ask(["emergency", "crypto", "long-horizon"]));
  assert.deepEqual(r.proposals.map((p) => p.id), ["emergency", "long-horizon"]);
  assert.match(r.dropped[0]!, /crypto/);
});

test("an echoed figure that differs from the candidate's drops the proposal; an equal one does not", () => {
  const r = checkGoalProposals([EMERGENCY, ISA, ISA2, LONG], [], [
    { id: "emergency", reason: "x", target: 6000 },
    { id: "long-horizon", reason: "y", target: 120000 },
    { id: "tax-isa", reason: "z" },
    { id: "tax-pension", reason: "w" },
  ]);
  assert.equal(r.rejected, null);
  assert.deepEqual(r.proposals.map((p) => p.id), ["emergency", "tax-isa", "tax-pension"]);
  assert.match(r.dropped[0]!, /figure Khipu did not compute/);
});

test("the figure on a proposal is the candidate's even if a model echoes a near one", () => {
  const r = checkGoalProposals([EMERGENCY], [], [{ id: "emergency", reason: "x", target: 6000.004 }]);
  assert.equal(r.proposals[0]!.target, 6000);
});

test("a duplicate of an existing Goal is dropped, by name and case-blind", () => {
  const r = checkGoalProposals([EMERGENCY, ISA, ISA2, LONG], [{ name: " long-TERM savings " }],
    ask(["emergency", "long-horizon", "tax-isa", "tax-pension"]));
  assert.deepEqual(r.proposals.map((p) => p.id), ["emergency", "tax-isa", "tax-pension"]);
  assert.match(r.dropped[0]!, /already one of your Goals/);
});

test("a Goal named like the emergency fund does not drop its proposal", () => {
  const r = checkGoalProposals([EMERGENCY, LONG], [{ name: "Emergency fund" }], ask(["emergency", "long-horizon"]));
  assert.deepEqual(r.proposals.map((p) => p.id), ["emergency", "long-horizon"]);
  assert.equal(r.rejected, null);
});

test("the same candidate twice is kept once", () => {
  const r = checkGoalProposals([EMERGENCY], [], ask(["emergency", "emergency"]));
  assert.equal(r.proposals.length, 1);
  assert.equal(r.dropped.length, 1);
});

test("an emergency fund that is not first rejects the whole set, and nothing is reordered", () => {
  const r = checkGoalProposals([EMERGENCY, LONG], [], ask(["long-horizon", "emergency"]));
  assert.deepEqual(r.proposals, []);
  assert.match(r.rejected!, /emergency fund .* first/);
  assert.match(r.rejected!, /rather than reordered/);
});

test("omitting the emergency fund when one is needed also rejects the set", () => {
  const r = checkGoalProposals([EMERGENCY, LONG], [], ask(["long-horizon"]));
  assert.ok(r.rejected);
  assert.deepEqual(r.proposals, []);
});

test("an emergency proposal dropped for a bad figure rejects the set rather than promoting the next", () => {
  const r = checkGoalProposals([EMERGENCY, LONG], [], [
    { id: "emergency", reason: "x", target: 1 }, { id: "long-horizon", reason: "y" },
  ]);
  assert.ok(r.rejected);
});

test("with no emergency candidate the order is the model's and nothing is rejected", () => {
  const r = checkGoalProposals([ISA, LONG], [], ask(["long-horizon", "tax-isa"]));
  assert.equal(r.rejected, null);
  assert.deepEqual(r.proposals.map((p) => p.id), ["long-horizon", "tax-isa"]);
});

test("an empty answer is valid only when there are no candidates", () => {
  assert.deepEqual(checkGoalProposals([], [], []), { proposals: [], dropped: [], rejected: null });
  assert.match(checkGoalProposals([LONG], [], []).rejected!, /expected/);
});

/* THE MINIMUM (khipu-private#292): min(3, candidates), enforced here because a provider may
   ignore the schema's minItems. */
test("fewer than three proposals from three or more candidates rejects the set, naming the count", () => {
  const r = checkGoalProposals([EMERGENCY, ISA, LONG], [], ask(["emergency", "long-horizon"]));
  assert.deepEqual(r.proposals, []);
  assert.match(r.rejected!, /3 suggestions were expected and 2 survived/);
  assert.match(r.rejected!, /rather than padded/);
});

test("with two candidates the minimum is two, and with one it is one", () => {
  assert.equal(checkGoalProposals([EMERGENCY, LONG], [], ask(["emergency", "long-horizon"])).rejected, null);
  assert.ok(checkGoalProposals([EMERGENCY, LONG], [], ask(["emergency"])).rejected);
  assert.equal(checkGoalProposals([EMERGENCY], [], ask(["emergency"])).rejected, null);
});

test("more than three candidates still need only three", () => {
  const r = checkGoalProposals([EMERGENCY, ISA, ISA2, LONG], [], ask(["emergency", "tax-isa", "long-horizon"]));
  assert.equal(r.rejected, null);
  assert.equal(r.proposals.length, 3);
});

/* THE ORDER RULES (khipu-private#292): debt before idle cash, tax space and the long horizon. */
test("idle cash, tax space or long-horizon ahead of a high-interest debt rejects the set, never reorders it", () => {
  for (const ahead of [IDLE, ISA, LONG]) {
    const r = checkGoalProposals([DEBT, ahead, ISA2], [], ask([ahead.id, "debt-card", "tax-pension"]));
    assert.deepEqual(r.proposals, [], ahead.kind);
    assert.match(r.rejected!, /Card balance .* must come before/, ahead.kind);
    assert.match(r.rejected!, /rather than reordered/);
  }
});

test("omitting a debt candidate while proposing a later kind is the same refusal", () => {
  const r = checkGoalProposals([DEBT, IDLE, LONG, ISA], [], ask(["idle-cash", "long-horizon", "tax-isa"]));
  assert.match(r.rejected!, /Card balance/);
});

test("debt first, then the rest, passes; so does debt after the emergency fund", () => {
  const r = checkGoalProposals([EMERGENCY, DEBT, IDLE, LONG], [], ask(["emergency", "debt-card", "idle-cash", "long-horizon"]));
  assert.equal(r.rejected, null);
  assert.deepEqual(r.proposals.map((p) => p.id), ["emergency", "debt-card", "idle-cash", "long-horizon"]);
});

test("the debt rule is silent when no debt candidate exists", () => {
  const r = checkGoalProposals([IDLE, LONG, ISA], [], ask(["long-horizon", "idle-cash", "tax-isa"]));
  assert.equal(r.rejected, null);
});

test("the emergency rule still wins over a well-ordered debt set", () => {
  const r = checkGoalProposals([EMERGENCY, DEBT, LONG], [], ask(["debt-card", "emergency", "long-horizon"]));
  assert.match(r.rejected!, /emergency fund/);
});

test("the hash moves with the advice snapshot's own input hash", () => {
  const p = { riskTolerance: "moderate", horizonYears: 15, dependants: 0 };
  assert.notEqual(ladderHash([EMERGENCY, LONG], p, "a"), ladderHash([EMERGENCY, LONG], p, "b"));
  assert.equal(ladderHash([EMERGENCY, LONG], p, "a"), ladderHash([EMERGENCY, LONG], p, "a"));
});

test("the hash moves with the exact figure, the date or the profile", () => {
  const p = { riskTolerance: "moderate", horizonYears: 15, dependants: 0 };
  const h = ladderHash([EMERGENCY, LONG], p, "snap");
  assert.notEqual(ladderHash([{ ...EMERGENCY, by: "2030-01-01" }, LONG], p, "snap"), h);
  assert.notEqual(ladderHash([{ ...EMERGENCY, target: 6000.01 }, LONG], p, "snap"), h);
  assert.notEqual(ladderHash([{ ...EMERGENCY, target: 7000 }, LONG], p, "snap"), h);
  assert.notEqual(ladderHash([EMERGENCY, LONG], { ...p, dependants: 1 }, "snap"), h);
  assert.notEqual(ladderHash([EMERGENCY, LONG], { ...p, riskTolerance: "aggressive" }, "snap"), h);
  assert.notEqual(ladderHash([EMERGENCY], p, "snap"), h);
});
