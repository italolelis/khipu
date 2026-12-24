import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import { createAccount } from "@/services/accounts";
import { createManualTransaction } from "@/services/transactions";
import {
  getTaxPack, getTaxYears, setTaxResidence, updateTaxDocument, updateTaxLine,
} from "@/services/tax";
import { LAST, OPEN, withTestPack } from "./tax-test-pack";
import { lineNumberText } from "@/lib/tax/pack";

/* ---------------------------------------------------------------------------
   THE TAX SERVICE, THROUGH ITS OPERATIONS (#46, ADR-0036).

   Germany declares its forms with no lines yet, so the filing behaviour is
   exercised against the TEST PACK in `./tax-test-pack.ts`. What is asserted is what a reader sees: a
   line's figure and provenance, an override beside the derived figure, ticks
   that persist, a withheld reason, and the refusals.
--------------------------------------------------------------------------- */

withTestPack();

async function fresh(residence: string | null = "ZZ") {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tax-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence });
  return { scope, ctx: sessionContext(scope) };
}

const known = async (ctx: ReturnType<typeof sessionContext>, year: number) => {
  const p = await getTaxPack(ctx, { year });
  assert.equal(p.kind, "PACK", JSON.stringify(p));
  return p;
};

/* ------------------------------ residence ------------------------------- */

test("a country with no forms has no pack, and says so", async () => {
  const { ctx } = await fresh("PT");
  const p = await getTaxPack(ctx, { year: OPEN });
  assert.equal(p.kind, "NONE");
  assert.equal(p.state, "NO_FORMS");
  assert.equal(p.why, "NO_FORMS");
  assert.equal(p.reason, "No tax forms for Portugal yet");
});

test("the open year falls back to the profile's residence, and Germany declares its five forms with no lines", async () => {
  const { ctx } = await fresh("DE");
  const p = await known(ctx, OPEN);
  assert.equal(p.state, "OPEN");
  assert.equal(p.provisional, true);
  assert.equal(p.country.code, "DE");
  assert.deepEqual(p.forms.map((f) => f.name), ["Anlage KAP", "Anlage KAP-INV", "Anlage SO", "Anlage V", "Anlage N"]);
  assert.equal(p.total, 0);
  assert.equal(p.entered, 0);
});

test("an earlier year with no residence recorded has no pack", async () => {
  const { ctx } = await fresh();
  const p = await getTaxPack(ctx, { year: LAST });
  assert.equal(p.kind, "NONE");
  assert.equal(p.why, "NO_RESIDENCE");
  assert.match(p.reason, new RegExp(`${LAST}`));
});

test("a recorded residence builds that year's pack, and a year of moving is unsupported", async () => {
  const { ctx } = await fresh();
  await setTaxResidence(ctx, { year: LAST, country: "ZZ", changedResidence: false });
  const p = await known(ctx, LAST);
  assert.equal(p.state, "PREPARING");
  assert.equal(p.provisional, false);

  await setTaxResidence(ctx, { year: LAST, country: "ZZ", changedResidence: true });
  const moved = await getTaxPack(ctx, { year: LAST });
  assert.equal(moved.kind, "NONE");
  assert.equal(moved.why, "CHANGED_RESIDENCE");
  /* Unsupported shows no figures: nothing but the reason. */
  assert.equal("forms" in moved, false);
});

test("a residence that is not a country code, or a year not yet begun, is refused", async () => {
  const { ctx } = await fresh();
  await assert.rejects(() => setTaxResidence(ctx, { year: LAST, country: "Germany", changedResidence: false }), OperationRefused);
  await assert.rejects(() => setTaxResidence(ctx, { year: OPEN + 1, country: "DE", changedResidence: false }), OperationRefused);
  await assert.rejects(() => getTaxPack(ctx, { year: OPEN + 1 }), OperationNotFound);
});

/* --------------------------------- lines -------------------------------- */

test("each line carries its derived figure or its reason, and an absent line is left off", async () => {
  const { ctx } = await fresh();
  await setTaxResidence(ctx, { year: LAST, country: "ZZ", changedResidence: false });
  const p = await known(ctx, LAST);
  const lines = p.forms.flatMap((f) => f.lines);
  assert.deepEqual(lines.map((l) => l.key), ["a-known", "a-withheld", "a-year-end"]);

  const k = lines.find((l) => l.key === "a-known")!;
  assert.equal(k.figure, 120);
  assert.equal(k.provenance, "DERIVED");
  assert.equal(k.line, 7);
  assert.equal(k.official, "Bekannte Zeile");
  assert.equal(k.authority, "§1 Test");

  const w = lines.find((l) => l.key === "a-withheld")!;
  assert.equal(w.figure, null);
  assert.equal(w.provenance, "WITHHELD");
  assert.equal(w.derived.kind === "withheld" && w.derived.causes.map((c) => c.text).join(" "), "The broker reports no tax.");
  assert.equal(w.needsReader, true);

  assert.equal(p.forms.find((f) => f.key === "A")!.needsReader, 1);
  assert.equal(p.forms.find((f) => f.key === "B")!.lines.length, 0);
  assert.equal(p.total, 3);
  assert.equal(p.ready, 2);
});

