import assert from "node:assert/strict";
import { test } from "node:test";
import { nubankAdapter } from "../adapters/nubank";

/* ---------------------------------------------------------------------------
   Nubank conta import.

   THE FIXTURES BELOW ARE INVENTED. The adapter was written against a real
   monthly export and then the export was thrown away — the structure is
   faithful, every amount, name, account number and UUID is made up. A test
   fixture in a repository is a file that gets copied, pasted into an issue and
   pushed to a fork.

   The two formats are tested TOGETHER rather than separately, because the
   thing most likely to go wrong is not either parser. It is the two of them
   disagreeing.
--------------------------------------------------------------------------- */

const OFX = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
ENCODING:UTF-8
CHARSET:NONE
<OFX>
<SIGNONMSGSRSV1><SONRS>
<FI><ORG>NU PAGAMENTOS S.A.</ORG><FID>260</FID></FI>
</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><STMTRS>
<CURDEF>BRL</CURDEF>
<BANKACCTFROM><BANKID>0260</BANKID><ACCTID>11122233-4</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM>
<BANKTRANLIST>
<DTSTART>20260601000000[-3:BRT]</DTSTART>
<DTEND>20260630000000[-3:BRT]</DTEND>
<STMTTRN>
<TRNTYPE>CREDIT</TRNTYPE>
<DTPOSTED>20260605000000[-3:BRT]</DTPOSTED>
<TRNAMT>1000.00</TRNAMT>
<FITID>aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa</FITID>
<MEMO>Transferência recebida pelo Pix - Fulano de Tal - 11.222.333/0001-44 - BCO EXEMPLO S.A. (0655) Agência: 1 Conta: 1234567-8</MEMO>
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT</TRNTYPE>
<DTPOSTED>20260612000000[-3:BRT]</DTPOSTED>
<TRNAMT>-250.50</TRNAMT>
<FITID>bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb</FITID>
<MEMO>Aplicação RDB</MEMO>
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT</TRNTYPE>
<DTPOSTED>20260620000000[-3:BRT]</DTPOSTED>
<TRNAMT>0.00</TRNAMT>
<FITID>cccccccc-3333-4333-8333-cccccccccccc</FITID>
<MEMO>Saldo restante da fatura anterior</MEMO>
</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>749.50</BALAMT><DTASOF>20260630000000[-3:BRT]</DTASOF></LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;

const CSV = `Data,Valor,Identificador,Descrição
05/06/2026,1000.00,aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa,"Transferência recebida pelo Pix - Fulano de Tal - 11.222.333/0001-44 - BCO EXEMPLO S.A. (0655) Agência: 1 Conta: 1234567-8"
12/06/2026,-250.50,bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb,Aplicação RDB
`;

const OFX_FILE = "NU_111222334_01JUN2026_30JUN2026.ofx";
const CSV_FILE = "NU_111222334_01JUN2026_30JUN2026.csv";

const parse = (text: string, name: string) => nubankAdapter.parse!(Buffer.from(text, "utf8"), name);

test("the OFX carries the currency, the balance and the account", async () => {
  const r = await parse(OFX, OFX_FILE);
  const a = r.accounts[0]!;
  assert.equal(a.currency, "BRL", "a Brazilian account read as the app's base currency");
  assert.equal(a.balance, 749.5);
  assert.equal(a.externalId, "111222334", "the check digit was left in the key");
  assert.equal(r.transactions.length, 2, "the zero-amount bookkeeping row was imported");
});

test("BOTH FORMATS LAND ON ONE ACCOUNT AND ONE SET OF IDS", async () => {
  /* THE BUG THIS CATCHES, found against the real export: the OFX names the
     account and the CSV does not. Falling back to a constant meant importing
     both files from a single export produced two accounts holding the same
     transactions — uniqueness is per (account, external id), so identical ids
     did not collide, they landed twice and every total doubled. */
  const ofx = await parse(OFX, OFX_FILE);
  const csv = await parse(CSV, CSV_FILE);

  assert.equal(ofx.accounts[0]!.externalId, csv.accounts[0]!.externalId,
    "the same statement produced two different accounts");

  const ids = (r: Awaited<ReturnType<typeof parse>>) => r.transactions.map((t) => t.externalId).sort();
  assert.deepEqual((await ids(csv)), (await ids(ofx)).filter((_, i) => i < 2),
    "the two formats disagree about transaction identity, so a re-import duplicates");

  for (const t of csv.transactions) {
    assert.equal(t.accountExternalId, csv.accounts[0]!.externalId);
  }
});

