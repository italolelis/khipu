import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   AN IMPORT CATEGORISES NOTHING BY ITSELF (#178, ADR-0043). Until #178 a committed
   import started `sortUncategorised` in the background, which asked the reader's
   model for patterns and wrote the confident ones as unconfirmed Rules. Khipu calls
   no model now, so the uncategorised rows an import leaves stay exactly that until
   the reader (or an agent holding their token, through `create_rule`) files them.

   The test gives the old trigger what it still could (rows left uncategorised, a
   session that holds every Permission) and asserts the outcome a reader would see:
   no Rule, nothing filed, no job held for review. The model client itself is gone
   since #180, and `no-model.test.ts` is the guard that keeps it gone; this file
   keeps the outcome pinned.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ef".repeat(32);

const { scopeFor } = await import("@/lib/scope");
const { sessionContext } = await import("@/services/operation");
const { stageImport, commitStagedImport } = await import("@/services/imports");

/* An invented ING-shaped export, as in `src/api/__tests__/imports.test.ts`. */
const HEADER = [
  "Umsatzanzeige;Datei erstellt am: 26.07.2026 13:38", "",
  "IBAN;DE89 3704 0044 0532 0130 00", "Kontoname;Girokonto", "Bank;ING", "Kunde;Erika Beispiel",
  "Zeitraum;01.01.2026 - 26.07.2026", "Saldo;1.000,00;EUR", "",
  "Sortierung;Datum absteigend", "",
  "In der CSV-Datei finden Sie alle bereits gebuchten Umsätze.", "",
  "Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung",
];
const ROWS = [
  "14.07.2026;14.07.2026;Kiosk;Lastschrift;Kauf;1.000,00;EUR;-14,19;EUR",
  "10.07.2026;10.07.2026;Kiosk;Lastschrift;Kauf;1.014,19;EUR;-20,00;EUR",
];

test("A COMMITTED IMPORT WRITES NO RULE, FILES NOTHING AND STARTS NO MODEL JOB", async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `noauto-${scope.userId}@example.invalid` });
  await scope.store.categories.create({ name: "Food", slug: "food", bucket: "variable" });
  const ctx = sessionContext(scope);

  const bytes = new Uint8Array(Buffer.from([...HEADER, ...ROWS].join("\r\n"), "latin1"));
  const staged = await stageImport(ctx, { fileName: "Umsatzanzeige_DE02_20260726.csv", bytes });
  await commitStagedImport(ctx, { id: staged.id });
  /* The old trigger did not wait; give anything started in the background time to land. */
  await new Promise((r) => setTimeout(r, 50));

  assert.ok((await scope.store.reports.uncategorisedTransactions()).length >= 2, "the import's rows stay uncategorised");
  assert.deepEqual(await scope.store.rules.list(), [], "no Rule was written");
  assert.ok(
    !(await scope.store.jobs.listRecent(20)).some((j) => j.kind.startsWith("ai-")),
    "no model job was started or held",
  );
});
