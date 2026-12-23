import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { BEAVER, wrapped } from "@/views/__tests__/wrapped-fixture";

/* ---------------------------------------------------------------------------
   THE SHARE IMAGE, AS THE STORY'S SHEET FETCHES IT (#160, proposal § 11).

   `/insights/wrapped/{year}/share` draws a PNG of a wrapped year, in the two
   sizes the sheet offers, from the reader's own frozen snapshot. A year that is
   not wrapped, not open, or not a year at all is a 404, and so is another reader's
   year: the scope decides whose snapshot is read, so another reader's wrapped year
   is, to this reader, a year they have not wrapped. The session is the one stub.

   WHAT THE IMAGE MAY CARRY is asserted where it is built (`lib/wrapped/__tests__/
   share.test.ts`, `views/__tests__/wrapped-share.test.tsx`); here, that the route
   hands the drawing nothing but those inputs.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const asExports = (e: object) => ({ [EXPORTS_KEY]: e }) as unknown as Parameters<typeof mock.module>[1];

let scope: Scope;
mock.module("@/lib/auth/current", asExports({ currentScope: async () => scope }));
mock.module("@/lib/clock", asExports({ today: () => "2026-12-23", nowSeconds: () => Math.floor(Date.now() / 1000) }));

const { GET } = await import("@/app/insights/wrapped/[year]/share/route");
const { getWrappedShare } = await import("@/services/wrapped");
const { sessionContext } = await import("@/services/operation");

async function reader(): Promise<Scope> {
  const s = scopeFor(randomUUID());
  await s.store.users.ensure({ email: `share-${s.userId}@example.invalid` });
  return s;
}

async function wrappedReader(): Promise<Scope> {
  const s = await reader();
  const snap = wrapped({ personality: BEAVER });
  assert.ok(await s.store.wrapped.insert({
    year: 2026, cutoff: "12-22", generatedAt: snap.wrappedAt, factsVersion: 1, designVersion: "2026",
    benchmarks: {}, inputsHash: "test", facts: snap.facts, syncFailures: [],
  }));
  return s;
}

const visit = (year: string, query = "") =>
  GET(new Request(`http://khipu.test/insights/wrapped/${year}/share${query}`), { params: Promise.resolve({ year }) });

/** A PNG's width and height, from its IHDR chunk. */
async function pngSize(res: Response): Promise<[number, number]> {
  const b = Buffer.from(await res.arrayBuffer());
  assert.equal(b.subarray(1, 4).toString("latin1"), "PNG", "a PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test("THE ROUTE LIVES BESIDE THE STORY IT SHARES", async () => {
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync("src/app/insights/wrapped/[year]/share/route.ts"));
});

test("A WRAPPED YEAR DRAWS AT 1080×1920 FOR A STORY AND 1080×1080 FOR A POST, PRIVATE AND UNCACHED", async () => {
  scope = await wrappedReader();
  const story = await visit("2026", "?size=story&on=money.savingsRate.value");
  assert.equal(story.status, 200);
  assert.equal(story.headers.get("content-type"), "image/png");
  assert.match(story.headers.get("cache-control") ?? "", /private/);
  assert.match(story.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(await pngSize(story), [1080, 1920]);

  const square = await visit("2026", "?size=square");
  assert.equal(square.status, 200);
  assert.deepEqual(await pngSize(square), [1080, 1080]);
});

test("A SIZE THE SHEET DOES NOT OFFER IS REFUSED", async () => {
  scope = await wrappedReader();
  assert.equal((await visit("2026", "?size=banner")).status, 400);
});

test("A YEAR THIS READER HAS NOT WRAPPED IS A 404, AND SO IS ANOTHER READER'S", async () => {
  await wrappedReader(); // someone else's 2026
  scope = await reader();
  assert.equal((await visit("2026")).status, 404, "another reader's wrapped year");
  scope = await wrappedReader();
  assert.equal((await visit("2027")).status, 404, "a year that is not open");
  assert.equal((await visit("2025")).status, 404, "a year before Wrapped");
  assert.equal((await visit("twenty")).status, 404, "not a year");
});

test("THE DRAWING IS HANDED ONLY THE ALLOW-LISTED INPUTS, AND ONLY THE ONES THE READER TICKED", async () => {
  scope = await wrappedReader();
  const share = await getWrappedShare(sessionContext(scope), {
    year: 2026, card: "summary", on: ["money.savingsRate.value", "money.moneyIn", "merchant.mostVisited.name"],
  });
  assert.equal(share.designVersion, "2026");
  assert.deepEqual(Object.keys(share.inputs.facts).sort(), [
    "money.savingsRate.value", "personality.result.animal", "personality.result.kind", "personality.result.traits",
  ]);
  /* The portfolio's image is handed neither the savings rate nor the animal. */
  const portfolio = await getWrappedShare(sessionContext(scope), { year: 2026, card: "portfolio", on: ["money.savingsRate.value", "portfolio.twr"] });
  assert.deepEqual(Object.keys(portfolio.inputs.facts), ["portfolio.twr"]);
});

test("EACH SHAREABLE CARD DRAWS ITS OWN IMAGE, AND A CARD THAT DOES NOT SHARE HAS NONE: A 404", async () => {
  scope = await wrappedReader();
  for (const card of ["money", "portfolio", "personality", "summary"]) {
    const res = await visit("2026", `?card=${card}&size=square&on=money.savingsRate.value`);
    assert.equal(res.status, 200, card);
    assert.deepEqual(await pngSize(res), [1080, 1080], card);
  }
  for (const card of ["merchant", "intro", "__proto__", ""]) {
    assert.equal((await visit("2026", `?card=${card}`)).status, 404, card || "empty");
  }
});
