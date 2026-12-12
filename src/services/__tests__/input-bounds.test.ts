import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { OperationRefused, sessionContext } from "@/services/operation";
import { createAccount } from "@/services/accounts";
import { createManualTransaction, replaceTransactionSplits } from "@/services/transactions";
import { getTaxYears, setTaxResidence, updateTaxDocument } from "@/services/tax";
import { stageImport } from "@/services/imports";
import { MAX_STAGED_IMPORTS } from "@/lib/input-bounds";
import { LAST, withTestPack } from "./tax-test-pack";

/* ---------------------------------------------------------------------------
   Values a caller sets, bounded where every caller passes through.

   Each test is an attack that used to work, and asserts it no longer does: the
   write is refused with a sentence that names the limit, and nothing is stored.
   The REST schema already capped some of these (a split's 50 parts, a
   transaction's 500-character description); the server actions and the session
   path skip that validator, so the Operation is the last place a bound holds
   for every caller.
--------------------------------------------------------------------------- */

withTestPack();

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `bounds-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

async function withAccount() {
  const f = await fresh();
  const account = await createAccount(f.ctx, { name: "Current", kind: "cash", currency: "EUR" });
  return { ...f, account };
}

const FAST_MS = 2_000;

/* --------------------------------- splits ----------------------------------- */

test("a split into thousands of parts is refused before anything is read or written", async () => {
  const { scope, ctx, account } = await withAccount();
  const tx = await createManualTransaction(ctx, {
    accountId: account.id, date: "2026-03-01", amount: -1_000, description: "Big shop",
  });
  const id = tx.transaction.id;
  const parts = Array.from({ length: 5_000 }, () => ({ categoryId: null, amount: -0.2 }));

  const t0 = performance.now();
  await assert.rejects(replaceTransactionSplits(ctx, { id, parts }), (e: unknown) =>
    e instanceof OperationRefused && /at most 50/.test(e.message));
  assert.ok(performance.now() - t0 < FAST_MS, "refused quickly");
  assert.equal((await scope.store.splits.list(id)).length, 0, "nothing stored");
});

test("fifty parts are allowed, and a part's note has a length limit", async () => {
  const { ctx, account } = await withAccount();
  const tx = await createManualTransaction(ctx, {
    accountId: account.id, date: "2026-03-01", amount: -100, description: "Split me",
  });
  const id = tx.transaction.id;
  const fifty = Array.from({ length: 50 }, () => ({ categoryId: null, amount: -2 }));
  await replaceTransactionSplits(ctx, { id, parts: fifty });

  await assert.rejects(
    replaceTransactionSplits(ctx, {
      id, parts: [{ categoryId: null, amount: -50, note: "x".repeat(2_001) }, { categoryId: null, amount: -50 }],
    }),
    /note/i,
  );
});

/* -------------------------------- tax year ---------------------------------- */

test("a transaction dated year 1 does not make the tax list build two thousand packs", async () => {
  const { ctx, account } = await withAccount();
  await createManualTransaction(ctx, { accountId: account.id, date: "0001-01-01", amount: -1, description: "Old" });

  const t0 = performance.now();
  const list = await getTaxYears(ctx, undefined);
  assert.ok(performance.now() - t0 < FAST_MS, "the list returns quickly");
  assert.ok(list.years.every((y) => y.year >= 1900), `the oldest year listed is ${list.years.at(-1)?.year}`);
});

test("a residence cannot be recorded for a year before 1900", async () => {
  const { ctx } = await fresh();
  await assert.rejects(
    setTaxResidence(ctx, { year: 1850, country: "DE", changedResidence: false }),
    (e: unknown) => e instanceof OperationRefused && /1900/.test(e.message),
  );
  await setTaxResidence(ctx, { year: 1900, country: "DE", changedResidence: false });
});

/* ------------------------------ free-text length ----------------------------- */

test("a tax document note longer than 2000 characters is refused; 2000 is kept", async () => {
  const { scope, ctx } = await fresh();
  await saveProfile(scope, { residence: "ZZ" });
  await setTaxResidence(ctx, { year: LAST, country: "ZZ", changedResidence: false });

  await assert.rejects(
    updateTaxDocument(ctx, { year: LAST, document: "statement", change: { note: "n".repeat(2_001) } }),
    (e: unknown) => e instanceof OperationRefused && /2000/.test(e.message),
  );
  const kept = await updateTaxDocument(ctx, { year: LAST, document: "statement", change: { note: "n".repeat(2_000) } });
  assert.equal(kept.note?.length, 2_000);
});

test("a manual transaction's description, counterparty and note are bounded like the API's", async () => {
  const { ctx, account } = await withAccount();
  const base = { accountId: account.id, date: "2026-03-01", amount: -5, description: "ok" };
  await assert.rejects(createManualTransaction(ctx, { ...base, description: "d".repeat(501) }), /500/);
  await assert.rejects(createManualTransaction(ctx, { ...base, counterparty: "c".repeat(501) }), /500/);
  await assert.rejects(createManualTransaction(ctx, { ...base, note: "n".repeat(2_001) }), /2000/);
  const ok = await createManualTransaction(ctx, { ...base, description: "d".repeat(500), note: "n".repeat(2_000) });
  assert.equal(ok.transaction.description.length, 500);
});

/* ----------------------------- staged imports ------------------------------- */

/* An ING export, as `src/api/__tests__/imports.test.ts` uses; the row varies so every file is distinct. */
const HEADER = [
  "Umsatzanzeige;Datei erstellt am: 26.07.2026 13:38", "",
  "IBAN;DE89 3704 0044 0532 0130 00", "Kontoname;Girokonto", "Bank;ING", "Kunde;Erika Beispiel",
  "Zeitraum;01.01.2026 - 26.07.2026", "Saldo;1.000,00;EUR", "",
  "Sortierung;Datum absteigend", "",
  "In der CSV-Datei finden Sie alle bereits gebuchten Umsätze.", "",
  "Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung",
];
const CSV = (n: number) => new Uint8Array(Buffer.from([
  ...HEADER,
  `14.07.2026;14.07.2026;Kiosk ${n};Lastschrift;Kauf ${n};1.000,00;EUR;-${(n + 1).toFixed(2).replace(".", ",")};EUR`,
].join("\r\n"), "latin1"));

test("a user cannot hold more than the allowed number of staged imports", async () => {
  const { ctx } = await fresh();
  const stage = (n: number) => stageImport(ctx, { fileName: `bounds-${n}.csv`, bytes: CSV(n) });

  const probe = await stage(0).catch((e) => e);
  if (probe instanceof Error) {
    // The fixture must stage; a CSV this app cannot read would make the cap untestable here.
    assert.fail(`fixture did not stage: ${probe.message}`);
  }
  for (let i = 1; i < MAX_STAGED_IMPORTS; i++) await stage(i);

  await assert.rejects(stage(MAX_STAGED_IMPORTS), (e: unknown) =>
    e instanceof OperationRefused && new RegExp(`${MAX_STAGED_IMPORTS}`).test(e.message));
});

test("the cap is per user: another user can still stage", async () => {
  const a = await fresh();
  const b = await fresh();
  for (let i = 0; i < MAX_STAGED_IMPORTS; i++) await stageImport(a.ctx, { fileName: `a-${i}.csv`, bytes: CSV(i) });
  await stageImport(b.ctx, { fileName: "b.csv", bytes: CSV(1) });
});
