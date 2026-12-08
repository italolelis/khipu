import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { MAX_STATEMENT_BYTES } from "@/lib/sources/upload-limit";
import { toWireStaged } from "@/api/handlers/imports";
import type { StagedImport } from "@/services/imports";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   STAGED IMPORTS OVER HTTP (khipu-private#249), through `callApi`, so every response is also
   checked against the spec.

   THE FIXTURE IS INVENTED: an ING-shaped export with a made-up person and IBAN,
   written as Latin-1 bytes like the bank sends it. Nothing here is a real
   statement.

   What is pinned: the upload is received once and the commit applies THOSE
   bytes; a dry run keeps the store as it was; a re-uploaded overlapping
   Statement adds nothing; an expired Staged Import is `404` and its bytes are
   gone; and a token never reaches another user's Staged Import.
--------------------------------------------------------------------------- */

const HEADER = [
  "Umsatzanzeige;Datei erstellt am: 26.07.2026 13:38", "",
  "IBAN;DE89 3704 0044 0532 0130 00", "Kontoname;Girokonto", "Bank;ING", "Kunde;Erika Beispiel",
  "Zeitraum;01.01.2026 - 26.07.2026", "Saldo;1.000,00;EUR", "",
  "Sortierung;Datum absteigend", "",
  "In der CSV-Datei finden Sie alle bereits gebuchten Umsätze.", "",
  "Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung",
];
const ROW_A = "14.07.2026;14.07.2026;Müller GmbH;Echtzeitüberweisung;Rechnung 42;1.000,00;EUR;-14,19;EUR";
const ROW_B = "10.07.2026;10.07.2026;Kiosk;Lastschrift;Kauf;1.014,19;EUR;-20,00;EUR";
const ROW_C = "02.01.2026;02.01.2026;Arbeitgeber AG;Gehalt/Rente;Lohn Januar;1.034,19;EUR;4.500,00;EUR";
const ROW_D = "15.07.2026;15.07.2026;Bäckerei;Lastschrift;Brot;985,00;EUR;-15,00;EUR";

const csv = (...rows: string[]) => Buffer.from([...HEADER, ...rows].join("\r\n"), "latin1");

function upload(bytes: Buffer, name = "Umsatzanzeige_DE02_20260726.csv", extra: Record<string, string> = {}) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], name, { type: "text/csv" }));
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return form;
}

