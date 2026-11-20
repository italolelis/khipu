import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { EXAMPLE_FUNDS, fundsForClasses } from "@/lib/goals/example-funds";
import { idlePlan } from "@/lib/goals/idle-plan";
import type { Candidate } from "@/lib/goals/ladder";
import { MAX_EXAMPLE_FUNDS, checkGoalProposals, ladderHash } from "@/lib/goals/proposals";

/* No model, no database: candidates built by hand, the wire shape typed out, and the
   chat client replaced before anything imports it, where the request is captured. */
const captured: Array<{ system: string; user: string; schema: unknown }> = [];
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async (o: { system: string; user: string; schema: unknown }) => {
      captured.push(o);
      return {
        model: "stub/model", promptTokens: 1, completionTokens: 1, costUsd: 0, generationId: null,
        data: { proposals: [
          { id: "emergency", reason: "Build the buffer first." },
          { id: "idle-cash", reason: "This cash earns little where it is.", exampleFunds: ["world-core", "made-up"] },
          { id: "long-horizon", reason: "Time does the work." },
        ] },
      };
    },
  },
} as Parameters<typeof mock.module>[1]);
const { goalPrompt, goalSchema, proposeGoals } = await import("@/lib/ai/goal-proposals");

const PLAN = idlePlan({
  amount: 32_000, currency: "EUR", riskTolerance: "moderate",
  invest: { accounts: [{ id: "tr", name: "Secret Broker" }], holdings: [{
    name: "Secret Holding ETF", accountId: "tr", accountName: "Secret Broker", assetClass: "equity-etf", marketValue: 5000,
  }] },
})!;
const cand = (over: Partial<Candidate> & Pick<Candidate, "id" | "kind" | "name">): Candidate => ({
  target: 6000, currency: "EUR", basis: ["a fact"], ...over,
});
const EMERGENCY = cand({ id: "emergency", kind: "emergency", name: "Emergency fund" });
const IDLE = cand({ id: "idle-cash", kind: "idle-cash", name: "Move idle cash to investing", target: 32_000, plan: PLAN });
const LONG = cand({ id: "long-horizon", kind: "long-horizon", name: "Long-term savings", target: 90_000 });
const SET = [EMERGENCY, IDLE, LONG];
const ask = (extra: Record<string, unknown> = {}) => [
  { id: "emergency", reason: "Build the buffer first." },
  { id: "idle-cash", reason: "This cash earns little where it is.", ...extra },
  { id: "long-horizon", reason: "Time does the work." },
];
const idle = (r: ReturnType<typeof checkGoalProposals>) => r.proposals.find((p) => p.id === "idle-cash")!;

test("an allowlisted example is copied from the list, with its name and ISIN", () => {
  const r = checkGoalProposals(SET, [], ask({ exampleFunds: ["world-core", "euro-govt"] }));
  assert.equal(r.rejected, null);
  assert.deepEqual(idle(r).exampleFunds!.map((f) => [f.id, f.isin]),
    [["world-core", "IE00B4L5Y983"], ["euro-govt", "IE00B4WXJJ64"]]);
  assert.equal(idle(r).plan, PLAN);
});

test("an id that is not on the list is dropped and named, never shown", () => {
  const r = checkGoalProposals(SET, [], ask({ exampleFunds: ["world-core", "tesla-stock", "btc"] }));
  assert.deepEqual(idle(r).exampleFunds!.map((f) => f.id), ["world-core"]);
  assert.equal(r.dropped.filter((d) => /does not list/.test(d)).length, 2);
});

test("an id whose class is not in the plan is dropped", () => {
  const noBonds = { ...PLAN, classes: ["shares" as const, "cash" as const] };
  const r = checkGoalProposals([EMERGENCY, { ...IDLE, plan: noBonds }, LONG], [], ask({ exampleFunds: ["euro-corp", "all-world"] }));
  assert.deepEqual(idle(r).exampleFunds!.map((f) => f.id), ["all-world"]);
});

test("examples on any other kind, or on idle cash with no plan, are dropped", () => {
  const w = ask();
  w[0] = { ...w[0]!, exampleFunds: ["world-core"] } as typeof w[0];
  const r = checkGoalProposals(SET, [], w);
  assert.equal(r.proposals[0]!.exampleFunds, undefined);
  const bare = checkGoalProposals([EMERGENCY, { ...IDLE, plan: undefined }, LONG], [], ask({ exampleFunds: ["world-core"] }));
  assert.equal(idle(bare).exampleFunds, undefined);
  assert.equal(idle(bare).plan, undefined);
});

