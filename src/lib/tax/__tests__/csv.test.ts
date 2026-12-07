import assert from "node:assert/strict";
import { test } from "node:test";
import { packCsv } from "@/lib/tax/csv";
import type { PackForm, PackLine } from "@/lib/tax/pack";

/* ---------------------------------------------------------------------------
   THE PACK AS CSV (#43 US5), pure. The API test proves the wiring and the
   column order; this one proves what a spreadsheet does to the file: the byte
   order mark that makes it read UTF-8, quoting, a reader's text that looks like
   a formula, and whole euros where the form takes no cents. Invented figures.
--------------------------------------------------------------------------- */

const line = (over: Partial<PackLine>): PackLine => ({
  key: "k", lineKey: "k", form: "V", line: 9, earlier: null, official: null, plain: "Interest", explanation: "", authority: "§9 EStG",
  derived: { kind: "known", value: 1201, workings: [], sources: [] }, override: null, figure: 1201,
  provenance: "DERIVED", entered: false, needsReader: false, documents: [], cents: false, sinceFiling: null,
  ...over,
});

const form = (lines: PackLine[], subject: PackForm["subject"] = null): PackForm => ({
  key: "V", name: "Anlage V", plain: "Letting", reading: "property", ref: "V", subject, lines, entered: 0, needsReader: 0,
});

test("A BYTE ORDER MARK, CRLF ROWS, AND A FORMULA-LIKE NAME NEUTRALISED AND QUOTED", () => {
  const csv = packCsv({ forms: [form([line({})], { kind: "property", id: "1", name: "=HYPERLINK(\"x\"), Flat" })] });
  assert.ok(csv.startsWith("\uFEFF"));
  const rows = csv.slice(1).split("\r\n");
  assert.equal(rows.at(-1), "", "the file ends with a line break");
  assert.equal(rows[1], `Anlage V,"'=HYPERLINK(""x""), Flat",9,,Interest,1201,DERIVED,1201,,no,,§9 EStG`);
});

test("WHOLE EUROS ON A WHOLE-EURO LINE, CENTS ON ONE THAT TAKES THEM, AND ON AN OVERRIDE TYPED WITH CENTS", () => {
  const csv = packCsv({ forms: [form([
    line({ cents: true, figure: 15.3, derived: { kind: "known", value: 15.3, workings: [], sources: [] } }),
    line({ override: 99.5, figure: 99.5, provenance: "OVERRIDE", entered: true }),
  ])] });
  const rows = csv.slice(1).split("\r\n");
  assert.equal(rows[1], "Anlage V,,9,,Interest,15.30,DERIVED,15.30,,no,,§9 EStG");
  assert.equal(rows[2], "Anlage V,,9,,Interest,99.50,OVERRIDE,1201,99.50,yes,,§9 EStG");
});

test("A YEAR WHOSE FORMS ARE NOT OUT NAMES THE EARLIER FORM'S NUMBER WITH ITS YEAR, OR NOTHING", () => {
  /* Last year's number, bare, would be typed into a field that may have moved. */
  const csv = packCsv({ forms: [form([
    line({ line: null, earlier: { year: 2025, line: 7 } }),
    line({ line: null, earlier: null }),
  ])] });
  const rows = csv.slice(1).split("\r\n");
  assert.equal(rows[1].split(",")[2], "7 (2025 form)");
  assert.equal(rows[2].split(",")[2], "");
});
