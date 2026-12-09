import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { JURISDICTIONS } from "@/lib/tax/jurisdictions";
import type { FormsPack, Jurisdiction } from "@/lib/tax/types";
import { OperationRefused, sessionContext } from "@/services/operation";
import { createAccount } from "@/services/accounts";
import { createManualTransaction } from "@/services/transactions";
import { getTaxPack, getTaxYears, setTaxResidence, updateTaxFiling, updateTaxLine } from "@/services/tax";
import { LAST, OPEN, TEST_FORMS } from "./tax-test-pack";

/* ---------------------------------------------------------------------------
   FILED SNAPSHOTS, THROUGH THE TAX OPERATIONS (#51, ADR-0008).

   The test pack's figures are fixed, and "a correction arrives" needs a figure
   that moves, so this file registers its own pack, "ZY", whose `a-known` line
   reads a variable the test changes. That is what an import does to a real line:
   the rule is the same and the transactions under it differ. Invented figures.
--------------------------------------------------------------------------- */

let interest = 80;

const FORMS: FormsPack = {
  ...TEST_FORMS,
  lines: TEST_FORMS.lines.map((l) => l.key !== "a-known" ? l : {
    ...l,
    rule: { authority: "§1 Test", derive: () => ({ kind: "known" as const, value: interest, workings: ["Summed"], sources: [] }) },
  }),
  lineMaps: { [LAST]: { "a-known": { line: 7, official: "Bekannte Zeile" } } },
};
const PACK: Jurisdiction = {
  code: "ZY", name: "Testland Two", currency: "EUR", locale: "en-GB", brief: "", allowances: [],
  reviewedYear: 2026, fields: [], forms: FORMS,
};
before(() => { JURISDICTIONS.push(PACK); });
after(() => { JURISDICTIONS.splice(JURISDICTIONS.indexOf(PACK), 1); });

