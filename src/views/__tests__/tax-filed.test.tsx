import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, atReading, mockNavigation, pageContract, privacyContract, render, text } from "./render";
import type { TaxPack, TaxYears } from "@/services/tax";
import type { PackLine } from "@/lib/tax/pack";

mockNavigation("/tax/2025");

const { TaxYearsView } = await import("@/views/TaxYears");
const { TaxYear } = await import("@/views/TaxYear");
const { TaxFiling } = await import("@/views/TaxFiling");
const { TaxPrint } = await import("@/views/TaxPrint");

/* ---------------------------------------------------------------------------
   FILED AND THE PRINTOUT AS THEY RENDER (#51). What only the markup can say: the
   years list says Filed and leads with "All filed" when nothing is left to
   prepare; a changed line is marked in the filing view; the overview says how
   many lines moved since filing; and the printout, which is one table whose head
   is the "not an official form" banner, so the banner is on every printed page,
   lists every form's lines in the pack's order with a footnote for each.

   An invented two-form pack under a made-up country, as in `tax.test.tsx`.
--------------------------------------------------------------------------- */

const line = (over: Partial<PackLine> & Pick<PackLine, "key">): PackLine => ({
  form: "A", line: 7, earlier: null, official: "Bekannte Zeile", plain: "Interest received", explanation: "Interest the banks paid.",
  authority: "Test Act §1",
  derived: { kind: "known", value: 80, workings: ["Summed the interest rows"], sources: [{ label: "Bank", amount: 80 }] },
  override: null, figure: 80, provenance: "DERIVED", entered: false, needsReader: false, documents: [], cents: true, sinceFiling: null,
  lineKey: over.key,
  /* Why there is no figure: the derivation's causes, as the pack says them on an ordinary line. */
  causes: over.derived?.kind === "withheld" && over.override == null ? over.derived.causes : [],
  figureFrom: null, crossCheck: null,
  ...over,
});

const LINES: PackLine[] = [
  line({ key: "a-known", sinceFiling: { was: 70, added: false } }),
  line({
    key: "a-withheld", line: 8, plain: "Foreign tax withheld", official: null,
    derived: { kind: "withheld", causes: [{ about: null, text: "The broker's export carries no withholding column.", fix: { kind: "text", label: "Import the CSV" } }] },
    figure: null, provenance: "WITHHELD", needsReader: true,
  }),
  line({ key: "a-override", line: null, plain: "Gains on disposals", official: null, override: 95.5, figure: 95.5, provenance: "OVERRIDE" }),
];

const pack = (over: Partial<Extract<TaxPack, { kind: "PACK" }>> = {}): Extract<TaxPack, { kind: "PACK" }> => ({
  kind: "PACK", year: 2025, state: "FILED", provisional: false,
  country: { code: "ZZ", name: "Testland" }, currency: "EUR", locale: "en-GB",
  residence: { country: "ZZ", source: "RECORDED", changedResidence: false },
  residenceChoices: [{ code: "ZZ", name: "Testland" }],
  occupation: { confirmed: null, profile: null },
  filing: { filedOn: "2026-05-31", occupation: null, changed: 2, removed: [{ key: "gone", plain: "Closed position", was: 12 }] },
  forms: [
    { key: "A", ref: "A", subject: null, name: "Form A", plain: "Capital income", reading: "investments", lines: LINES, entered: 0, needsReader: 1 },
    { key: "B", ref: "B", subject: null, name: "Form B", plain: "Letting", reading: "property", lines: [], entered: 0, needsReader: 0 },
  ],
  documents: [],
  entered: 0, total: 3, ready: 2,
  ...over,
});

const row = (over: Partial<TaxYears["years"][number]>): TaxYears["years"][number] => ({
  year: 2025, state: "FILED", country: { code: "ZZ", name: "Testland" }, why: null, reason: null,
  entered: 3, total: 3, filedOn: "2026-05-31", changedSinceFiling: 0, ...over,
});

/* -------------------------------- years -------------------------------- */

test("THE YEARS LIST SAYS FILED, WITH THE DATE, AND LEADS WITH ALL FILED WHEN NOTHING IS LEFT TO PREPARE", () => {
  const html = render(<TaxYearsView years={{
    openYear: 2026, leading: null,
    years: [row({ year: 2026, state: "OPEN", filedOn: null, entered: 0 }), row({})],
  }} />);
  pageContract(html, "/tax, all filed");
  const t = text(html);
  assert.match(t, /All filed/);
  assert.match(t, /Filed/);
  assert.match(t, /filed 2026-05-31/);
  assert.doesNotMatch(html, FORBIDDEN);
});

/* ------------------------------- overview ------------------------------ */

test("A FILED PACK SAYS HOW MANY LINES MOVED SINCE FILING, AND OFFERS FILING AGAIN AND UNFILING", () => {
  const html = render(<TaxYear pack={pack()} />);
  pageContract(html, "/tax/2025, filed");
  const t = text(html);
  assert.match(t, /2 lines changed since you filed on 2026-05-31/);
  assert.match(t, /No longer on the forms: Closed position/);
  assert.match(t, /File again/);
  assert.match(t, /Unfile/);
  assert.match(html, /href="\/tax\/2025\/print"/);
  assert.match(html, /href="\/tax\/2025\/export"/, "the CSV for an advisor (US5)");
});