test("a year whose layout is not declared has no number of its own, and carries last year's apart, labelled with its year", async () => {
  const { ctx } = await fresh();
  const p = await known(ctx, OPEN);
  const k = p.forms[0]!.lines.find((l) => l.key === "a-known")!;
  assert.equal(k.figure, 80);
  assert.equal(k.line, null, "never last year's number as this year's");
  assert.equal(k.official, null);
  assert.deepEqual(k.earlier, { year: LAST, line: 7 }, "the latest earlier form's number, as a hint");
  assert.equal(lineNumberText(k), `Line 7 on the ${LAST} form`);
  const none = p.forms[0]!.lines.find((l) => l.key === "a-withheld")!;
  assert.equal(none.earlier, null);
  assert.equal(lineNumberText(none), "", "no earlier number: nothing, not an admission as a headline");
  await setTaxResidence(ctx, { year: LAST, country: "ZZ", changedResidence: false });
  const last = (await known(ctx, LAST)).forms[0]!.lines.find((l) => l.key === "a-known")!;
  assert.equal(last.line, 7);
  assert.equal(last.earlier, null);
});

test("in the open year a line resting on 31 December is withheld until the year ends", async () => {
  const { ctx } = await fresh();
  await setTaxResidence(ctx, { year: LAST, country: "ZZ", changedResidence: false });
  const open = (await known(ctx, OPEN)).forms[0]!.lines.find((l) => l.key === "a-year-end")!;
  assert.equal(open.provenance, "WITHHELD");
  assert.match(open.derived.kind === "withheld" ? open.derived.causes.map((c) => c.text).join(" ") : "", new RegExp(`end of ${OPEN}`));
  assert.equal(open.needsReader, false);
  const ended = (await known(ctx, LAST)).forms[0]!.lines.find((l) => l.key === "a-year-end")!;
  assert.equal(ended.figure, 7);
});

test("a tick persists, and undoing it is a tick too", async () => {
  const { ctx } = await fresh();
  await updateTaxLine(ctx, { year: OPEN, line: "a-known", change: { entered: true } });
  let p = await known(ctx, OPEN);
  assert.equal(p.entered, 1);
  assert.equal(p.forms[0]!.entered, 1);
  assert.equal(p.forms[0]!.lines.find((l) => l.key === "a-known")!.entered, true);

  await updateTaxLine(ctx, { year: OPEN, line: "a-known", change: { entered: false } });
  p = await known(ctx, OPEN);
  assert.equal(p.entered, 0);
});

test("a Line override outranks the derived figure and keeps it beside; clearing it restores Khipu's", async () => {
  const { ctx } = await fresh();
  await updateTaxLine(ctx, { year: OPEN, line: "a-known", change: { entered: true } });
  await updateTaxLine(ctx, { year: OPEN, line: "a-known", change: { override: 95.5 } });
  let l = (await known(ctx, OPEN)).forms[0]!.lines.find((x) => x.key === "a-known")!;
  assert.equal(l.figure, 95.5);
  assert.equal(l.provenance, "OVERRIDE");
  assert.equal(l.derived.kind === "known" && l.derived.value, 80);
  /* An override does not untick the line: the two are separate facts. */
  assert.equal(l.entered, true);

  await updateTaxLine(ctx, { year: OPEN, line: "a-known", change: { override: null } });
  l = (await known(ctx, OPEN)).forms[0]!.lines.find((x) => x.key === "a-known")!;
  assert.equal(l.figure, 80);
  assert.equal(l.provenance, "DERIVED");
  assert.equal(l.entered, true);
});

test("an override on a withheld line fills it, and it no longer needs the reader", async () => {
  const { ctx } = await fresh();
  await updateTaxLine(ctx, { year: OPEN, line: "a-withheld", change: { override: 12 } });
  const l = (await known(ctx, OPEN)).forms[0]!.lines.find((x) => x.key === "a-withheld")!;
  assert.equal(l.figure, 12);
  assert.equal(l.needsReader, false);
  assert.equal(l.derived.kind, "withheld");
});

test("a line the pack does not declare, or a figure that is not one, is refused", async () => {
  const { ctx } = await fresh();
  await assert.rejects(() => updateTaxLine(ctx, { year: OPEN, line: "nope", change: { entered: true } }), OperationNotFound);
  await assert.rejects(() => updateTaxLine(ctx, { year: OPEN, line: "a-known", change: { override: Number.NaN } }), OperationRefused);
  await assert.rejects(() => updateTaxLine(ctx, { year: OPEN, line: "a-known", change: {} }), OperationRefused);
});

