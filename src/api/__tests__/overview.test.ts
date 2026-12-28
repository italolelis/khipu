import assert from "node:assert/strict";
import { before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { attentionOf } from "@/lib/attention";
import { scopeFor } from "@/lib/scope";
import { sessionContext, systemContext, type Ctx, type Permission } from "@/services/operation";
import { getOverview, type Overview } from "@/services/overview";
import { createToken } from "@/services/tokens";
import { loadDemo } from "../../../scripts/demo/load";
import { monthSoFarToWire } from "../handlers/overview";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   `GET /overview` (#201), against the demo household. Each figure is compared
   with the Operation the web Overview reads or with the resource that already
   carries it, so the phone and the page cannot show two numbers.
--------------------------------------------------------------------------- */

const TODAY = new Date().toISOString().slice(0, 10);

async function reader(permissions: Permission[] = ["khipu.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `overview-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "app", permissions });
  return { ctx: systemContext(scope), headers: { authorization: `Bearer ${t.secret}` } };
}

let ctx: Ctx;
let headers: { authorization: string };
/* eslint-disable @typescript-eslint/no-explicit-any -- the response is already checked against the spec by callApi */
let body: any;
let page: Overview;
const get = async (path: string, h = headers) => {
  const r = await callApi("GET", path, { headers: h });
  assert.equal(r.status, 200, path);
  return r.body as any;
};

before(async () => {
  ({ ctx, headers } = await reader());
  await loadDemo(ctx, { today: TODAY });
  body = await get("/api/overview");
  page = await getOverview(ctx);
});

test("LEFT OVER is the money flow's default window", async () => {
  const flow = await get("/api/money-flow");
  assert.deepEqual(body.left_over, flow.typical_month.left_over);
  assert.deepEqual(body.left_over_share, flow.typical_month.left_over_share);
  assert.deepEqual(body.window, flow.window);
  assert.equal(body.left_over.status, "KNOWN", "precondition: the demo has closed months");
});

test("NET WORTH is the net worth resource, and what you own is the page's bar", async () => {
  assert.deepEqual(body.net_worth, await get("/api/net-worth"));
  assert.equal(body.net_worth.net.value.amount, page.netWorth.net);
  assert.deepEqual(body.assets.map((a: any) => [a.label, a.value.amount]), page.assets.map((a) => [a.label, a.value]));
  /* The demo has no market prices, so the page draws no change and the wire says why. */
  if (page.portfolioChange) assert.equal(body.portfolio_change.amount.value.amount, page.portfolioChange.amount);
  else assert.equal(body.portfolio_change.amount.reason, page.portfolioChangeWithheld);
});

test("WHAT NEEDS YOU is the page's cards, each finding as `GET /signals` words it", async () => {
  const cards = attentionOf(page);
  assert.ok(cards.findings.length, "precondition: the demo has findings");
  assert.deepEqual(body.attention.findings.map((s: any) => s.id), cards.findings.map((s) => s.id));
  assert.deepEqual(body.attention.gaps.map((g: any) => g.source), cards.gaps.map((g) => g.name));
  const all = await get("/api/signals");
  for (const s of body.attention.findings) {
    assert.deepEqual(s, [...all.worth_money, ...all.worth_attention].find((x: any) => x.id === s.id));
  }
  assert.equal(body.attention.total_findings, all.worth_money.length + all.worth_attention.length);
});

test("COMMITMENTS carry the page's months, total and notice deadlines", () => {
  const c = body.commitments;
  assert.equal(c.total.value.amount, page.committed.reduce((n, m) => n + m.total, 0));
  assert.equal(c.months.length, 12);
  assert.deepEqual(c.months.map((m: any) => m.total.amount), page.committed.map((m) => m.total));
  assert.deepEqual(c.deadlines.map((p: any) => [p.date, p.name]), page.pins.map((p) => [p.date, p.name]));
  assert.equal(c.left_out, page.committedLeftOut);
});

test("THE MONTH SO FAR is the page's card", () => {
  assert.deepEqual(body.month_so_far, monthSoFarToWire(page));
});

test("THE MONTH SO FAR IS WITHHELD while a source has stopped syncing, as the page hides the card", () => {
  const soFar = { label: "Mar 2026", day: 20, days: 31, spentVariable: 100, typicalVariable: 500 };
  const known = monthSoFarToWire({ currency: "EUR", soFar });
  assert.equal(known.discretionary_spent.status, "KNOWN");
  const broken = monthSoFarToWire({ currency: "EUR", soFar: { ...soFar, incompleteBecause: "Example Bank" } });
  for (const f of [broken.discretionary_spent, broken.typical_month, broken.projected]) {
    assert.equal(f.status, "WITHHELD");
    assert.match((f as { reason: string }).reason, /Example Bank/);
  }
  const early = monthSoFarToWire({ currency: "EUR", soFar: { ...soFar, day: 1 } });
  assert.equal(early.projected.status, "WITHHELD");
  assert.equal(early.discretionary_spent.status, "KNOWN");
});

test("WITH NOTHING IMPORTED every figure is withheld with why, never a zero", async () => {
  const empty = await reader();
  const b = await get("/api/overview", empty.headers);
  for (const f of [b.left_over, b.net_worth.net, b.portfolio_change.amount, b.month_so_far.discretionary_spent, b.commitments.total]) {
    assert.equal(f.status, "WITHHELD");
    assert.match(f.reason, /nothing is imported yet/);
  }
  assert.deepEqual([b.assets, b.attention.findings, b.attention.gaps, b.commitments.months, b.commitments.deadlines], [[], [], [], [], []]);
  assert.equal(b.wrapped_year, undefined);
});

test("a token with one feature's Permission is refused", async () => {
  const narrow = await reader(["khipu.accounts.read"]);
  assert.equal((await callApi("GET", "/api/overview", { headers: narrow.headers })).status, 403);
});
