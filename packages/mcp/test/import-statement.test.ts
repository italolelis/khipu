import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMcp, textOf, unfilteredTools, type McpHarness } from "./harness";

/* ---------------------------------------------------------------------------
   `import_statement` (khipu-private#276), through `startMcp`. The statement is an INVENTED
   ING-shaped export (made-up person and IBAN), written to a temp dir as Latin-1 bytes
   like the bank sends it.

   What is pinned: a call without `confirm` stages the file and adds NOTHING; confirm
   commits exactly that staged import; re-importing an overlapping statement adds
   nothing; a changed file, a handle for other arguments and a replayed commit are
   refused; a missing path, a directory and an over-limit file are isError results; and
   a server in HTTP mode does not list the tool at all.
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

const WRITE: Parameters<typeof startMcp>[0] = { permissions: ["khipu.imports.write"] };

type Imported = {
  status: string; confirmation?: string; expires_at?: string;
  result: {
    import_id?: string; sha256?: string; source?: { id: string };
    summary?: { inserted: number; existing: number };
    inserted?: number; existing?: number;
  };
};
const body = (r: Awaited<ReturnType<McpHarness["callTool"]>>) => r.structuredContent as Imported;

const dir = mkdtempSync(join(tmpdir(), "khipu-mcp-import-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
function statement(name: string, bytes: Buffer) {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

const txCount = async (mcp: McpHarness) => (await mcp.scope.store.transactions.list({ limit: 1000 })).length;

test("PREVIEW STAGES THE FILE AND ADDS NO TRANSACTIONS; CONFIRM COMMITS EXACTLY THAT", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const path = statement("a.csv", csv(ROW_A, ROW_B, ROW_C));
    const preview = await mcp.callTool("import_statement", { path });
    assert.ok(!preview.isError, textOf(preview));
    const p = body(preview);
    assert.equal(p.status, "PREVIEW");
    assert.equal(p.result.source?.id, "ing");
    assert.equal(p.result.summary?.inserted, 3);
    assert.match(p.result.sha256 ?? "", /^[0-9a-f]{64}$/);
    assert.match(textOf(preview), /staged for 1 hour and expires/, "says a staged import expires");
    assert.ok(p.confirmation);
    assert.equal(await txCount(mcp), 0, "a preview adds nothing");
    assert.deepEqual(mcp.requests, ["GET /api/token", "POST /api/imports"]);

    const done = await mcp.callTool("import_statement", { path, confirm: p.confirmation });
    assert.ok(!done.isError, textOf(done));
    assert.equal(body(done).status, "COMMITTED");
    assert.deepEqual([body(done).result.inserted, body(done).result.existing], [3, 0]);
    assert.equal(await txCount(mcp), 3);
    assert.equal(mcp.requests.at(-1), `POST /api/imports/${p.result.import_id}/commit`);
  } finally { await mcp.close(); }
});

test("RE-IMPORTING AN OVERLAPPING STATEMENT ADDS ONLY WHAT IS NEW, AND AN IDENTICAL ONE NOTHING", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const first = statement("first.csv", csv(ROW_A, ROW_B, ROW_C));
    const p1 = body(await mcp.callTool("import_statement", { path: first }));
    await mcp.callTool("import_statement", { path: first, confirm: p1.confirmation });

    const second = statement("second.csv", csv(ROW_D, ROW_A, ROW_B, ROW_C));
    const p2 = body(await mcp.callTool("import_statement", { path: second }));
    assert.equal(p2.result.summary?.inserted, 1);
    const d2 = body(await mcp.callTool("import_statement", { path: second, confirm: p2.confirmation }));
    assert.deepEqual([d2.result.inserted, d2.result.existing], [1, 3]);
    assert.equal(await txCount(mcp), 4);

    const p3 = body(await mcp.callTool("import_statement", { path: first }));
    assert.equal(p3.result.summary?.inserted, 0);
    const d3 = body(await mcp.callTool("import_statement", { path: first, confirm: p3.confirmation }));
    assert.deepEqual([d3.result.inserted, d3.result.existing], [0, 3]);
    assert.equal(await txCount(mcp), 4);
  } finally { await mcp.close(); }
});

test("A CONFIRMATION IS REFUSED WHEN THE FILE CHANGED, THE ARGUMENTS DIFFER, OR ANOTHER TOKEN PRESENTS IT", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const path = statement("b.csv", csv(ROW_A, ROW_B));
    const p = body(await mcp.callTool("import_statement", { path }));

    const other = statement("c.csv", csv(ROW_A, ROW_B));
    const wrongPath = await mcp.callTool("import_statement", { path: other, confirm: p.confirmation });
    assert.equal(wrongPath.isError, true);
    assert.match(textOf(wrongPath), /nothing was (written|imported)/i);

    writeFileSync(path, csv(ROW_A, ROW_B, ROW_C));
    const changed = await mcp.callTool("import_statement", { path, confirm: p.confirmation });
    assert.equal(changed.isError, true);
    assert.match(textOf(changed), /changed/);

    const tampered = await mcp.callTool("import_statement", { path, confirm: `${p.confirmation}x` });
    assert.equal(tampered.isError, true);
    assert.equal(await txCount(mcp), 0);

    const stranger = await startMcp(WRITE);
    try {
      writeFileSync(path, csv(ROW_A, ROW_B));
      const foreign = await stranger.callTool("import_statement", { path, confirm: p.confirmation });
      assert.equal(foreign.isError, true);
    } finally { await stranger.close(); }
  } finally { await mcp.close(); }
});

test("A CONFIRMATION EXPIRES WITH THE STAGED IMPORT, AND A SECOND CONFIRM COMMITS NOTHING MORE", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const path = statement("d.csv", csv(ROW_A, ROW_B, ROW_C));
    const stale = body(await mcp.callTool("import_statement", { path }));
    mcp.advance(61 * 60 * 1000);
    const late = await mcp.callTool("import_statement", { path, confirm: stale.confirmation });
    assert.equal(late.isError, true);
    assert.match(textOf(late), /expired/);

    const fresh = body(await mcp.callTool("import_statement", { path }));
    await mcp.callTool("import_statement", { path, confirm: fresh.confirmation });
    const again = await mcp.callTool("import_statement", { path, confirm: fresh.confirmation });
    if (!again.isError) assert.deepEqual([body(again).result.inserted], [3], "a replay answers as the first did");
    assert.equal(await txCount(mcp), 3);
  } finally { await mcp.close(); }
});

test("AN IMPORT HANDLE LIVES NO LONGER THAN ANY OTHER WRITE'S: TEN MINUTES, NOT THE STAGED HOUR", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const path = statement("e.csv", csv(ROW_A, ROW_B, ROW_C));
    const preview = body(await mcp.callTool("import_statement", { path }));
    mcp.advance(11 * 60 * 1000);
    const late = await mcp.callTool("import_statement", { path, confirm: preview.confirmation });
    assert.equal(late.isError, true);
    assert.match(textOf(late), /expired/);
    assert.equal(await txCount(mcp), 0);
  } finally { await mcp.close(); }
});

test("A PATH THAT DOES NOT EXIST, IS NOT A FILE, OR IS OVER THE LIMIT IS AN isError RESULT", async () => {
  const mcp = await startMcp(WRITE);
  try {
    const missing = await mcp.callTool("import_statement", { path: join(dir, "nope.csv") });
    assert.equal(missing.isError, true);
    assert.match(textOf(missing), /does not exist/);

    mkdirSync(join(dir, "folder"), { recursive: true });
    const folder = await mcp.callTool("import_statement", { path: join(dir, "folder") });
    assert.equal(folder.isError, true);
    assert.match(textOf(folder), /not a regular file/);

    const big = statement("huge.csv", Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));
    const huge = await mcp.callTool("import_statement", { path: big });
    assert.equal(huge.isError, true);
    assert.match(textOf(huge), /limit is 10 MB/);
    assert.deepEqual(mcp.requests, ["GET /api/token"], "refused before any request");
  } finally { await mcp.close(); }
});

test("A RELATIVE PATH IS RESOLVED AGAINST THE WORKING DIRECTORY", async () => {
  const mcp = await startMcp(WRITE);
  try {
    statement("rel.csv", csv(ROW_A));
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      const r = await mcp.callTool("import_statement", { path: "rel.csv" });
      assert.ok(!r.isError, textOf(r));
    } finally { process.chdir(cwd); }
  } finally { await mcp.close(); }
});

test("THE TOOL CARRIES ALL FOUR ANNOTATIONS AND IS NOT LISTED IN HTTP MODE", async () => {
  const stdio = await startMcp(WRITE);
  const http = await startMcp({ ...WRITE, mode: "http" });
  try {
    const tool = (await stdio.client.listTools()).tools.find((t) => t.name === "import_statement");
    assert.deepEqual(tool?.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.ok(tool?.outputSchema);
    const names = (await http.client.listTools()).tools.map((t) => t.name);
    assert.ok(names.length > 0 && !names.includes("import_statement"));
  } finally { await stdio.close(); await http.close(); }
});

test("A TOKEN WITHOUT imports.write GETS THE API'S 403 NAMING THE PERMISSION", async () => {
  const mcp = await startMcp({ permissions: ["khipu.read"], tools: unfilteredTools() });
  try {
    const r = await mcp.callTool("import_statement", { path: statement("e.csv", csv(ROW_A)) });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /khipu\.imports\.write/);
  } finally { await mcp.close(); }
});