async function fresh() {
  interest = 80;
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `filed-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence: "ZY" });
  const ctx = sessionContext(scope);
  await setTaxResidence(ctx, { year: LAST, country: "ZY", changedResidence: false });
  /* Some history in the year, so the years list reaches back to it. */
  const acct = await createAccount(ctx, { name: "Current", kind: "cash", currency: "EUR" });
  await createManualTransaction(ctx, { accountId: acct.id, date: `${LAST}-06-01`, amount: -10, description: "Bread" });
  return { scope, ctx };
}

const pack = async (ctx: ReturnType<typeof sessionContext>, year = LAST) => {
  const p = await getTaxPack(ctx, { year });
  assert.equal(p.kind, "PACK");
  if (p.kind !== "PACK") throw new Error("unreachable");
  return p;
};
const lineOf = (p: Awaited<ReturnType<typeof pack>>, key: string) =>
  p.forms.flatMap((f) => f.lines).find((l) => l.key === key)!;

test("a pack that is not filed has no filing and no change on any line", async () => {
  const { ctx } = await fresh();
  const p = await pack(ctx);
  assert.equal(p.state, "PREPARING");
  assert.equal(p.filing, null);
  assert.ok(p.forms.flatMap((f) => f.lines).every((l) => l.sinceFiling === null));
});

test("marking Filed stores the inputs, shows no change, and the years list says Filed", async () => {
  const { ctx } = await fresh();
  const out = await updateTaxFiling(ctx, { year: LAST, filed: true });
  assert.equal(out.filed, true);
  assert.match(out.filedOn ?? "", /^\d{4}-\d{2}-\d{2}$/);

  const p = await pack(ctx);
  assert.equal(p.state, "FILED");
  assert.equal(p.filing?.filedOn, out.filedOn);
  assert.equal(p.filing?.changed, 0);
  assert.equal(lineOf(p, "a-known").sinceFiling, null);

  const years = await getTaxYears(ctx, undefined);
  const row = years.years.find((r) => r.year === LAST)!;
  assert.equal(row.state, "FILED");
  assert.equal(row.filedOn, out.filedOn);
  assert.equal(row.changedSinceFiling, 0);
  /* Nothing left to prepare: the open year does not take the lead, the list says "All filed". */
  assert.equal(years.leading, null);
});

test("a correction that moves a figure after filing shows on that line only, and unfiling clears it", async () => {
  const { ctx } = await fresh();
  await updateTaxFiling(ctx, { year: LAST, filed: true });

  interest = 95.5; // a broker's corrected statement is imported
  const p = await pack(ctx);
  assert.deepEqual(lineOf(p, "a-known").sinceFiling, { was: 80, added: false });
  assert.equal(lineOf(p, "a-known").figure, 95.5);
  assert.equal(lineOf(p, "a-withheld").sinceFiling, null);
  assert.equal(p.filing?.changed, 1);
  /* US61: the years list says so too, so a filed year that moved is visible without opening it. */
  assert.equal((await getTaxYears(ctx, undefined)).years.find((r) => r.year === LAST)?.changedSinceFiling, 1);

  await updateTaxFiling(ctx, { year: LAST, filed: false });
  const after = await pack(ctx);
  assert.equal(after.state, "PREPARING");
  assert.equal(after.filing, null);
  assert.equal(lineOf(after, "a-known").sinceFiling, null);
  const unfiled = (await getTaxYears(ctx, undefined)).years.find((r) => r.year === LAST);
  assert.equal(unfiled?.filedOn, null);
  assert.equal(unfiled?.changedSinceFiling, null);
});

test("a figure that moves back is not a change, and a float's last bit is not one either", async () => {
  const { ctx } = await fresh();
  interest = 0.1 + 0.2;
  await updateTaxFiling(ctx, { year: LAST, filed: true });
  interest = 0.3;
  assert.equal(lineOf(await pack(ctx), "a-known").sinceFiling, null);
  interest = 1;
  assert.notEqual(lineOf(await pack(ctx), "a-known").sinceFiling, null);
  interest = 0.3;
  assert.equal((await pack(ctx)).filing?.changed, 0);
});

test("the reader's own Line override after filing is a change, with the filed figure kept", async () => {
  const { ctx } = await fresh();
  await updateTaxFiling(ctx, { year: LAST, filed: true });
  await updateTaxLine(ctx, { year: LAST, line: "a-known", change: { override: 50 } });
  const l = lineOf(await pack(ctx), "a-known");
  assert.deepEqual(l.sinceFiling, { was: 80, added: false });
  assert.equal(l.figure, 50);
});

test("a withheld line that gains a figure, and a line that disappears, are both changes", async () => {
  const { ctx } = await fresh();
  await updateTaxFiling(ctx, { year: LAST, filed: true });
  await updateTaxLine(ctx, { year: LAST, line: "a-withheld", change: { override: 12 } });
  assert.deepEqual(lineOf(await pack(ctx), "a-withheld").sinceFiling, { was: null, added: false });

  /* The line the filing carried is absent now: it must not vanish without a word. */
  const gone = FORMS.lines.find((l) => l.key === "a-known")!;
  const original = gone.rule.derive;
  gone.rule.derive = () => ({ kind: "absent" });
  try {
    const p = await pack(ctx);
    assert.deepEqual(p.filing?.removed, [{ key: "a-known", plain: "Known line", was: 80 }]);
    assert.equal(p.filing?.changed, 2);
  } finally {
    gone.rule.derive = original;
  }
});

test("filing again takes a new snapshot, so the corrected figure becomes the baseline", async () => {
  const { ctx } = await fresh();
  await updateTaxFiling(ctx, { year: LAST, filed: true });
  interest = 95.5;
  assert.equal((await pack(ctx)).filing?.changed, 1);
  await updateTaxFiling(ctx, { year: LAST, filed: true });
  assert.equal((await pack(ctx)).filing?.changed, 0);
});

test("the open year cannot be filed, a year with no pack cannot, and unfiling what is not filed is a no-op", async () => {
  const { ctx } = await fresh();
  await assert.rejects(updateTaxFiling(ctx, { year: OPEN, filed: true }), OperationRefused);
  await assert.rejects(updateTaxFiling(ctx, { year: LAST - 3, filed: true }), OperationRefused);
  const out = await updateTaxFiling(ctx, { year: LAST, filed: false });
  assert.deepEqual(out, { year: LAST, filed: false, filedOn: null });
});

test("a snapshot is the person's own", async () => {
  const a = await fresh();
  const b = await fresh();
  await updateTaxFiling(a.ctx, { year: LAST, filed: true });
  assert.equal((await pack(b.ctx)).filing, null);
});