test("a year with no pack takes no marks", async () => {
  const { ctx } = await fresh("PT");
  await assert.rejects(() => updateTaxLine(ctx, { year: OPEN, line: "a-known", change: { entered: true } }), OperationRefused);
});

/* ------------------------------- documents ------------------------------ */

test("the checklist comes from the lines the pack has, and a tick and a note persist", async () => {
  const { ctx } = await fresh();
  let p = await known(ctx, OPEN);
  /* The lease backs only the absent letting line, so it is not asked for. */
  assert.deepEqual(p.documents.map((d) => d.key), ["statement"]);
  assert.deepEqual(p.documents[0]!.lines, ["a-known", "a-withheld"]);

  await updateTaxDocument(ctx, { year: OPEN, document: "statement", change: { gathered: true } });
  await updateTaxDocument(ctx, { year: OPEN, document: "statement", change: { note: "In the blue folder" } });
  p = await known(ctx, OPEN);
  assert.equal(p.documents[0]!.gathered, true);
  assert.equal(p.documents[0]!.note, "In the blue folder");

  await updateTaxDocument(ctx, { year: OPEN, document: "statement", change: { note: "  " } });
  assert.equal((await known(ctx, OPEN)).documents[0]!.note, null);
  await assert.rejects(() => updateTaxDocument(ctx, { year: OPEN, document: "nope", change: { gathered: true } }), OperationNotFound);
});

/* ------------------------------ boundaries ------------------------------ */

test("another reader's scope sees nothing: not their residence, ticks, overrides or notes", async () => {
  const mine = await fresh();
  const theirs = await fresh();
  await setTaxResidence(theirs.ctx, { year: LAST, country: "ZZ", changedResidence: false });
  await updateTaxLine(theirs.ctx, { year: OPEN, line: "a-known", change: { entered: true, override: 1 } });
  await updateTaxDocument(theirs.ctx, { year: OPEN, document: "statement", change: { gathered: true, note: "theirs" } });

  assert.equal((await getTaxPack(mine.ctx, { year: LAST })).kind, "NONE");
  const p = await known(mine.ctx, OPEN);
  const l = p.forms[0]!.lines.find((x) => x.key === "a-known")!;
  assert.equal(l.entered, false);
  assert.equal(l.override, null);
  assert.equal(p.documents[0]!.gathered, false);
  assert.equal(p.documents[0]!.note, null);
});

/* --------------------------------- years -------------------------------- */

test("the Tax years run from the first year with transactions to the open year, newest first", async () => {
  const { ctx } = await fresh();
  const acct = await createAccount(ctx, { name: "Current", kind: "cash", currency: "EUR" });
  await createManualTransaction(ctx, { accountId: acct.id, date: `${OPEN - 2}-06-01`, amount: -10, description: "Bread" });
  await setTaxResidence(ctx, { year: LAST, country: "ZZ", changedResidence: false });
  await setTaxResidence(ctx, { year: OPEN - 2, country: "PT", changedResidence: false });
  await updateTaxLine(ctx, { year: LAST, line: "a-known", change: { entered: true } });

  const y = await getTaxYears(ctx, undefined);
  assert.equal(y.openYear, OPEN);
  assert.deepEqual(y.years.map((r) => r.year), [OPEN, LAST, OPEN - 2]);
  assert.deepEqual(y.years.map((r) => r.state), ["OPEN", "PREPARING", "NO_FORMS"]);
  const last = y.years[1]!;
  assert.equal(last.entered, 1);
  assert.equal(last.total, 3);
  assert.equal(y.years[2]!.reason, "No tax forms for Portugal yet");
  /* The year being prepared is the newest one that has ended. */
  assert.equal(y.leading, LAST);
});

test("A YEAR WITH NO RESIDENCE, OR A MOVE, IS ITS OWN STATE, NOT 'NO FORMS' (US63)", async () => {
  /* "No forms" says Khipu lacks the country; these two say the reader has a step
     to take, or a year Khipu does not prepare. Each reads as what it is. */
  const { ctx } = await fresh();
  const acct = await createAccount(ctx, { name: "Current", kind: "cash", currency: "EUR" });
  await createManualTransaction(ctx, { accountId: acct.id, date: `${OPEN - 2}-06-01`, amount: -10, description: "Bread" });
  await setTaxResidence(ctx, { year: LAST, country: "ZZ", changedResidence: true });
  const y = await getTaxYears(ctx, undefined);
  assert.deepEqual(y.years.map((r) => r.state), ["OPEN", "CHANGED_RESIDENCE", "NO_RESIDENCE"]);
  assert.equal((await getTaxPack(ctx, { year: OPEN - 2 })).state, "NO_RESIDENCE");
});

test("with nothing imported, the open year alone is listed", async () => {
  const { ctx } = await fresh();
  const y = await getTaxYears(ctx, undefined);
  assert.deepEqual(y.years.map((r) => r.year), [OPEN]);
  assert.equal(y.leading, OPEN);
});
