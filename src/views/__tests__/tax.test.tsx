import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, atReading, mockNavigation, pageContract, privacyContract, render, text } from "./render";
import type { TaxPack, TaxYears } from "@/services/tax";
import type { PackLine } from "@/lib/tax/pack";

mockNavigation("/tax/2025/investments");

const { TaxYearsView } = await import("@/views/TaxYears");
const { TaxYear } = await import("@/views/TaxYear");
const { TaxFiling } = await import("@/views/TaxFiling");
const { TaxDocuments } = await import("@/views/TaxDocuments");
const { copyText } = await import("@/components/tax/copy");

/* ---------------------------------------------------------------------------
   THE TAX SECTION AS IT RENDERS (#46). What only the markup can say: every
   reading keeps the page contract on a pack with lines, a pack with none and a
   year with no pack; a year with no pack says why in the Service's own words and
   draws no form; the filing view shows the line's number, its figure or the
   reason it is withheld, and which figure is the reader's own; a figure is
   copied the way the pack's filing tool reads it.

   THE FIXTURE IS INVENTED, a two-form pack under a made-up country, because the
   views read a pack and never a country: Germany's four forms have no lines yet.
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
  line({ key: "a-known", entered: true, documents: ["statement"] }),
  line({
    key: "a-withheld", line: 8, plain: "Foreign tax withheld", official: null,
    derived: { kind: "withheld", causes: [{ about: null, text: "The broker's export carries no withholding column.", fix: { kind: "text", label: "Import the CSV" } }] },
    figure: null, provenance: "WITHHELD", needsReader: true,
  }),
  line({ key: "a-override", line: 9, plain: "Gains on disposals", override: 95.5, figure: 95.5, provenance: "OVERRIDE" }),
];

const pack = (over: Partial<Extract<TaxPack, { kind: "PACK" }>> = {}): Extract<TaxPack, { kind: "PACK" }> => ({
  kind: "PACK", year: 2025, state: "PREPARING", provisional: false,
  country: { code: "ZZ", name: "Testland" }, currency: "EUR", locale: "de-DE",
  residence: { country: "ZZ", source: "RECORDED", changedResidence: false },
  residenceChoices: [{ code: "ZZ", name: "Testland" }, { code: "PT", name: "Portugal" }],
  occupation: { confirmed: null, profile: null },
  forms: [
    { key: "A", ref: "A", subject: null, name: "Form A", plain: "Capital income", reading: "investments", lines: LINES, entered: 1, needsReader: 1 },
    { key: "B", ref: "B", subject: null, name: "Form B", plain: "Letting", reading: "property", lines: [], entered: 0, needsReader: 0 },
  ],
  documents: [
    { key: "statement", documentKey: "statement", subject: null, label: "Annual tax statement", why: "Backs the interest line.", gathered: true, note: "Blue folder", lines: ["a-known"] },
    { key: "lease", documentKey: "lease", subject: null, label: "Lease", why: "Backs the rent line.", gathered: false, note: null, lines: [] },
  ],
  entered: 1, total: 3, ready: 2, filing: null,
  ...over,
});

const none = (over: Partial<Extract<TaxPack, { kind: "NONE" }>> = {}): Extract<TaxPack, { kind: "NONE" }> => ({
  kind: "NONE", year: 2025, state: "NO_FORMS", provisional: false, why: "NO_FORMS",
  reason: "No tax forms for Portugal yet", country: { code: "PT", name: "Portugal" },
  residence: { country: "PT", source: "RECORDED", changedResidence: false },
  residenceChoices: [{ code: "ZZ", name: "Testland" }, { code: "PT", name: "Portugal" }],
  ...over,
});

const years = (over: Partial<TaxYears> = {}): TaxYears => ({
  openYear: 2026, leading: 2025,
  years: [
    { year: 2026, state: "OPEN", country: { code: "ZZ", name: "Testland" }, why: null, reason: null, entered: 0, total: 3, filedOn: null, changedSinceFiling: null },
    { year: 2025, state: "PREPARING", country: { code: "ZZ", name: "Testland" }, why: null, reason: null, entered: 1, total: 3, filedOn: null, changedSinceFiling: null },
    { year: 2024, state: "NO_RESIDENCE", country: null, why: "NO_RESIDENCE",
      reason: "No residence is recorded for 2024, so Khipu cannot tell which forms applied", entered: 0, total: 0, filedOn: null, changedSinceFiling: null },
  ],
  ...over,
});

/* -------------------------------- years -------------------------------- */

