import { after, before } from "node:test";
import { JURISDICTIONS } from "@/lib/tax/jurisdictions";
import type { FormsPack, Jurisdiction } from "@/lib/tax/types";

/* ---------------------------------------------------------------------------
   A TEST PACK, "ZZ" (#46). Germany declares its forms with no lines yet, so the
   filing behaviour (ticks, overrides, withheld lines, the open year, the
   checklist) is exercised against this one, registered for one test file at a
   time. Four lines on form A: one known, one withheld with a fix, one resting on
   31 December, and one absent so the letting document is never asked for.
   Invented figures only.
--------------------------------------------------------------------------- */

export const OPEN = new Date().getUTCFullYear();
export const LAST = OPEN - 1;

export const TEST_FORMS: FormsPack = {
  reviewedYear: 2026,
  forms: [
    { key: "A", name: "Form A", plain: "Things", reading: "investments" },
    { key: "B", name: "Form B", plain: "Other things", reading: "property" },
  ],
  lines: [
    {
      key: "a-known", form: "A", plain: "Known line", explanation: "Always known.", kind: "income",
      rule: {
        authority: "§1 Test",
        derive: (f) => ({ kind: "known", value: f.year === LAST ? 120 : 80, workings: ["Summed"], sources: [{ label: "Bank", amount: 80 }] }),
      },
    },
    {
      key: "a-withheld", form: "A", plain: "Withheld line", explanation: "Needs data.", kind: "income",
      rule: { authority: "§2 Test", derive: () => ({ kind: "withheld", causes: [{ about: null, text: "The broker reports no tax.", fix: { kind: "text", label: "Import the CSV" } }] }) },
    },
    {
      key: "a-year-end", form: "A", plain: "Year-end line", explanation: "Needs 31 December.", kind: "levy",
      rule: { authority: "§3 Test", needsYearEnd: true, derive: () => ({ kind: "known", value: 7, workings: [], sources: [] }) },
    },
    {
      key: "b-absent", form: "B", plain: "Nothing to declare", explanation: "Absent.", kind: "letting",
      rule: { authority: "§4 Test", derive: () => ({ kind: "absent" }) },
    },
  ],
  lineMaps: { [LAST]: { "a-known": { line: 7, official: "Bekannte Zeile" } } },
  matching: {},
  rates: [],
  documents: {
    income: [{ key: "statement", label: "Annual statement", why: "Backs the income lines." }],
    letting: [{ key: "lease", label: "Lease", why: "Backs the letting lines." }],
  },
  jointAccountShare: { share: 0.5, authority: "§0 Test" },
};

export const TEST_PACK: Jurisdiction = {
  code: "ZZ", name: "Testland", currency: "EUR", locale: "en-GB", brief: "", allowances: [],
  reviewedYear: 2026, fields: [], forms: TEST_FORMS,
};

/** Register the test pack for the calling file's tests, and remove it after. */
export function withTestPack(): void {
  before(() => { JURISDICTIONS.push(TEST_PACK); });
  after(() => { JURISDICTIONS.splice(JURISDICTIONS.indexOf(TEST_PACK), 1); });
}