test("A PACK NOT YET FILED OFFERS TO MARK IT; THE OPEN YEAR OFFERS ONLY THE PRINTOUT", () => {
  const ended = text(render(<TaxYear pack={pack({ state: "PREPARING", filing: null })} />));
  assert.match(ended, /Mark as filed/);
  assert.doesNotMatch(ended, /changed since you filed/);
  const open = text(render(<TaxYear pack={pack({ state: "OPEN", provisional: true, filing: null })} />));
  assert.doesNotMatch(open, /Mark as filed/);
  assert.match(open, /Printout/);
});

/* ------------------------------- filing -------------------------------- */

test("A LINE THAT MOVED SINCE FILING IS MARKED IN THE FILING VIEW", () => {
  atReading("");
  const html = render(<TaxFiling pack={pack()} reading="investments" />);
  pageContract(html, "/tax/2025/investments, filed");
  assert.match(text(html), /Changed since filed/);
});

/* ------------------------------- printout ------------------------------ */

test("THE PRINTOUT'S HEADING IS THE TABLE HEAD, SO IT IS ON EVERY PRINTED PAGE", () => {
  const html = render(<TaxPrint pack={pack()} />);
  const head = html.match(/<thead>([\s\S]*?)<\/thead>/);
  assert.ok(head, "no <thead>: nothing repeats the heading on each page");
  const t = text(head[1]!);
  assert.match(t, /Prepared by Khipu from your records/);
  assert.match(t, /Not an official form/);
  assert.match(t, /Not filed/);
  /* Said once as a heading, and never anywhere else a page break could drop it. */
  assert.equal((html.match(/<thead>/g) ?? []).length, 1);
  assert.match(html, /display:\s*table-header-group/);
});

test("THE PRINTOUT PICKS NO COLOUR LITERAL: paper's ink comes from the system's colours", () => {
  /* AGENTS.md: no component picks a colour literal. The paper is light whatever
     the screen's theme, so the ink is the platform's CanvasText under a light
     colour scheme, not a hex or a named colour chosen here. */
  const css = render(<TaxPrint pack={pack()} />).match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? "";
  assert.ok(css.length > 100, "the print style was not found");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(css, /(?:color|background|border[\w-]*)\s*:[^;]*\b(?:black|white|dimgray|lightgray|gr[ae]y)\b/i);
  assert.match(css, /color-scheme:\s*light/);
});

test("THE PRINTOUT LISTS EVERY FORM'S LINES IN ORDER, WITH NUMBER, OFFICIAL LABEL, FIGURE AND A FOOTNOTE EACH", () => {
  const html = render(<TaxPrint pack={pack()} />);
  const t = text(html);
  const order = ["Form A", "Bekannte Zeile", "Foreign tax withheld", "Gains on disposals", "Form B"].map((s) => t.indexOf(s));
  assert.ok(order.every((i) => i >= 0), `a form or line is missing: ${JSON.stringify(order)}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, "lines are not in the pack's order");
  assert.match(t, /€80\.00/);
  assert.match(t, /€95\.50/);
  /* A withheld line says so and why, in place of the figure. */
  assert.match(t, /Not prepared/);
  assert.match(t, /The broker's export carries no withholding column/);
  /* An undeclared line number is blank, never borrowed bare and never a headline admission. */
  assert.doesNotMatch(t, /no number|not declared/);
  /* The workings are footnoted, one note per line, numbered through the document. */
  assert.equal((html.match(/<li value=/g) ?? []).length, 3);
  assert.match(t, /Summed the interest rows/);
  assert.match(t, /Changed since filed: €70\.00 when filed/);
  assert.match(t, /Your own figure; Khipu derived/);
  /* A form with no lines still appears, and says so. */
  assert.match(t, /No line on this form is prepared yet/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("A PROVISIONAL PACK IS PRINTED AS PROVISIONAL, AND NEVER AS FILED", () => {
  const t = text(render(<TaxPrint pack={pack({ state: "OPEN", provisional: true, filing: null })} />));
  assert.match(t, /provisional/);
  assert.doesNotMatch(t, /Marked filed by you/);
});

test("PRIVACY: every amount on the printout is behind <Money>, the footnotes included", (t) => {
  privacyContract(t, "/tax/2025/print", () => render(<TaxPrint pack={pack()} />));
});

test("A FORM FILED PER PROPERTY IS PRINTED ONCE PER PROPERTY, EACH UNDER ITS OWN NAME, AND OPENED BY ITS OWN REF", () => {
  const v = (id: string, name: string, value: number) => ({
    key: "B", ref: `B@property:${id}`, subject: { kind: "property" as const, id, name },
    name: "Form B", plain: "Letting", reading: "property" as const, entered: 0, needsReader: 0,
    lines: [line({ key: `b-interest@property:${id}`, lineKey: "b-interest", form: "B", plain: "Loan interest", figure: value })],
  });
  const p = pack({ forms: [pack().forms[0]!, v("1", "Flat One", 100), v("2", "Flat Two", 40)] });
  const t = text(render(<TaxPrint pack={p} />));
  assert.ok(t.indexOf("Form B: Flat One") >= 0 && t.indexOf("Form B: Flat Two") > t.indexOf("Form B: Flat One"), t);
  atReading("form=B%40property%3A2");
  const filing = text(render(<TaxFiling pack={p} reading="property" />));
  atReading("");
  assert.match(filing, /Form B: Flat Two/, "?form= opens the instance it names");
});
