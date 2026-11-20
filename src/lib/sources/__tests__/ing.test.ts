import assert from "node:assert/strict";
import { test } from "node:test";
import { ingAdapter } from "../adapters/ing";

/* ---------------------------------------------------------------------------
   ING Umsatzanzeige CSV.

   The fixture is synthetic but byte-for-byte faithful to a real export in the
   three ways that matter and that nothing else in this codebase does:
   Windows-1252 encoding, a thirteen-line preamble before the header, and a
   header carrying the column name `Währung` TWICE.

   Written as Latin-1 bytes on purpose. A fixture stored as a UTF-8 string
   would pass whatever the adapter did about encoding, which is precisely the
   bug worth testing for.
--------------------------------------------------------------------------- */

const FILE = [
  "Umsatzanzeige;Datei erstellt am: 26.07.2026 13:38",
  "",
  "IBAN;DE89 3704 0044 0532 0130 00",
  "Kontoname;Girokonto",
  "Bank;ING",
  "Kunde;Test Person",
  "Zeitraum;01.01.2026 - 26.07.2026",
  "Saldo;86.318,47;EUR",
  "",
  "Sortierung;Datum absteigend",
  "",
  "In der CSV-Datei finden Sie alle bereits gebuchten Umsätze.",
  "",
  "Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung",
  // Newest first, as ING exports it.
  "14.07.2026;14.07.2026;Müller GmbH;Echtzeitüberweisung;Rechnung 42;86.318,47;EUR;-14,19;EUR",
  // Same day, SAME amount as the row below — distinguished only by the balance.
  "10.07.2026;10.07.2026;Kiosk;Lastschrift;Kauf;86.332,66;EUR;-20,00;EUR",
  "10.07.2026;10.07.2026;Kiosk;Lastschrift;Kauf;86.352,66;EUR;-20,00;EUR",
  "02.01.2026;02.01.2026;Arbeitgeber AG;Gehalt/Rente;Lohn Januar;86.372,66;EUR;4.500,00;EUR",
].join("\r\n");

/** Latin-1 bytes, like the bank actually sends. */
const buf = Buffer.from(FILE, "latin1");

test("detects an ING export by filename and by content", () => {
  assert.equal(ingAdapter.detect!("Umsatzanzeige_DE89_20260726.csv", ""), true);
  assert.equal(ingAdapter.detect!("export.csv", FILE.slice(0, 400).toLowerCase()), true);
  assert.equal(ingAdapter.detect!("statement.pdf", FILE), false);
});

test("decodes Windows-1252, so umlauts survive", async () => {
  const r = await ingAdapter.parse!(buf, "ing.csv");
  const row = r.transactions.find((t) => t.counterparty === "Müller GmbH");
  assert.ok(row, "Müller GmbH was mangled — the file was decoded as UTF-8");
  assert.ok(
    !r.transactions.some((t) => /�/.test(t.description)),
    "a replacement character reached a description",
  );
  // Echtzeitüberweisung is a KNOWN type; a bad decode makes it unfamiliar and
  // the adapter would warn about it.
  assert.deepEqual(r.warnings, [], `unexpected warnings: ${r.warnings.join(" / ")}`);
});

test("reads the preamble rather than skipping it", async () => {
  const r = await ingAdapter.parse!(buf, "ing.csv");
  const a = r.accounts[0]!;
  assert.equal(a.iban, "DE89370400440532013000", "the IBAN kept its display spaces");
  assert.equal(a.name, "Girokonto");
  assert.equal(a.balance, 86318.47);
  assert.equal(a.currency, "EUR");
});

test("German numbers and dates are read correctly", async () => {
  const r = await ingAdapter.parse!(buf, "ing.csv");
  const salary = r.transactions.find((t) => t.counterparty === "Arbeitgeber AG")!;
  assert.equal(salary.amount, 4500, "1.234,56 was read as an Anglo number");
  assert.equal(salary.date, "2026-01-02");
  assert.equal(r.transactions.find((t) => t.counterparty === "Müller GmbH")!.amount, -14.19);
});

test("two identical payments on one day are kept apart by the balance", async () => {
  // This is the whole reason the key is (date, amount, balance) rather than
  // the shared syntheticId helper: a content hash would collapse these two
  // into one row, and a hash including the row INDEX would give the same
  // transaction a different id in a re-export of a different date range.
  const r = await ingAdapter.parse!(buf, "ing.csv");
  const kiosk = r.transactions.filter((t) => t.counterparty === "Kiosk");
  assert.equal(kiosk.length, 2, "the duplicate-looking pair collapsed into one");
  assert.notEqual(kiosk[0]!.externalId, kiosk[1]!.externalId);
  assert.equal(new Set(r.transactions.map((t) => t.externalId)).size, r.transactions.length);
});

test("the same file parsed twice yields the same ids", async () => {
  const a = await ingAdapter.parse!(buf, "ing.csv");
  const b = await ingAdapter.parse!(buf, "ing.csv");
  assert.deepEqual(a.transactions.map((t) => t.externalId), b.transactions.map((t) => t.externalId));
});