test("the CSV says out loud what it cannot tell you", async () => {
  const r = await parse(CSV, CSV_FILE);
  assert.match(r.warnings.join(" "), /currency or balance/i,
    "the CSV's missing currency was not reported, so BRL was assumed silently");
});

test("a renamed CSV is flagged, because it can no longer match the OFX", async () => {
  const r = await parse(CSV, "extrato.csv");
  assert.match(r.warnings.join(" "), /renamed/i);
  // Still imported — refusing would be worse than importing with a warning.
  assert.equal(r.transactions.length, 2);
});

test("dates, signs and quoted descriptions survive both parsers", async () => {
  for (const [text, name] of [[OFX, OFX_FILE], [CSV, CSV_FILE]] as const) {
    const r = await parse(text, name);
    const inflow = r.transactions.find((t) => t.amount > 0)!;
    const outflow = r.transactions.find((t) => t.amount < 0)!;

    // DD/MM/YYYY in the CSV, YYYYMMDD in the OFX, one answer.
    assert.equal(inflow.date, "2026-06-05", `${name}: date`);
    assert.equal(outflow.date, "2026-06-12", `${name}: date`);
    assert.equal(inflow.amount, 1000, `${name}: amount`);
    assert.equal(outflow.amount, -250.5, `${name}: a debit lost its sign`);

    // The description contains commas; splitting naively truncates it.
    assert.match(inflow.description, /Agência: 1 Conta: 1234567-8$/,
      `${name}: the quoted description was cut at a comma`);
  }
});

test("the counterparty is the name, not the document number", async () => {
  const r = await parse(OFX, OFX_FILE);
  const inflow = r.transactions.find((t) => t.amount > 0)!;
  assert.equal(inflow.counterparty, "Fulano de Tal",
    "a rule written against the payer would not match");

  // No " - " structure means no name to take. Guessing here would put an
  // arbitrary fragment in front of every rule the user writes.
  const rdb = r.transactions.find((t) => t.amount < 0)!;
  assert.equal(rdb.counterparty, null);
  assert.equal(rdb.description, "Aplicação RDB");
});

test("a credit-card invoice is refused rather than imported upside down", async () => {
  /* The fatura's signs are inverted relative to the conta: a purchase is
     negative there. Imported as a bank statement, a month of card spending
     reads as a month of income. */
  const fatura = OFX
    .replace("<BANKMSGSRSV1>", "<CREDITCARDMSGSRSV1>")
    .replace("</BANKMSGSRSV1>", "</CREDITCARDMSGSRSV1>");
  const r = await parse(fatura, "nubank-2026-06.ofx");
  assert.equal(r.transactions.length, 0);
  assert.match(r.warnings.join(" "), /fatura|credit-card/i);
});

test("a file that is not a Nubank statement is refused, not half-parsed", async () => {
  const r = await parse("Buchung;Betrag;Saldo\n01.06.2026;-10,00;5,00", "umsatzanzeige.csv");
  assert.equal(r.transactions.length, 0);
  assert.match(r.warnings.join(" "), /Data, Valor and Identificador/);
});

test("detection recognises both formats without reading the whole file", () => {
  assert.ok(nubankAdapter.detect!(OFX_FILE, OFX.slice(0, 400)));
  assert.ok(nubankAdapter.detect!(CSV_FILE, CSV.slice(0, 400)));
  // A renamed file is still recognisable by its content.
  assert.ok(nubankAdapter.detect!("extrato.csv", CSV.slice(0, 400)));
  assert.ok(!nubankAdapter.detect!("umsatzanzeige.csv", "Buchung;Betrag;Saldo"));
});