test("THE YEARS LIST LEADS WITH THE YEAR BEING PREPARED, AND EVERY YEAR OPENS ITS PACK", () => {
  const html = render(<TaxYearsView years={years()} />);
  pageContract(html, "/tax");
  assert.match(text(html), /Tax\s*2025/);
  assert.match(text(html), /1 of 3 lines entered/);
  for (const y of [2026, 2025, 2024]) assert.match(html, new RegExp(`href="/tax/${y}"`));
  assert.match(text(html), /No residence is recorded for 2024/);
  /* US63: a year missing its residence is not a year Khipu has no forms for. */
  assert.match(text(html), /2024\s*Residence not recorded/);
  assert.doesNotMatch(text(html), /No pack|No forms/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("WITH NO PACK FOR ANY YEAR THE HERO SAYS WHY, AND POINTS AT THE SETTING THAT FIXES IT", () => {
  const html = render(<TaxYearsView years={years({
    leading: null,
    years: [{ year: 2026, state: "NO_RESIDENCE", country: null, why: "NO_RESIDENCE",
      reason: "No country of residence is set, so Khipu cannot tell which forms apply", entered: 0, total: 0, filedOn: null, changedSinceFiling: null }],
  })} />);
  pageContract(html, "/tax, nothing to prepare");
  assert.match(html, /data-withheld/);
  assert.match(text(html), /No country of residence is set/);
  assert.match(html, /href="\/settings\/financial-profile"/);
});

test("A FILED YEAR WHOSE FIGURES MOVED SAYS HOW MANY LINES, IN THE LIST ITSELF (US61)", () => {
  const filed = (n: number) => ({ year: 2024, state: "FILED" as const, country: { code: "ZZ", name: "Testland" }, why: null, reason: null,
    entered: 3, total: 3, filedOn: "2025-05-31", changedSinceFiling: n });
  const moved = text(render(<TaxYearsView years={years({ years: [...years().years.slice(0, 2), filed(2)] })} />));
  assert.match(moved, /2 lines changed since filing/);
  const still = text(render(<TaxYearsView years={years({ years: [...years().years.slice(0, 2), filed(0)] })} />));
  assert.doesNotMatch(still, /changed since filing/);
});

/* ------------------------------- overview ------------------------------ */

test("A YEAR'S OVERVIEW COUNTS LINES ENTERED, AND EACH FORM OPENS ITS OWN READING", () => {
  const html = render(<TaxYear pack={pack()} />);
  pageContract(html, "/tax/2025");
  const t = text(html);
  assert.match(t, /Tax year 2025/);
  assert.match(t, /1\s*of 3/);
  assert.match(html, /href="\/tax\/2025\/investments\?form=A"/);
  assert.match(html, /href="\/tax\/2025\/property\?form=B"/);
  assert.match(t, /1 line needs you/);
  assert.match(t, /never the tax owed/i);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("A PACK WITH NO LINES YET SAYS SO, AND STILL COUNTS ZERO RATHER THAN A DASH", () => {
  const html = render(<TaxYear pack={pack({
    forms: pack().forms.map((f) => ({ ...f, lines: [], entered: 0, needsReader: 0 })), documents: [], entered: 0, total: 0, ready: 0,
  })} />);
  pageContract(html, "/tax/2025, no lines");
  assert.match(text(html), /0\s*of 0/);
  assert.match(text(html), /No line on these forms is prepared yet/);
});

test("A YEAR WITH NO PACK WITHHOLDS ITS HERO WITH THE SERVICE'S REASON AND DRAWS NO FORM", () => {
  const html = render(<TaxYear pack={none()} />);
  pageContract(html, "/tax/2025, no forms");
  assert.match(html, /data-withheld/);
  assert.match(text(html), /No tax forms for Portugal yet/);
  assert.doesNotMatch(html, /\?form=/);
});

test("AN ENDED YEAR WITH NO RESIDENCE ASKS FOR ONE; THE OPEN YEAR POINTS AT SETTINGS", () => {
  const past = render(<TaxYear pack={none({
    why: "NO_RESIDENCE", country: null, residence: { country: null, source: "NONE", changedResidence: false },
    reason: "No residence is recorded for 2025, so Khipu cannot tell which forms applied",
  })} />);
  pageContract(past, "/tax/2025, no residence");
  assert.match(past, /<select/);
  assert.match(past, /<option[^>]*value="PT"/);
  assert.match(text(past), /moved country/i);

  const open = render(<TaxYear pack={none({
    year: 2026, provisional: true, why: "NO_RESIDENCE", country: null,
    residence: { country: null, source: "NONE", changedResidence: false },
    reason: "No country of residence is set, so Khipu cannot tell which forms apply",
  })} />);
  assert.doesNotMatch(open, /<select/);
  assert.match(open, /href="\/settings\/financial-profile"/);
});

/* -------------------------------- filing ------------------------------- */

test("THE FILING VIEW SPOTLIGHTS THE FIRST LINE: ITS NUMBER, ITS LABEL ON THE FORM, ITS FIGURE TO COPY", () => {
  atReading("");
  const html = render(<TaxFiling pack={pack()} reading="investments" />);
  pageContract(html, "/tax/2025/investments");
  const t = text(html);
  assert.match(t, /Form A/);
  assert.match(t, /Line 7/);
  assert.match(html, /lang="de-DE"[^>]*>Bekannte Zeile/);
  assert.match(html, /aria-label="Copy figure"/);
  assert.match(html, /role="checkbox"[^>]*aria-checked="true"/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("A WITHHELD LINE SAYS WHY AND WHAT FILLS IT; AN OVERRIDE IS MARKED AS THE READER'S OWN", () => {
  atReading("");
  const t = text(render(<TaxFiling pack={pack()} reading="investments" />));
  assert.match(t, /Foreign tax withheld/);
  assert.match(t, /Needs you/);
  assert.match(t, /Your figure/);
});

test("SECURITIES WITH NO TYPE ARE ONE TASK ON THE READING: once, AI at the top, proposals pre-selected, one Save", () => {
  /* Two lines on two forms wait on the same two securities. The reader met them as
     one card and one Save each, in every line's drawer. Invented names. */
  const CHOICES = [{ value: "EQ", label: "Equity fund", fund: true }, { value: "SH", label: "A share", fund: false }];
  const needs = [
    { kind: "tax-classification" as const, securityId: "s1", name: "Acme World", isin: "IE0000000001", proposal: { value: "EQ", citation: null, from: "SOURCE" as const }, choices: CHOICES },
    { kind: "tax-classification" as const, securityId: "s2", name: "Globex Corp", isin: null, proposal: null, choices: CHOICES },
  ];
  const withheld = (key: string, form: string) => line({
    key, form, figure: null, provenance: "WITHHELD", needsReader: true,
    derived: { kind: "withheld", needs, causes: [{ about: { kind: "security", id: "s1", name: "Acme World" }, text: "Acme World has no confirmed type.", group: "No confirmed type", fix: { kind: "need", need: "tax-classification", label: "Choose what each security is" } }] },
  });
  atReading("");
  const p = pack({ forms: [
    { key: "A", ref: "A", subject: null, name: "Form A", plain: "Capital income", reading: "investments", lines: [withheld("a1", "A")], entered: 0, needsReader: 1 },
    { key: "C", ref: "C", subject: null, name: "Form C", plain: "Funds", reading: "investments", lines: [withheld("c1", "C")], entered: 0, needsReader: 1 },
  ] });
  const t = text(render(<TaxFiling pack={p} reading="investments" />));
  assert.equal(t.match(/2 securities need a type/g)?.length, 1, "the task is drawn once for the reading");
  assert.equal(t.match(/Globex Corp/g)?.length, 1, "each security once");
  assert.ok(t.indexOf("Propose with AI") < t.indexOf("Acme World"), "the AI action is above the list");
  assert.match(t, /From your broker/);
  assert.match(t, /Save 1 change/, "the broker's proposal is pre-selected and is the one change to save");
});

test("`?form=` CHOOSES THE FORM WITHIN ITS READING, AND AN UNKNOWN ONE FALLS BACK TO THE FIRST", () => {
  atReading("form=A");
  assert.match(text(render(<TaxFiling pack={pack()} reading="investments" />)), /Form A/);
  atReading("form=B");
  assert.match(text(render(<TaxFiling pack={pack()} reading="investments" />)), /Form A/,
    "a form of another reading is not this reading's");
  atReading("");
});

test("A FORM WITH NO LINES SAYS SO INSTEAD OF DRAWING AN EMPTY SPOTLIGHT", () => {
  atReading("");
  const html = render(<TaxFiling pack={pack()} reading="property" />);
  pageContract(html, "/tax/2025/property");
  assert.match(text(html), /Form B/);
  assert.match(text(html), /No line on Form B is prepared yet/);
  assert.doesNotMatch(html, /aria-label="Copy figure"/);
});

/* ------------------------------ documents ------------------------------ */

test("THE DOCUMENTS READING COUNTS WHAT IS GATHERED AND SHOWS EACH NOTE", () => {
  const html = render(<TaxDocuments pack={pack()} />);
  pageContract(html, "/tax/2025/documents");
  const t = text(html);
  assert.match(t, /1\s*of 2/);
  assert.match(t, /Annual tax statement/);
  assert.match(t, /Blue folder/);
  assert.doesNotMatch(html, FORBIDDEN);
  /* Each document is a record, so the word budget does not count it: the list
     grows with the pack (two properties are two sets of papers), and a real year
     measured 230 words above the fold on a page whose own copy is about 20. */
  assert.equal((html.match(/<li[^>]*data-record/g) ?? []).length, 2);
});

test("WITH NO DOCUMENT ASKED FOR, THE READING SAYS WHERE ONE WOULD COME FROM", () => {
  const html = render(<TaxDocuments pack={pack({ documents: [] })} />);
  pageContract(html, "/tax/2025/documents, none");
  assert.match(text(html), /0\s*of 0/);
  assert.match(text(html), /when a line that rests on it/);
});

test("A YEAR WHOSE FORMS ARE NOT OUT SHOWS LAST YEAR'S NUMBER WITH ITS YEAR, OR NONE, NEVER AN ADMISSION AS A HEADLINE", () => {
  atReading("");
  const unnumbered = pack({ forms: pack().forms.map((f) => ({
    ...f, lines: f.lines.map((l, i) => ({ ...l, line: null, official: null, earlier: i === 0 ? { year: 2024, line: 7 } : null })),
  })) });
  const t = text(render(<TaxFiling pack={unnumbered} reading="investments" />));
  assert.match(t, /Line 7 on the 2024 form/);
  assert.doesNotMatch(t, /not declared/);
});

test("THE DRAWER READS IN ORDER: state, why, the one action, then how and on what authority, the reader's own figure last", async () => {
  /* A withheld line whose fix is an editor drawn under it: the cause says its
     sentence and the editor carries the one button. Invented debits. */
  const { LineDrawer } = await import("@/components/tax/parts");
  const withheld = line({
    key: "a-interest", figure: null, provenance: "WITHHELD", needsReader: true, authority: "Test Act §2; Test Ruling 1",
    derived: {
      kind: "withheld",
      causes: [{ about: null, text: "Found 2 interest debits in your transactions.", fix: { kind: "need", need: "cost-proposals", label: "Confirm them as loan interest" } }],
      needs: [{
        kind: "cost-proposals", propertyId: 1, costKind: "loan-interest", label: "loan interest", currency: "EUR", total: 900,
        proposals: [
          { key: "tx:1", date: "2025-02-01", amount: 450, description: "Darl.-Leistung Zinsen" },
          { key: "tx:2", date: "2025-03-01", amount: 450, description: "Darl.-Leistung Zinsen" },
        ],
      }],
    },
  });
  const html = render(<LineDrawer pack={pack()} line={withheld} formName="Form A" onClose={() => {}} />);
  const t = text(html);
  const at = ["No figure yet", "Found 2 interest debits", "Found in your transactions", "Authority", "Use a different figure"].map((s) => t.indexOf(s));
  assert.ok(at.every((i) => i >= 0), JSON.stringify(at));
  assert.deepEqual([...at].sort((a, b) => a - b), at, "the drawer is out of order");
  assert.doesNotMatch(t, /Confirm them as loan interest/, "the cause does not repeat the editor's button");
  assert.equal(t.split("Confirm all 2 as loan interest").length - 1, 1);
  assert.match(t, /Test Ruling 1/);
  assert.match(t, /Total, 2 debits/);
});

/* --------------------------- certificate lines --------------------------- */

const CERTIFICATE = { key: "certificate", label: "The bank's certificate" };
const ASK = { about: null, text: "Copy it from the bank's certificate.", fix: { kind: "override" as const, label: "Copy it from the bank's certificate" } };
const certified = (over: Partial<PackLine> = {}) => line({
  key: "c-income", plain: "Income the bank taxed", figure: null, provenance: "WITHHELD", needsReader: true,
  causes: [ASK], figureFrom: CERTIFICATE, crossCheck: { kind: "known", khipu: 80, difference: null }, ...over,
});
const onlyLine = (l: PackLine) => pack({ forms: [
  { key: "A", ref: "A", subject: null, name: "Form A", plain: "Capital income", reading: "investments", lines: [l], entered: 0, needsReader: 1 },
] });

test("A CERTIFICATE LINE WITH NO ENTRY LEADS WITH ITS DOCUMENT AND THE INPUT, and Khipu's sum is the check, not the figure", () => {
  atReading("");
  const html = render(<TaxFiling pack={onlyLine(certified())} reading="investments" />);
  pageContract(html, "/tax/2025/investments, a certificate line");
  const t = text(html);
  assert.match(t, /Copy from: The bank's certificate/);
  assert.match(html, /aria-label="Copy from: The bank&#x27;s certificate"/);
  assert.match(t, /Khipu's own sum: .*80/);
  assert.doesNotMatch(html, /aria-label="Copy figure"/, "Khipu's sum is never offered as the figure to copy");
  assert.doesNotMatch(html, FORBIDDEN);
});

test("THE DRAWER OF A CERTIFICATE LINE: the entry first, then Khipu's check with its workings folded, and no 'Use a different figure'", async () => {
  const { LineDrawer } = await import("@/components/tax/parts");
  const l = certified({ override: 92, figure: 92, provenance: "OVERRIDE", needsReader: false, causes: [],
    crossCheck: { kind: "known", khipu: 80, difference: 12 } });
  const html = render(<LineDrawer pack={onlyLine(l)} line={l} formName="Form A" onClose={() => {}} />);
  const t = text(html);
  const at = ["Copy from: The bank's certificate", "Khipu's check", "Khipu's own sum", "How Khipu's sum was worked out", "Authority"].map((s) => t.indexOf(s));
  assert.ok(at.every((i) => i >= 0), JSON.stringify(at));
  assert.deepEqual([...at].sort((a, b) => a - b), at, "the drawer is out of order");
  assert.match(t, /Yours is .*12.* higher/);
  assert.match(html, /var\(--chart-4\)/, "a difference is in the warning tone");
  assert.match(html, /<details[^>]*>.*Summed the interest rows/s, "the workings are folded under the check");
  assert.doesNotMatch(t, /Use a different figure/);
});

test("A CERTIFICATE LINE KHIPU CANNOT CHECK SAYS SO IN ONE SENTENCE, with the causes folded behind it", async () => {
  const { LineDrawer } = await import("@/components/tax/parts");
  const causes = [
    { about: null, text: "An earlier year's loss is not known." },
    { about: null, text: "The bank reports its tax as one figure." },
  ];
  const l = certified({ derived: { kind: "withheld", causes }, causes: [ASK],
    crossCheck: { kind: "withheld", text: "Khipu can't check it: 2 causes.", causes } });
  const html = render(<LineDrawer pack={onlyLine(l)} line={l} formName="Form A" onClose={() => {}} />);
  const t = text(html);
  assert.ok(t.indexOf("Copy from: The bank's certificate") < t.indexOf("Khipu can't check it: 2 causes."));
  assert.match(html, /<details[^>]*>.*An earlier year&#x27;s loss is not known/s);
});

/* ------------------------------- workings ------------------------------- */

test("WORKINGS ARE ONE PRESENTATION: the first rows, a count of the rest, a total, then the notes once", async () => {
  /* The owner saw each staking reward as a sentence AND as a table row. Twelve
     invented rows of 1.25 each: eight shown, four folded, one total. */
  const { Workings } = await import("@/components/tax/parts");
  const sources = Array.from({ length: 12 }, (_, i) => ({ label: `Coin, 2025-${String(i + 1).padStart(2, "0")}, Wallet`, amount: 1.25 }));
  const t = text(render(<Workings workings={["Each reward counts at its value on the day it arrived."]} sources={sources} currency="EUR" />));
  assert.match(t, /Coin, 2025-08, Wallet/);
  assert.doesNotMatch(t, /Coin, 2025-09, Wallet/, "rows past the first eight fold");
  assert.match(t, /4 more/);
  assert.match(t, /Total, 12 rows/);
  assert.match(t, /15\.00/);
  assert.equal(t.split("Each reward counts").length - 1, 1, "a note is said once");
  assert.doesNotMatch(t, FORBIDDEN);
});

/* -------------------------------- copy --------------------------------- */

test("A FIGURE IS COPIED IN THE PACK'S LOCALE, TWO DECIMALS AND NO GROUPING", () => {
  assert.equal(copyText(1234.5, "de-DE"), "1234,50");
  assert.equal(copyText(1234.5, "en-GB"), "1234.50");
  assert.equal(copyText(-12, "de-DE"), "-12,00");
  /* A form field that takes whole euros gets whole euros, so nothing is typed into the cents it does not have. */
  assert.equal(copyText(1234, "de-DE", false), "1234");
});

/* ------------------------------- privacy ------------------------------- */

/* The filing reading is the one that prints amounts; the others are counts and
   names, and `money-guard.test.ts` lists them in NO_AMOUNTS with that reason. */
test("PRIVACY: every amount on the filing reading is behind <Money>", (t) => {
  atReading("");
  privacyContract(t, "/tax/2025/investments", () => render(<TaxFiling pack={pack()} reading="investments" />));
});
