import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   AN IMPORT CATEGORISES NOTHING BY ITSELF (#178, ADR-0043). Until #178 a committed
   import started `sortUncategorised` in the background, which asked the reader's
   model for patterns and wrote the confident ones as unconfirmed Rules. Khipu calls
   no model now, so the uncategorised rows an import leaves stay exactly that until
   the reader (or an agent holding their token, through `create_rule`) files them.

   The test gives the old trigger everything it needed (AI on, an OpenRouter key, rows
   left uncategorised, a session that holds every Permission) and asserts the outcome
   a reader would see: no Rule, nothing filed, no categorisation call, no job held for
   review. The model client is replaced so a regression would be counted, not billed.
   Only the RULE-PROPOSAL schema is counted: the import also refreshes cached advice,
   which is another model call that #179 removes and not this ticket's to assert.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ef".repeat(32);

/** The schemas the model was asked to answer, by name. */
const asked: string[] = [];
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async (o: { schema?: { name?: string } }) => {
      asked.push(o.schema?.name ?? "");
      return {
        model: "stub/model", promptTokens: 1, completionTokens: 1, costUsd: 0.001, generationId: null,
        data: { proposals: [{
          kind: "contains", value: "Kiosk", category: "Food", bucket: "variable",
          confidence: "high", reasoning: "a kiosk", matches: ["Kiosk"],
        }] },
      };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { scopeFor } = await import("@/lib/scope");
const { sessionContext } = await import("@/services/operation");
const { stageImport, commitStagedImport } = await import("@/services/imports");
const { saveCredentials } = await import("@/lib/sources/credentials");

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

test("A COMMITTED IMPORT WRITES NO RULE, FILES NOTHING AND CALLS NO MODEL, EVEN WITH AI ON AND A KEY STORED", async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `noauto-${scope.userId}@example.invalid` });
  await scope.store.categories.create({ name: "Food", slug: "food", bucket: "variable" });
  await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  const ctx = sessionContext(scope);

  const bytes = new Uint8Array(Buffer.from([...HEADER, ...ROWS].join("\r\n"), "latin1"));
  const staged = await stageImport(ctx, { fileName: "Umsatzanzeige_DE02_20260726.csv", bytes });
  await commitStagedImport(ctx, { id: staged.id });
  /* The old trigger did not wait; give anything started in the background time to land. */
  await new Promise((r) => setTimeout(r, 50));

  assert.ok((await scope.store.reports.uncategorisedTransactions()).length >= 2, "the import's rows stay uncategorised");
  assert.deepEqual(await scope.store.rules.list(), [], "no Rule was written");
  assert.ok(!asked.includes("rule_proposals"), "the model was asked for rules");
  assert.ok(
    !(await scope.store.jobs.listRecent(20)).some((j) => j.kind.startsWith("ai-")),
    "no model job was started or held",
  );
});
