import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { sessionContext } from "@/services/operation";
import { getTaxPack, setTaxResidence, updateTaxLine } from "@/services/tax";
import { CERTIFIED, withTestPack } from "./tax-test-pack";

/* ---------------------------------------------------------------------------
   CERTIFICATE LINES, THROUGH THE TAX OPERATIONS (#43, ADR-0036).

   A line that declares `figureFrom` is filled from a document the reader holds
   (a bank's Tax certificate): its figure is the reader's entry and nothing else,
   and Khipu's own sum is kept as a cross-check. What is asserted is what the
   reader sees: the ask, the figure once entered, the check against Khipu's sum,
   and that a sum Khipu cannot work out never blocks the line. The test pack's
   two certificate lines apply only in `CERTIFIED`. Invented figures only.
--------------------------------------------------------------------------- */

withTestPack();

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `cert-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence: "ZZ" });
  const ctx = sessionContext(scope);
  await setTaxResidence(ctx, { year: CERTIFIED, country: "ZZ", changedResidence: false });
  return ctx;
}
type Ctx = Awaited<ReturnType<typeof fresh>>;

async function pack(ctx: Ctx) {
  const p = await getTaxPack(ctx, { year: CERTIFIED });
  if (p.kind !== "PACK") throw new Error("no pack");
  return p;
}
const lineOf = async (ctx: Ctx, key: string) => (await pack(ctx)).forms.flatMap((f) => f.lines).find((l) => l.key === key)!;

test("A CERTIFICATE LINE WITH NO ENTRY ASKS FOR THE DOCUMENT, even when Khipu's own sum is known", async () => {
  const ctx = await fresh();
  const l = await lineOf(ctx, "c-certified");
  assert.deepEqual(l.figureFrom, { key: "certificate", label: "The bank's certificate" });
  assert.equal(l.figure, null, "Khipu's sum is never the figure on a certificate line");
  assert.equal(l.provenance, "WITHHELD");
  assert.equal(l.needsReader, true);
  assert.deepEqual(l.causes.map((c) => [c.text, c.fix?.kind, c.fix?.label]), [
    ["Copy it from the bank's certificate.", "override", "Copy it from the bank's certificate"],
  ]);
  /* Khipu's sum is kept, as the check, with nothing yet to check it against. */
  assert.equal(l.derived.kind, "known");
  assert.deepEqual(l.crossCheck, { kind: "known", khipu: 100, difference: null });

  const p = await pack(ctx);
  assert.equal(p.ready, 2, "the two ordinary known lines: a certificate line with no entry has no figure");
  assert.equal(p.forms[0]!.needsReader, 3, "the two certificate lines and the ordinary withheld one");
});

test("THE READER'S ENTRY IS THE FIGURE, and agreeing with Khipu's sum within the line's rounding is a match", async () => {
  const ctx = await fresh();
  /* The form takes whole euros here, rounded down: 100.60 copied with its cents is 100 on the form. */
  await updateTaxLine(ctx, { year: CERTIFIED, line: "c-certified", change: { override: 100.6 } });
  const l = await lineOf(ctx, "c-certified");
  assert.equal(l.figure, 100.6);
  assert.equal(l.provenance, "OVERRIDE");
  assert.equal(l.needsReader, false);
  assert.deepEqual(l.causes, []);
  assert.deepEqual(l.crossCheck, { kind: "known", khipu: 100, difference: 0 });
  assert.equal((await pack(ctx)).ready, 3, "the entry gives the line its figure");
});

test("AN ENTRY THAT DIFFERS FROM KHIPU'S SUM SAYS BY HOW MUCH, and neither figure is changed", async () => {
  const ctx = await fresh();
  await updateTaxLine(ctx, { year: CERTIFIED, line: "c-certified", change: { override: 112 } });
  const l = await lineOf(ctx, "c-certified");
  assert.equal(l.figure, 112, "the reader's figure stands: the disagreement is surfaced, not resolved");
  assert.deepEqual(l.crossCheck, { kind: "known", khipu: 100, difference: 12 });
  assert.equal(l.derived.kind === "known" && l.derived.value, 100);
});

test("A SUM KHIPU CANNOT WORK OUT DOES NOT BLOCK THE LINE: it asks for the document, and says it cannot check it", async () => {
  const ctx = await fresh();
  let l = await lineOf(ctx, "c-unchecked");
  assert.equal(l.needsReader, true);
  assert.deepEqual(l.causes.map((c) => c.fix?.label), ["Copy it from the bank's certificate"],
    "the derivation's causes are the check's, never the line's headline");
  assert.equal(l.crossCheck?.kind, "withheld");
  assert.ok(l.crossCheck?.kind === "withheld");
  assert.equal(l.crossCheck.text, "Khipu can't check it: 2 causes.");
  assert.deepEqual(l.crossCheck.causes.map((c) => c.text),
    ["An earlier year's loss is not known.", "The bank reports its tax as one figure."]);

  await updateTaxLine(ctx, { year: CERTIFIED, line: "c-unchecked", change: { override: 26.38, entered: true } });
  l = await lineOf(ctx, "c-unchecked");
  assert.equal(l.figure, 26.38);
  assert.equal(l.provenance, "OVERRIDE");
  assert.equal(l.entered, true);
  assert.equal(l.needsReader, false);
  assert.equal(l.crossCheck?.kind, "withheld", "still unchecked, and still said");
});

test("an ordinary line has no document to copy from and no cross-check, and its causes are its derivation's", async () => {
  const ctx = await fresh();
  const l = await lineOf(ctx, "a-withheld");
  assert.equal(l.figureFrom, null);
  assert.equal(l.crossCheck, null);
  assert.deepEqual(l.causes.map((c) => c.text), ["The broker reports no tax."]);
  const k = await lineOf(ctx, "a-known");
  assert.deepEqual(k.causes, []);
});
