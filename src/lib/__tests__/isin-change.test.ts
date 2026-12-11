import assert from "node:assert/strict";
import { test } from "node:test";
import { isinChanges, isinSuccessors, type ShareLeg } from "@/lib/isin-change";
import { ISIN_CHANGE_IN, ISIN_CHANGE_OUT } from "@/lib/sources/positions";

/* ---------------------------------------------------------------------------
   AN ISIN CHANGE IS PAIRED ON EVIDENCE, NOT ON ARITHMETIC.

   FOUND IN REVIEW. Equal quantities out and in on one account and day were
   enough, so two unrelated transfers of ten shares were taken for a corporate
   action. What the broker's rows carry is the label its adapter wrote on each leg
   (`ISIN_CHANGE_OUT` / `ISIN_CHANGE_IN`, the one copy the depot rebuild reads
   too); a spin-off and a delivery are transfers as well and say something else.
--------------------------------------------------------------------------- */

const leg = (securityId: string, quantity: number, label: string, over: Partial<ShareLeg> = {}): ShareLeg => ({
  date: "2026-08-19", accountId: "a", securityId, quantity, movement: "transfer",
  description: `${label} — ${securityId}`, ...over,
});
const out = (id: string, q: number, over: Partial<ShareLeg> = {}) => leg(id, -q, ISIN_CHANGE_OUT, over);
const into = (id: string, q: number, over: Partial<ShareLeg> = {}) => leg(id, q, ISIN_CHANGE_IN, over);

test("two labelled legs of one size, one place, one day are a change, and name their exact rows", () => {
  const o = out("OLD", 30), i = into("NEW", 30);
  const [change, ...rest] = isinChanges([o, i]);
  assert.equal(rest.length, 0);
  assert.deepEqual([change!.from, change!.to, change!.quantity], ["OLD", "NEW", 30]);
  assert.equal(change!.out, o);
  assert.equal(change!.in, i);
  assert.deepEqual([...isinSuccessors([o, i])], [["OLD", "NEW"]]);
});

test("the same quantity with no word that it is an ISIN change is not one", () => {
  const bare = (id: string, q: number, d: string) => ({
    date: "2026-08-19", accountId: "a", securityId: id, quantity: q, movement: "transfer" as const, description: d,
  });
  assert.equal(isinChanges([bare("A", -10, "Transfer out"), bare("B", 10, "Transfer in")]).length, 0);
  assert.equal(isinChanges([bare("A", -10, "Transfer out"), bare("B", 10, "Spin-off — B")]).length, 0);
  // No description at all, which is every row a source never classified.
  assert.equal(isinChanges([
    { date: "2026-08-19", accountId: "a", securityId: "A", quantity: -10, movement: "transfer" },
    { date: "2026-08-19", accountId: "a", securityId: "B", quantity: 10, movement: "transfer" },
  ]).length, 0);
  // One leg labelled and the other not.
  assert.equal(isinChanges([out("A", 10), { ...into("B", 10), description: "Spin-off — B" }]).length, 0);
});

test("a leg whose label contradicts its sign is no leg", () => {
  assert.equal(isinChanges([leg("A", 10, ISIN_CHANGE_OUT), leg("B", -10, ISIN_CHANGE_IN)]).length, 0);
});

test("two changes of one size on one day are refused rather than paired by a coin toss", () => {
  const legs = [out("A1", 10), out("A2", 10), into("B1", 10), into("B2", 10)];
  assert.equal(isinChanges(legs).length, 0);
  // A different size on the same day does not make the other pair ambiguous.
  assert.equal(isinChanges([...legs, out("C", 7), into("D", 7)]).map((c) => c.from).join(), "C");
});

test("one account, one day, two instruments, and a transfer or a trade are not paired", () => {
  assert.equal(isinChanges([out("A", 10), into("B", 10, { accountId: "b" })]).length, 0);
  assert.equal(isinChanges([out("A", 10), into("B", 10, { date: "2026-07-03" })]).length, 0);
  assert.equal(isinChanges([out("A", 10), into("B", 10, { movement: "trade" })]).length, 0);
  assert.equal(isinChanges([out("A", 10), into("A", 10)]).length, 0, "the same instrument on both legs");
});

/* ---------------------------------------------------------------------------
   A LABEL IS NOT ENOUGH: THE POSITIONS HAVE TO SAY SO TOO.

   FOUND IN VALIDATION. The adapter labels two transfers of one size on one day as
   an ISIN change whatever else it knows, so a spin-off delivered beside an
   unrelated transfer out of a parent that stayed held was paired, and the parent's
   basis followed. A real change closes the old position and opens the new one; a
   leg that leaves the parent held, or lands on an instrument already held, is
   something else.
--------------------------------------------------------------------------- */

const buyOf = (id: string, q: number, over: Partial<ShareLeg> = {}): ShareLeg => ({
  date: "2026-01-05", accountId: "a", securityId: id, quantity: q, movement: "trade",
  description: `Buy — ${id}`, ...over,
});

test("a full out and a full in, after the position was built, is a change (a continuation)", () => {
  const legs = [buyOf("OLD", 20), buyOf("OLD", 10, { date: "2026-02-05" }), out("OLD", 30), into("NEW", 30)];
  assert.deepEqual(isinChanges(legs).map((c) => [c.from, c.to, c.quantity]), [["OLD", "NEW", 30]]);
});

test("a spin-off beside a transfer out that leaves the parent held is not a change", () => {
  const legs = [buyOf("PARENT", 100), out("PARENT", 10), into("CHILD", 10)];
  assert.equal(isinChanges(legs).length, 0, "the parent still held 90 and its basis was handed on");
  assert.equal(isinSuccessors(legs).size, 0);
});

test("a same-day sale that leaves the rest to the change still closes the position", () => {
  const legs = [buyOf("OLD", 15), buyOf("OLD", -5, { date: "2026-08-19" }), out("OLD", 10), into("NEW", 10)];
  assert.equal(isinChanges(legs).length, 1);
});

test("a leg into an instrument that already had shares is no opening of a new one", () => {
  const legs = [buyOf("OLD", 10), buyOf("NEW", 5), out("OLD", 10), into("NEW", 10)];
  assert.equal(isinChanges(legs).length, 0, "shares joined an existing position and took a cost");
});

test("shares of the same instrument in ANOTHER account do not make this account's change a spin-off", () => {
  const legs = [buyOf("OLD", 10), buyOf("OLD", 50, { accountId: "b" }), buyOf("NEW", 5, { accountId: "b" }),
    out("OLD", 10), into("NEW", 10)];
  assert.equal(isinChanges(legs).length, 1);
});