test("a narrower re-export gives the SAME ids, so a re-import cannot duplicate", async () => {
  // The failure this guards against is the one documented in the Trade
  // Republic adapter: an index-based key changes when the export window
  // changes, and every overlapping row imports again as new.
  const lines = FILE.split("\r\n");
  const narrower = [...lines.slice(0, 14), ...lines.slice(15)].join("\r\n");   // drop the newest row
  const full = await ingAdapter.parse!(buf, "ing.csv");
  const part = await ingAdapter.parse!(Buffer.from(narrower, "latin1"), "ing.csv");

  assert.equal(part.transactions.length, full.transactions.length - 1);
  for (const t of part.transactions) {
    assert.ok(
      full.transactions.some((f) => f.externalId === t.externalId),
      `${t.date} ${t.amount} got a different id in the narrower export`,
    );
  }
});

test("oldest first, whatever order the bank used", async () => {
  const r = await ingAdapter.parse!(buf, "ing.csv");
  const dates = r.transactions.map((t) => t.date);
  assert.deepEqual(dates, [...dates].sort(), "rows were not reversed into chronological order");
});

test("a file that is not an ING export is refused, not half-parsed", async () => {
  const r = await ingAdapter.parse!(Buffer.from("a,b,c\n1,2,3", "latin1"), "other.csv");
  assert.equal(r.transactions.length, 0);
  assert.equal(r.accounts.length, 0);
  assert.match(r.warnings[0]!, /does not look like an ING/);
});

/* ---------------------------------------------------------------------------
   Data-quality pass: the Echtzeit credit, the balance's date, the Extra-Konto.
--------------------------------------------------------------------------- */

/** The fixture with one line swapped, so each test changes exactly one thing. */
function variant(edit: (lines: string[]) => string[]): Buffer {
  return Buffer.from(edit(FILE.split("\r\n")).join("\r\n"), "latin1");
}

test("`Gutschrift Echtzeitüberweisung` is a known Buchungstext, so it does not warn", async () => {
  // ING books an incoming instant transfer under this compound text. It was
  // missing from the vocabulary, so every such credit raised "unfamiliar
  // Buchungstext" and a reader learned to ignore the warning.
  const b = variant((l) => [
    ...l.slice(0, 14),
    "20.07.2026;20.07.2026;Test Person;Gutschrift Echtzeitüberweisung;Umbuchung;86.400,00;EUR;81,53;EUR",
    ...l.slice(14),
  ]);
  const r = await ingAdapter.parse!(b, "ing.csv");
  assert.ok(r.transactions.some((t) => t.amount === 81.53));
  assert.deepEqual(r.warnings, [], `unexpected warnings: ${r.warnings.join(" / ")}`);
});

test("the balance is dated by the file's creation date, not by the day it was imported", async () => {
  const r = await ingAdapter.parse!(buf, "ing.csv");
  // The fixture says "Datei erstellt am: 26.07.2026". Absent a date the importer
  // stamps `today`, and a July figure entered in August reads as fresh.
  assert.equal(r.accounts[0]!.balanceAsOf, "2026-07-26");
});

test("without a creation date the newest booking dates the balance", async () => {
  const b = variant((l) => ["Umsatzanzeige", ...l.slice(1)]);
  const r = await ingAdapter.parse!(b, "ing.csv");
  assert.equal(r.accounts[0]!.balanceAsOf, "2026-07-14");
  assert.equal(r.accounts[0]!.balance, 86318.47);
});

test("a balance with no date to put on it is left out and says so, never dated today", async () => {
  // No creation date and no readable booking: nothing to anchor the Saldo to.
  const b = variant((l) => ["Umsatzanzeige", ...l.slice(1, 14)]);
  const r = await ingAdapter.parse!(b, "ing.csv");
  assert.equal(r.accounts[0]!.balance, undefined);
  assert.equal(r.accounts[0]!.balanceAsOf, undefined);
  assert.ok(r.warnings.some((w) => /balance.*left out|no date/i.test(w)), r.warnings.join(" / "));
});

test("an unparseable creation date falls back to the newest booking", async () => {
  const b = variant((l) => ["Umsatzanzeige;Datei erstellt am: gestern", ...l.slice(1)]);
  const r = await ingAdapter.parse!(b, "ing.csv");
  assert.equal(r.accounts[0]!.balanceAsOf, "2026-07-14");
});

test("an Extra-Konto or Tagesgeld is a savings account; a Girokonto stays checking", async () => {
  const named = (name: string) =>
    variant((l) => l.map((x) => (x.startsWith("Kontoname;") ? `Kontoname;${name}` : x)));
  assert.equal((await ingAdapter.parse!(named("Extra-Konto"), "ing.csv")).accounts[0]!.kind, "savings");
  assert.equal((await ingAdapter.parse!(named("Tagesgeld PLUS"), "ing.csv")).accounts[0]!.kind, "savings");
  assert.equal((await ingAdapter.parse!(buf, "ing.csv")).accounts[0]!.kind, "checking");
});