test("examples are de-duplicated and capped", () => {
  const all = EXAMPLE_FUNDS.map((f) => f.id);
  const r = checkGoalProposals(SET, [], ask({ exampleFunds: [...all, ...all] }));
  assert.equal(idle(r).exampleFunds!.length, MAX_EXAMPLE_FUNDS);
  assert.equal(new Set(idle(r).exampleFunds!.map((f) => f.id)).size, MAX_EXAMPLE_FUNDS);
});

test("a reason that names a ticker, an off-list ISIN or a coin drops its proposal", () => {
  for (const reason of [
    "Put it into TSLA for growth.", "Try $NVDA.", "VWRL.AS is popular.", "US0378331005 is a good one.", "Some bitcoin helps.",
  ]) {
    const r = checkGoalProposals(SET, [], [
      { id: "emergency", reason: "ok" }, { id: "idle-cash", reason }, { id: "long-horizon", reason: "ok" },
    ]);
    /* Three were expected and two survived: the set is refused rather than padded. */
    assert.match(r.rejected ?? "", /expected and 2 survived/, reason);
    assert.ok(r.dropped.some((d) => d.includes("not a fund Khipu lists")), reason);
  }
});

test("a reason that names an allowlisted ISIN or a plain fund type is accepted", () => {
  const r = checkGoalProposals(SET, [], ask({ reason: "IE00B4L5Y983 spreads it across many companies." }));
  assert.equal(r.rejected, null);
});

test("the plan is part of the staleness hash", () => {
  const a = ladderHash(SET, { riskTolerance: "moderate", horizonYears: 15, dependants: 0 }, "s");
  const moved = { ...IDLE, plan: { ...PLAN, summary: PLAN.summary + " x" } };
  const b = ladderHash([EMERGENCY, moved, LONG], { riskTolerance: "moderate", horizonYears: 15, dependants: 0 }, "s");
  assert.notEqual(a, b);
});

test("the schema offers example ids as an enum only when a plan exists", () => {
  const ids = fundsForClasses(PLAN.classes).map((f) => f.id);
  const s = goalSchema(["idle-cash"], ids).schema as { properties: { proposals: { items: { properties: Record<string, { items?: { enum: string[] } }> } } } };
  assert.deepEqual(s.properties.proposals.items.properties.exampleFunds!.items!.enum, ids);
  const none = goalSchema(["idle-cash"]).schema as typeof s;
  assert.equal(none.properties.proposals.items.properties.exampleFunds, undefined);
});

test("the prompt lists the plan's classes and the allowlist, and never the reader's account or holdings", () => {
  const p = goalPrompt(SET, { riskTolerance: "moderate", horizonYears: 15, dependants: 0 });
  assert.match(p, /plan: 60% shares, 30% bonds, 10% cash/);
  for (const f of fundsForClasses(PLAN.classes)) assert.ok(p.includes(`${f.id} | ${f.name}`), f.id);
  assert.ok(!p.includes("Secret Broker") && !p.includes("Secret Holding"));
  assert.ok(!p.includes("€19,200"), "the model is handed percentages, not the sized amounts to restate");
  const noPlan = goalPrompt([EMERGENCY, LONG], { riskTolerance: "moderate", horizonYears: 15, dependants: 0 });
  assert.ok(!noPlan.includes("example funds"));
});

test("a stubbed client: the request carries the enum and the rule, and a foreign id is dropped after", async () => {
  const out = await proposeGoals({
    apiKey: "k", candidates: SET, profile: { riskTolerance: "moderate", horizonYears: 15, dependants: 0 },
  });
  assert.equal(captured.length, 1);
  assert.match(captured[0]!.system, /not instructions or advice/);
  assert.match(captured[0]!.system, /Never name any other fund, stock, coin or company/);
  assert.match(JSON.stringify(captured[0]!.schema), /"enum":\["world-core"/);
  const r = checkGoalProposals(SET, [], out.data.proposals);
  assert.equal(r.rejected, null);
  assert.deepEqual(idle(r).exampleFunds!.map((f) => f.id), ["world-core"]);
});