async function owner(permissions: Permission[] = ["khipu.imports.write", "khipu.imports.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `imp-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, tokenId: t.id, headers: { authorization: `Bearer ${t.secret}` } };
}

type Staged = {
  id: string; file_name: string; source: { id: string; name: string };
  expires_at: string; created_at: string; dry_run?: boolean;
  preview: { summary: { inserted: number; existing: number; internal: number; uncategorised: number } };
};
type Committed = { id: string; inserted: number; existing: number; dry_run?: boolean };

const changes = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");

test("STAGE: 201 WITH LOCATION AND THE PREVIEW, BYTES KEPT, NOTHING IMPORTED YET", async () => {
  const { scope, tokenId, headers } = await owner();
  const r = await callApi("POST", "/api/imports", { headers, form: upload(csv(ROW_A, ROW_B, ROW_C)) });
  assert.equal(r.status, 201);
  const body = r.body as Staged;
  assert.equal(r.headers.get("location"), `/api/imports/${body.id}`);
  assert.equal(body.source.id, "ing");
  assert.equal(body.preview.summary.inserted, 3);
  assert.ok(Date.parse(body.expires_at) - Date.parse(body.created_at) === 3600_000, "one hour");

  assert.equal((await scope.store.accounts.list()).length, 0);
  const bytes = await scope.store.stagedImports.readBytes(body.id);
  assert.ok(bytes && Buffer.from(bytes).equals(csv(ROW_A, ROW_B, ROW_C)), "the stored bytes are the uploaded ones");

  const rows = await changes(scope);
  assert.deepEqual([rows[0].actorId, rows[0].operation, rows[0].target], [tokenId, "stageImport", `import:${body.id}`]);

  const read = await callApi("GET", `/api/imports/${body.id}`, { headers });
  assert.equal(read.status, 200);
  assert.deepEqual((read.body as Staged).preview, body.preview);
});

test("COMMIT APPLIES THE STORED BYTES, DELETES THEM, AND A SECOND COMMIT IS 404", async () => {
  const { scope, headers } = await owner();
  const staged = (await callApi("POST", "/api/imports", { headers, form: upload(csv(ROW_A, ROW_B, ROW_C)) })).body as Staged;
  const done = await callApi("POST", `/api/imports/${staged.id}/commit`, { headers });
  assert.equal(done.status, 200);
  const out = done.body as Committed;
  assert.deepEqual([out.inserted, out.existing], [3, 0]);
  assert.equal((await scope.store.accounts.list()).length, 1);
  assert.equal(await scope.store.stagedImports.readBytes(staged.id), undefined, "the bytes are deleted");
  assert.ok((await changes(scope)).some((r) => r.operation === "commitStagedImport"));

  const again = await callApi("POST", `/api/imports/${staged.id}/commit`, { headers });
  assert.equal(again.status, 404);
});

test("RE-UPLOADING AN OVERLAPPING STATEMENT ADDS ONLY WHAT IS NEW", async () => {
  const { headers } = await owner();
  const first = (await callApi("POST", "/api/imports", { headers, form: upload(csv(ROW_A, ROW_B, ROW_C)) })).body as Staged;
  await callApi("POST", `/api/imports/${first.id}/commit`, { headers });

  const second = (await callApi("POST", "/api/imports", { headers, form: upload(csv(ROW_D, ROW_A, ROW_B, ROW_C)) })).body as Staged;
  assert.equal(second.preview.summary.inserted, 1, "the preview already knows");
  const out = (await callApi("POST", `/api/imports/${second.id}/commit`, { headers })).body as Committed;
  assert.deepEqual([out.inserted, out.existing], [1, 3]);

  const same = (await callApi("POST", "/api/imports", { headers, form: upload(csv(ROW_A, ROW_B, ROW_C)) })).body as Staged;
  const none = (await callApi("POST", `/api/imports/${same.id}/commit`, { headers })).body as Committed;
  assert.deepEqual([none.inserted, none.existing], [0, 3], "re-committing an overlapping Statement adds nothing");
});

const CRYPTO_HEADER = '"Date";"Kind";"Source Amount";"Source Unit";"Target Amount";"Target Unit";"Target Price";"Target Price Unit";"Fee Paid";"Fee Unit"';
const BTC = '"2024-03-04";"BUY";"500";"EUR";"0.005";"BTC";"99000";"EUR";"5";"EUR"';
const ETH = '"2024-03-05";"BUY";"100";"EUR";"0.05";"ETH";"1980";"EUR";"1";"EUR"';
const cryptoCsv = (...rows: string[]) => Buffer.from([CRYPTO_HEADER, ...rows].join("\n"));

test("RE-IMPORTING THE SAME CRYPTO EXPORT REPORTS NOTHING ADDED", async () => {
  const { scope, headers } = await owner();
  const trade = cryptoCsv(BTC);
  const run = async () => {
    const staged = (await callApi("POST", "/api/imports", { headers, form: upload(trade, "crypto.csv") })).body as Staged;
    const done = await callApi("POST", `/api/imports/${staged.id}/commit`, { headers });
    return { preview: staged.preview.summary, out: done.body as Committed & { message: string } };
  };

  assert.match((await run()).out.message, /1 added, 0 already present/);
  const second = await run();
  assert.equal(second.preview.inserted, 0, "the preview already knows");
  assert.equal(second.out.inserted, 0);
  assert.match(second.out.message, /0 added, 1 already present/);
  assert.deepEqual([second.preview.existing, second.out.existing], [1, 1]);
  const [latest] = await scope.store.imports.list({ limit: 1 });
  assert.deepEqual([latest?.rowsInserted, latest?.rowsSkipped], [0, 1], "the history agrees");
});

test("THE CRYPTO PREVIEW COUNTS WHAT THE RULES LEFT INTERNAL AND UNCATEGORISED", async () => {
  const { scope, headers } = await owner();
  await scope.store.rules.create({ pattern: "BTC", marksInternal: true });
  const r = await callApi("POST", "/api/imports", { headers, form: upload(cryptoCsv(BTC, ETH), "crypto.csv") });
  const { summary } = (r.body as Staged).preview;
  assert.deepEqual([summary.internal, summary.uncategorised], [1, 1]);
});

test("DRY RUN: STAGE KEEPS NOTHING, COMMIT LEAVES THE STAGED IMPORT AND THE STORE AS THEY WERE", async () => {
  const { scope, headers } = await owner();
  const dry = await callApi("POST", "/api/imports?dry_run=true", { headers, form: upload(csv(ROW_A, ROW_B, ROW_C)) });
  assert.equal(dry.status, 201);
  assert.equal((dry.body as Staged).dry_run, true);
  assert.equal(await scope.store.stagedImports.find((dry.body as Staged).id), undefined);
  assert.equal((await changes(scope)).length, 0);

  const staged = (await callApi("POST", "/api/imports", { headers, form: upload(csv(ROW_A, ROW_B, ROW_C)) })).body as Staged;
  const rehearsal = await callApi("POST", `/api/imports/${staged.id}/commit?dry_run=true`, { headers });
  assert.equal(rehearsal.status, 200);
  assert.deepEqual([(rehearsal.body as Committed).inserted, (rehearsal.body as Committed).dry_run], [3, true]);
  assert.equal((await scope.store.accounts.list()).length, 0, "nothing imported");
  assert.ok(await scope.store.stagedImports.find(staged.id), "still there for the real commit");
  assert.equal((await changes(scope)).filter((r) => r.operation === "commitStagedImport").length, 0);

  const real = (await callApi("POST", `/api/imports/${staged.id}/commit`, { headers })).body as Committed;
  assert.equal(real.inserted, 3);
});

test("AN EXPIRED STAGED IMPORT CANNOT BE READ OR COMMITTED, AND ITS BYTES ARE GONE", async () => {
  const { scope, headers } = await owner();
  const staged = (await callApi("POST", "/api/imports", { headers, form: upload(csv(ROW_A, ROW_B, ROW_C)) })).body as Staged;
  // Age it past its hour by recreating it with a past expiry: the port stores what it is told.
  const old = await scope.store.stagedImports.create({
    fileName: "old.csv", sourceId: "ing", bytes: csv(ROW_A), preview: "{}",
    createdAt: Math.floor(Date.now() / 1000) - 7200, expiresAt: Math.floor(Date.now() / 1000) - 3600,
  });
  const commit = await callApi("POST", `/api/imports/${old.id}/commit`, { headers });
  assert.equal(commit.status, 404);
  assert.equal(await scope.store.stagedImports.readBytes(old.id), undefined, "pruned, not merely hidden");
  assert.equal((await scope.store.accounts.list()).length, 0);

  const old2 = await scope.store.stagedImports.create({
    fileName: "old2.csv", sourceId: "ing", bytes: csv(ROW_A), preview: "{}",
    createdAt: 1, expiresAt: Math.floor(Date.now() / 1000) - 1,
  });
  assert.equal((await callApi("GET", `/api/imports/${old2.id}`, { headers })).status, 404);
  assert.equal(await scope.store.stagedImports.readBytes(old2.id), undefined);
  assert.ok(await scope.store.stagedImports.find(staged.id), "a live one is untouched");
});

test("REFUSALS: TOO LARGE, NO FILE PART, UNKNOWN INSTITUTION", async () => {
  const { headers } = await owner();
  const big = await callApi("POST", "/api/imports", {
    headers, form: upload(Buffer.alloc(MAX_STATEMENT_BYTES + 1, 0x61), "huge.csv", { source_id: "ing" }),
  });
  assert.equal(big.status, 422);
  assert.match(JSON.stringify(big.body), /limit is 10 MB/);

  const noFile = new FormData();
  noFile.set("source_id", "ing");
  assert.equal((await callApi("POST", "/api/imports", { headers, form: noFile })).status, 400);

  const unknown = await callApi("POST", "/api/imports", { headers, form: upload(Buffer.from("a,b\n1,2\n"), "mystery.csv") });
  assert.equal(unknown.status, 422);
});

test("PERMISSIONS: WRITE NEEDS imports.write, READ NEEDS imports.read", async () => {
  const reader = await owner(["khipu.imports.read"]);
  assert.equal((await callApi("POST", "/api/imports", { headers: reader.headers, form: upload(csv(ROW_A)) })).status, 403);
  const writer = await owner(["khipu.imports.write"]);
  const staged = (await callApi("POST", "/api/imports", { headers: writer.headers, form: upload(csv(ROW_A, ROW_B, ROW_C)) })).body as Staged;
  assert.equal((await callApi("GET", `/api/imports/${staged.id}`, { headers: writer.headers })).status, 403);
  const all = await owner(["khipu.read"]);
  assert.equal((await callApi("POST", `/api/imports/${staged.id}/commit`, { headers: all.headers })).status, 403);
});

test("TWO-USER ISOLATION: ANOTHER USER'S TOKEN SEES AND COMMITS NOTHING OF MINE", async () => {
  const alice = await owner();
  const bob = await owner();
  const staged = (await callApi("POST", "/api/imports", { headers: alice.headers, form: upload(csv(ROW_A, ROW_B, ROW_C)) })).body as Staged;
  assert.equal((await callApi("GET", `/api/imports/${staged.id}`, { headers: bob.headers })).status, 404);
  assert.equal((await callApi("POST", `/api/imports/${staged.id}/commit`, { headers: bob.headers })).status, 404);
  assert.ok(await alice.scope.store.stagedImports.find(staged.id), "Alice's is untouched");
  assert.equal((await bob.scope.store.accounts.list()).length, 0);
  const mine = (await callApi("POST", `/api/imports/${staged.id}/commit`, { headers: alice.headers })).body as Committed;
  assert.equal(mine.inserted, 3);
});

test("AN IDEMPOTENCY-KEY REPLAYS A STAGE WITHOUT STAGING TWICE", async () => {
  const { scope, headers } = await owner();
  const k = { ...headers, "idempotency-key": "stage-1" };
  const a = await callApi("POST", "/api/imports", { headers: k, form: upload(csv(ROW_A, ROW_B, ROW_C)) });
  const b = await callApi("POST", "/api/imports", { headers: k, form: upload(csv(ROW_A, ROW_B, ROW_C)) });
  assert.equal(b.headers.get("idempotent-replayed"), "true");
  assert.equal((b.body as Staged).id, (a.body as Staged).id);
  void scope;
  const other = await callApi("POST", "/api/imports", { headers: k, form: upload(csv(ROW_D, ROW_A, ROW_B, ROW_C)) });
  assert.equal(other.status, 422, "same key, different file");
});

test("A HOLDING'S CHANGE IS A FIGURE: KNOWN WHEN THERE IS A SHARE, WITHHELD WITH A REASON WHEN NOT, NEVER NULL", () => {
  const holding = (name: string, before?: number, after?: number, deltaPct?: number) =>
    ({ name, isin: undefined, before, after, status: "changed", deltaPct });
  const plan = {
    summary: { inserted: 0, existing: 0, internal: 0, uncategorised: 0, accounts: 0, warnings: [], unknown: 0 },
    accounts: [], range: undefined, extendsHistoryTo: undefined, crypto: undefined,
    holdings: [holding("Grown", 10, 15, 50), holding("New", undefined, 5), holding("Gone", 5, undefined)],
  };
  const wire = toWireStaged({
    id: "s", fileName: "f.csv", source: { id: "x", name: "X" }, createdAt: 1, expiresAt: 2,
    preview: plan as unknown as StagedImport["preview"],
  });
  const [grown, added, gone] = wire.preview.holdings.map((h) => h.delta_pct as { status: string; value?: number; reason?: string });
  assert.deepEqual(grown, { status: "KNOWN", value: 50, provenance: "REPORTED" });
  assert.equal(added.status, "WITHHELD");
  assert.match(added.reason ?? "", /not held before/);
  assert.match(gone.reason ?? "", /not held after/);
});
