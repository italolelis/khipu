/* ---------------------------------------------------------------------------
   THE TAX SERVICE (#46, ADR-0036, ADR-0009). Everything a Tax pack is, for the
   session's person, through Operations: the list of Tax years, one year's pack,
   and the reader's marks on it.

   A PACK IS BUILT UNDER ITS YEAR'S RESIDENCE, and that is the first decision
   every read makes. The residence comes from the year's recorded row; the open
   year falls back to the profile's jurisdiction, because that is the country the
   reader told Khipu they live in now. An earlier year with no row has NO pack:
   last year's forms under this year's country is the guess the feature exists
   to refuse. A year marked as a change of residence is unsupported and returns
   its reason and nothing else, so no figure can leak from a split year.

   NOTHING HERE KNOWS A FORM. The forms, lines, rules and documents are the
   jurisdiction pack's (`src/lib/tax/types.ts` § forms half); the assembly is
   `src/lib/tax/pack.ts`; the facts a rule reads are built by `taxFacts` below.
   A later slice adds lines to a pack and methods to `TaxFacts`, and this file
   does not change.

   THE WRITES TAKE A WHOLE CHANGE OBJECT, so ticking and overriding are one
   Operation per thing marked (`updateTaxLine`, `updateTaxDocument`), a merge
   over the stored row, the way `updateTransaction` merges. A mark is refused on
   a line or document the year's pack does not declare, and on a year with no
   pack at all: a tick stored against nothing would reappear under whatever pack
   that year later gets.
--------------------------------------------------------------------------- */

import { countryName, getJurisdiction, JURISDICTIONS } from "@/lib/tax/registry";
import { packCsv } from "@/lib/tax/csv";
import {
  assemblePack, declaredDocuments, deriveLines, snapshotInputs, taxYearOf, taxYearWindow, unqualify,
  type DocumentMarks, type LineMarks, type PackBody,
} from "@/lib/tax/pack";
import type { FormSubject, FormSubjectKind, FormsPack, Jurisdiction, PropertyTaxFact, TaxFacts } from "@/lib/tax/types";
/* --- #48 --- */
import { propertyReads, readPropertyFacts, type PropertyReads } from "@/lib/tax/property-facts";
/* --- end #48 --- */
/* --- #47 --- */
import { investmentFacts } from "@/lib/tax/investment-facts";
import type { InvestmentFacts } from "@/lib/tax/types";
/* --- end #47 --- */
/* --- #60 --- */
import { readWorkExpenseFacts, workExpenseReads, type WorkExpenseReads } from "@/lib/tax/work-expense-facts";
import type { WorkExpenseFact, WorkItemKind } from "@/lib/tax/types";
/* --- end #60 --- */
/* --- #61 --- */
import { occupationReads, yearOccupation, type OccupationReads } from "@/lib/tax/occupation";
import { OCCUPATION_MAX } from "@/lib/profile-cards";
/* --- end #61 --- */
import type { Scope } from "@/lib/scope";
import { residenceFor, residenceReads, type Residence, type ResidenceReads } from "@/lib/tax/residence";
import type { StoredDocumentMark, StoredFiledSnapshot, StoredLineMark } from "@/domain/tax";
import { today } from "@/lib/clock";
import { MIN_TAX_YEAR, NOTE_MAX_CHARS } from "@/lib/input-bounds";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

/** Why a year has no pack. Each names a different thing to do, or nothing. */
export type NoPackWhy = "NO_RESIDENCE" | "CHANGED_RESIDENCE" | "NO_FORMS";

/**
 * A year with a pack is OPEN, PREPARING or FILED; one without is in the state that
 * says WHY (US63). They were one state, NO_FORMS, and the list read "No pack" for a
 * year whose residence was simply not recorded yet: a step the reader can take,
 * shown as a gap in Khipu. A move between countries is a third thing again.
 */
export type TaxYearState = "OPEN" | "PREPARING" | "FILED" | NoPackWhy;

export type { Residence };

/* How a withheld line says why, in one line, for a caller that has no drawer (the API, the MCP tool). */
export { causeSummary, firstFix } from "@/lib/tax/causes";

export type TaxPack =
  | (PackBody & {
    kind: "PACK";
    year: number;
    /** FILED while a snapshot exists (#51); otherwise an ended year is PREPARING. */
    state: "OPEN" | "PREPARING" | "FILED";
    /** The year has not ended, so every figure in it may still move. */
    provisional: boolean;
    country: { code: string; name: string };
    currency: string;
    /** The pack's own locale, so a figure is copied the way the filing tool reads it ("1234,56"). */
    locale: string;
    residence: Residence;
    residenceChoices: ResidenceChoice[];
    /** The pack's closed list of work item kinds, for the Employment reading's list; empty when it has none. */
    workItemKinds?: WorkItemKind[];
    /**
     * The occupation this year is prepared under (#61, ADR-0037): the reader's confirmed one, null until they
     * confirm, beside the profile's, which is only what is OFFERED. A Filed year's own is `filing.occupation`.
     */
    occupation: { confirmed: string | null; profile: string | null };
  })
  | {
    kind: "NONE";
    year: number;
    /** The same as `why`: a year with no pack is in the state that says why. */
    state: NoPackWhy;
    /** The year has not ended: its residence is the profile's, changed in Settings. */
    provisional: boolean;
    why: NoPackWhy;
    /** One sentence naming the condition, said the same on the page, the API and MCP. */
    reason: string;
    country: { code: string; name: string } | null;
    residence: Residence;
    residenceChoices: ResidenceChoice[];
  };

/**
 * A country a year's residence may be recorded as: every country with a
 * jurisdiction pack, forms or not. For the page's residence form; the API takes
 * any two-letter code and does not carry this list.
 */
export type ResidenceChoice = { code: string; name: string };

export type TaxYearRow = {
  year: number;
  state: TaxYearState;
  country: { code: string; name: string } | null;
  /** For a year with no pack, why; null otherwise. */
  why: NoPackWhy | null;
  reason: string | null;
  entered: number;
  total: number;
  /** When it was marked Filed (ISO date); null while it is not. */
  filedOn: string | null;
  /**
   * Lines whose figure moved since the filing, removed ones included (US61); null while
   * it is not Filed. On the list so a filed year that needs a correction is visible
   * without opening every year to look.
   */
  changedSinceFiling: number | null;
};

export type TaxYears = {
  openYear: number;
  /** Newest first. */
  years: TaxYearRow[];
  /**
   * The year being prepared: the newest ended year with a pack that is not Filed, else the open
   * year if it has one and nothing has been filed. Null with every ended year filed.
   */
  leading: number | null;
};

/* ------------------------------ residence ------------------------------ */

type Resolved =
  | { ok: true; jurisdiction: Jurisdiction; forms: FormsPack; residence: Residence }
  | { ok: false; why: NoPackWhy; reason: string; residence: Residence };

async function resolve(scope: Scope, year: number, openYear: number, reads: PackReads = packReads(scope)): Promise<Resolved> {
  const residence = await residenceFor(scope, year, openYear, reads.residence);
  if (residence.country === null) {
    return {
      ok: false, why: "NO_RESIDENCE", residence,
      reason: year === openYear
        ? "No country of residence is set, so Khipu cannot tell which forms apply"
        : `No residence is recorded for ${year}, so Khipu cannot tell which forms applied`,
    };
  }
  if (residence.changedResidence) {
    return {
      ok: false, why: "CHANGED_RESIDENCE", residence,
      reason: `You moved country in ${year}, and Khipu does not prepare a year split between two countries`,
    };
  }
  const jurisdiction = getJurisdiction(residence.country);
  if (jurisdiction.code !== residence.country || !jurisdiction.forms) {
    return { ok: false, why: "NO_FORMS", residence, reason: `No tax forms for ${countryName(residence.country)} yet` };
  }
  return { ok: true, jurisdiction, forms: jurisdiction.forms, residence };
}

/* -------------------------------- facts -------------------------------- */

/**
 * The facts a rule may read, for one person and one Tax year.
 *
 * THE ONE PLACE A LATER SLICE ADDS A FACT: a method on `TaxFacts` and its read
 * here, so the rule that needs it stays pure.
 */
/* --- #47 --- */
/**
 * Facts that do not depend on the year, read once per Operation and shared by
 * every pack it builds, keyed by the pack's country. Passed in, never held at
 * module level: a cache that outlived the Operation would serve a ledger from
 * before the import that changed it.
 */
type SharedFacts = Map<string, Promise<InvestmentFacts>>;
/* --- end #47 --- */

/**
 * EVERY READ A PACK MAKES THAT DOES NOT DEPEND ON ITS YEAR, read once per
 * Operation and shared by every pack it builds. `getTaxYears` builds one pack per
 * year listed, and read per year, residences, marks, snapshots, properties,
 * costs, loans, rates and each loan's schedule were a query per table per year: a
 * loop of queries inside a loop of years. Marks and snapshots are read for every
 * year of a jurisdiction at once and filtered here.
 *
 * Built per Operation, never held at module level, for `SharedFacts`' reason.
 */
type PackReads = {
  investments: SharedFacts;
  residence: ResidenceReads;
  properties: PropertyReads;
  workExpenses: WorkExpenseReads;
  occupation: OccupationReads; // #61
  marks(code: string): Promise<{ lines: StoredLineMark[]; documents: StoredDocumentMark[]; filed: StoredFiledSnapshot[] }>;
};

function packReads(scope: Scope): PackReads {
  const marks = new Map<string, ReturnType<PackReads["marks"]>>();
  return {
    investments: new Map(),
    residence: residenceReads(scope),
    properties: propertyReads(scope),
    workExpenses: workExpenseReads(scope),
    occupation: occupationReads(scope),
    marks(code) {
      let m = marks.get(code);
      if (!m) {
        m = Promise.all([
          scope.store.tax.lineMarks(code), scope.store.tax.documentMarks(code), scope.store.tax.filedSnapshots(code),
        ]).then(([lines, documents, filed]) => ({ lines, documents, filed }));
        marks.set(code, m);
      }
      return m;
    },
  };
}

function taxFacts(
  scope: Scope, year: number, jurisdiction: Jurisdiction, residence: string, reads: PackReads = packReads(scope),
): TaxFacts {
  const shared = reads.investments;
  const window = taxYearWindow(year);
  /* --- #48 --- */
  /* LAZY AND MEMOISED: read once, and only when a rule asks, so a pack whose
     rules need no property (every line of a reader with none) costs nothing. */
  let properties: Promise<PropertyTaxFact[]> | undefined;
  /* --- end #48 --- */
  const readProperties = () => (properties ??= readPropertyFacts(scope, window, jurisdiction.currency, reads.properties));
  /* --- #60 --- */
  let workExpenses: Promise<WorkExpenseFact[]> | undefined;
  const readWorkExpenses = () => (workExpenses ??= readWorkExpenseFacts(scope, window.to, jurisdiction.currency, reads.workExpenses));
  /* --- end #60 --- */
  return {
    year, ...window, currency: jurisdiction.currency,
    subject: null,
    subjects: (kind) => subjectsOf(kind, readProperties, readWorkExpenses),
    /* --- #48 --- */
    residence,
    properties: readProperties,
    /* --- end #48 --- */
    /* --- #60 --- */
    workExpenses: readWorkExpenses,
    /* --- end #60 --- */
    /* --- #47 --- */
    investments: () => {
      let facts = shared.get(jurisdiction.code);
      if (!facts) {
        facts = investmentFacts(scope, { code: jurisdiction.code, currency: jurisdiction.currency, forms: jurisdiction.forms! });
        shared.set(jurisdiction.code, facts);
      }
      return facts;
    },
    /* --- end #47 --- */
  };
}

/**
 * The reader's subjects of one kind, for a form filed per subject. A property is
 * a subject whatever its use: one with nothing to declare (a home) derives no
 * line, and the pack drops an instance with none.
 */
async function subjectsOf(
  kind: FormSubjectKind, properties: () => Promise<PropertyTaxFact[]>, workExpenses: () => Promise<WorkExpenseFact[]>,
): Promise<FormSubject[]> {
  switch (kind) {
    case "property":
      return (await properties()).map((p) => ({ kind, id: String(p.id), name: p.name }));
    /* EVERY CONFIRMED WORK EXPENSE bought by the year's end, not only those with a figure this year: this is what a
       receipt mark is checked against, and which receipts the checklist lists is each line's own declaration. */
    case "work-expense":
      return (await workExpenses()).map((w) => ({ kind, id: String(w.transactionId), name: w.name }));
  }
}

/* -------------------------------- pack --------------------------------- */

function openYearOf(): number {
  return taxYearOf(today());
}

function stateOf(year: number, openYear: number, filed: boolean): "OPEN" | "PREPARING" | "FILED" {
  return year >= openYear ? "OPEN" : filed ? "FILED" : "PREPARING";
}

async function buildPack(
  scope: Scope, year: number, openYear: number, reads: PackReads = packReads(scope),
): Promise<TaxPack> {
  const r = await resolve(scope, year, openYear, reads);
  const residenceChoices = JURISDICTIONS.filter((j) => j.code !== "XX").map((j) => ({ code: j.code, name: j.name }));
  if (!r.ok) {
    const code = r.residence.country;
    return {
      kind: "NONE", year, state: r.why, provisional: year >= openYear, why: r.why, reason: r.reason, residence: r.residence,
      country: code ? { code, name: countryName(code) } : null, residenceChoices,
    };
  }
  const { jurisdiction, forms } = r;
  const open = year >= openYear;
  const [derived, marks, occupation] = await Promise.all([
    deriveLines(forms, taxFacts(scope, year, jurisdiction, r.residence.country ?? jurisdiction.code, reads), open),
    reads.marks(jurisdiction.code),
    yearOccupation(scope, year, reads.occupation),
  ]);
  const lineRows = marks.lines.filter((m) => m.year === year);
  const docRows = marks.documents.filter((m) => m.year === year);
  const filed = marks.filed.find((s) => s.year === year) ?? null;
  const lineMarks: LineMarks = new Map(lineRows.map((m) => [m.lineKey, { entered: m.entered, override: m.override }]));
  const documentMarks: DocumentMarks = new Map(docRows.map((m) => [m.documentKey, { gathered: m.gathered, note: m.note }]));
  return {
    kind: "PACK", year, state: stateOf(year, openYear, filed !== null), provisional: open,
    country: { code: jurisdiction.code, name: jurisdiction.name },
    currency: jurisdiction.currency, locale: jurisdiction.locale, residence: r.residence, residenceChoices,
    workItemKinds: forms.workItemKinds ?? [],
    occupation: occupation.kind === "confirmed"
      ? { confirmed: occupation.value, profile: (await reads.occupation.profile()) }
      : { confirmed: null, profile: occupation.profile },
    ...assemblePack(forms, year, derived, lineMarks, documentMarks, filed),
  };
}

function checkYear(year: number, openYear: number): void {
  if (!Number.isInteger(year)) throw new OperationNotFound("A Tax year is a whole year, such as 2025.");
  if (year > openYear) throw new OperationNotFound(`${year} has not begun, so it has no Tax pack.`);
  if (year < MIN_TAX_YEAR) throw new OperationNotFound(`Khipu builds Tax packs from ${MIN_TAX_YEAR}; ${year} is before that.`);
}

/** The pack a write applies to, or a refusal naming why that year takes no marks. */
async function packForMarks(scope: Scope, year: number): Promise<{ code: string; forms: FormsPack; facts: TaxFacts }> {
  const openYear = openYearOf();
  checkYear(year, openYear);
  const r = await resolve(scope, year, openYear);
  if (!r.ok) throw new OperationRefused(`${r.reason}, so there is nothing to mark.`);
  return { code: r.jurisdiction.code, forms: r.forms, facts: taxFacts(scope, year, r.jurisdiction, r.residence.country ?? r.jurisdiction.code) };
}

/**
 * Whether a key a write names is one the year's pack can carry: a declared key
 * on an ordinary form, or a declared key qualified with one of the reader's own
 * subjects on a form filed per subject. A tick stored under a subject that is
 * not the reader's, or under the bare key of a per-subject form, would be a mark
 * on nothing that later reappears on something.
 */
async function instanceExists(
  facts: TaxFacts, forms: FormsPack, key: string, declared: (k: string) => string[] | null,
): Promise<boolean> {
  const { key: base, subject } = unqualify(key);
  const formKeys = declared(base);
  if (!formKeys) return false;
  /* A DOCUMENT DECLARED `per` A SUBJECT KIND IS ONLY EVER AN INSTANCE OF IT (a Work expense's receipt): the bare key is
     a mark on nothing, and the subject must be one the reader has. */
  const perKind = Object.values(forms.documents).flat().find((d) => d.key === base)?.per ?? null;
  if (perKind) {
    return subject?.kind === perKind && (await facts.subjects(perKind)).some((s) => s.id === subject.id);
  }
  const kinds = new Set(forms.forms.filter((f) => formKeys.includes(f.key)).map((f) => f.per ?? null));
  if (!subject) return kinds.has(null);
  if (!kinds.has(subject.kind as FormSubjectKind)) return false;
  return (await facts.subjects(subject.kind as FormSubjectKind)).some((s) => s.id === subject.id);
}

/* ------------------------------ operations ----------------------------- */

/** One Tax year's pack: every line's figure or reason, the reader's marks and the documents. */
export const getTaxPack = defineOperation({
  name: "getTaxPack",
  permission: "khipu.tax.read",
  kind: "read",
  run: async (ctx: Ctx, input: { year: number }): Promise<TaxPack> => {
    const openYear = openYearOf();
    checkYear(input.year, openYear);
    return buildPack(ctx.scope, input.year, openYear);
  },
});

/**
 * One Tax year's pack as CSV, for an advisor (#43 US5): `packCsv` over the same
 * pack `getTaxPack` returns, so the two cannot disagree. A year with no pack is
 * refused with its reason; an empty file would read as "nothing to declare".
 */
export const exportTaxPack = defineOperation({
  name: "exportTaxPack",
  permission: "khipu.tax.read",
  kind: "read",
  run: async (ctx: Ctx, input: { year: number }): Promise<{ filename: string; csv: string }> => {
    const openYear = openYearOf();
    checkYear(input.year, openYear);
    const pack = await buildPack(ctx.scope, input.year, openYear);
    if (pack.kind === "NONE") throw new OperationRefused(`${pack.reason}, so there is nothing to export for ${input.year}.`);
    return { filename: `khipu-tax-${input.year}-${pack.country.code.toLowerCase()}.csv`, csv: packCsv(pack) };
  },
});

/**
 * Every Tax year from the first year Khipu holds transactions for up to the open
 * year, newest first, each with its state.
 *
 * EACH ROW BUILDS ITS PACK, because "3 of 13 entered" needs the lines the pack
 * actually has. Bounded by the years of history, a handful; if a later slice
 * makes a pack expensive, this is the read to give a count-only path.
 */
export const getTaxYears = defineOperation({
  name: "getTaxYears",
  permission: "khipu.tax.read",
  kind: "read",
  run: async (ctx: Ctx, _input: undefined): Promise<TaxYears> => {
    const openYear = openYearOf();
    const span = await ctx.scope.store.reports.transactionSpan();
    /* CLAMPED AT THE FLOOR. A transaction dated year 1 (a manual one accepts any
       date) used to list two thousand years, one full pack build each. */
    const first = Math.max(Math.min(span.first ? taxYearOf(span.first) : openYear, openYear), MIN_TAX_YEAR);
    const years: TaxYearRow[] = [];
    const reads = packReads(ctx.scope); // one read per table for every year listed
    for (let y = openYear; y >= first; y--) {
      const p = await buildPack(ctx.scope, y, openYear, reads);
      years.push(p.kind === "PACK"
        ? {
          year: y, state: p.state, country: p.country, why: null, reason: null, entered: p.entered, total: p.total,
          filedOn: p.filing?.filedOn ?? null, changedSinceFiling: p.filing?.changed ?? null,
        }
        : { year: y, state: p.state, country: p.country, why: p.why, reason: p.reason, entered: 0, total: 0, filedOn: null, changedSinceFiling: null });
    }
    /* WITH EVERY ENDED YEAR FILED THERE IS NOTHING LEFT TO PREPARE, and the open year
       does not take the lead then: the list says "All filed" (#51). The open year leads
       only when no year has been filed, which is the reader still starting out. */
    const anyFiled = years.some((r) => r.state === "FILED");
    const leading = years.find((r) => r.state === "PREPARING")?.year
      ?? (anyFiled ? undefined : years.find((r) => r.state === "OPEN")?.year)
      ?? null;
    return { openYear, years, leading };
  },
});

export type TaxResidenceInput = { year: number; country: string; changedResidence: boolean };

/** Record where the reader lived for tax in one year. */
export const setTaxResidence = defineOperation<TaxResidenceInput, { year: number; country: string; changedResidence: boolean }>({
  name: "setTaxResidence",
  permission: "khipu.tax.write",
  kind: "write",
  target: (input) => `tax-year:${input.year}`,
  run: async (ctx, input) => {
    const openYear = openYearOf();
    if (!Number.isInteger(input.year) || input.year > openYear || input.year < MIN_TAX_YEAR) {
      throw new OperationRefused(`A residence is recorded for a Tax year from ${MIN_TAX_YEAR} that has begun, up to ${openYear}.`);
    }
    const country = input.country.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(input.country.trim())) {
      throw new OperationRefused("A residence is a two-letter country code, such as DE.");
    }
    const row = { year: input.year, country, changedResidence: Boolean(input.changedResidence) };
    await ctx.scope.store.tax.setResidence(row);
    return row;
  },
});

export type TaxLineChange = { entered?: boolean; override?: number | null };

/** Tick a line entered, or set or clear its Line override. */
export const updateTaxLine = defineOperation<
  { year: number; line: string; change: TaxLineChange },
  { year: number; line: string; entered: boolean; override: number | null }
>({
  name: "updateTaxLine",
  permission: "khipu.tax.write",
  kind: "write",
  target: (input) => `tax-line:${input.year}:${input.line}`,
  run: async (ctx, { year, line, change }) => {
    if (change.entered === undefined && change.override === undefined) {
      throw new OperationRefused("Say what to change: entered, override, or both.");
    }
    if (change.override !== undefined && change.override !== null && !Number.isFinite(change.override)) {
      throw new OperationRefused("A Line override is a figure, or null to clear it.");
    }
    const { code, forms, facts } = await packForMarks(ctx.scope, year);
    const lineForms = (k: string) => {
      const l = forms.lines.find((x) => x.key === k);
      return l ? [l.form] : null;
    };
    if (!(await instanceExists(facts, forms, line, lineForms))) {
      throw new OperationNotFound(`The ${year} pack has no line ${line}.`);
    }
    const stored = (await ctx.scope.store.tax.lineMarks(code, year)).find((m) => m.lineKey === line);
    const next = {
      jurisdiction: code, year, lineKey: line,
      entered: change.entered ?? stored?.entered ?? false,
      override: change.override !== undefined ? change.override : (stored?.override ?? null),
    };
    await ctx.scope.store.tax.markLine(next);
    return { year, line, entered: next.entered, override: next.override };
  },
});

export type TaxDocumentChange = { gathered?: boolean; note?: string | null };

/** Tick a document gathered, or set its note. A blank note clears it. */
export const updateTaxDocument = defineOperation<
  { year: number; document: string; change: TaxDocumentChange },
  { year: number; document: string; gathered: boolean; note: string | null }
>({
  name: "updateTaxDocument",
  permission: "khipu.tax.write",
  kind: "write",
  target: (input) => `tax-document:${input.year}:${input.document}`,
  run: async (ctx, { year, document, change }) => {
    if (change.gathered === undefined && change.note === undefined) {
      throw new OperationRefused("Say what to change: gathered, note, or both.");
    }
    if ((change.note?.trim().length ?? 0) > NOTE_MAX_CHARS) {
      throw new OperationRefused(`A note is at most ${NOTE_MAX_CHARS} characters.`);
    }
    const { code, forms, facts } = await packForMarks(ctx.scope, year);
    /* The forms whose lines rest on the document: its instance is one of theirs. */
    const documentForms = (k: string) => {
      if (!declaredDocuments(forms).has(k)) return null;
      const kinds = Object.entries(forms.documents).filter(([, ds]) => ds.some((d) => d.key === k)).map(([kind]) => kind);
      return [...new Set(forms.lines.filter((l) => kinds.includes(l.kind)).map((l) => l.form))];
    };
    if (!(await instanceExists(facts, forms, document, documentForms))) {
      throw new OperationNotFound(`The ${year} pack has no document ${document}.`);
    }
    const stored = (await ctx.scope.store.tax.documentMarks(code, year)).find((m) => m.documentKey === document);
    const note = change.note !== undefined ? (change.note?.trim() || null) : (stored?.note ?? null);
    const next = {
      jurisdiction: code, year, documentKey: document,
      gathered: change.gathered ?? stored?.gathered ?? false, note,
    };
    await ctx.scope.store.tax.markDocument(next);
    return { year, document, gathered: next.gathered, note: next.note };
  },
});

/* --- #51 FILED SNAPSHOTS ------------------------------------------------- */

/**
 * Mark an ended Tax year's pack Filed, or unfile it.
 *
 * FILING STORES THE FORM INPUTS AS THEY STAND (ADR-0008): the pack built now, line
 * by line, is what the reader sent, and a later import that moves one is shown on
 * that line as "changed since filed" (`PackLine.sinceFiling`), something to tell
 * the tax office. FILING AGAIN REPLACES THE SNAPSHOT, which is how an amended
 * return becomes the new baseline. Unfiling discards it: the state falls back to
 * PREPARING, and nothing about the pack's figures was ever stored to lose.
 *
 * ONLY AN ENDED YEAR CAN BE FILED. The open year's figures are provisional by
 * definition, so a snapshot of them would record a guess as what was sent.
 */
export const updateTaxFiling = defineOperation<
  { year: number; filed: boolean },
  { year: number; filed: boolean; filedOn: string | null }
>({
  name: "updateTaxFiling",
  permission: "khipu.tax.write",
  kind: "write",
  target: (input) => `tax-filing:${input.year}`,
  run: async (ctx, { year, filed }) => {
    if (typeof filed !== "boolean") throw new OperationRefused("Say whether the pack is filed: true or false.");
    const { code } = await packForMarks(ctx.scope, year);
    if (!filed) {
      await ctx.scope.store.tax.discardFiledSnapshot(code, year);
      return { year, filed: false, filedOn: null };
    }
    const openYear = openYearOf();
    if (year >= openYear) {
      throw new OperationRefused(`${year} has not ended, so its figures are provisional and there is nothing to file yet.`);
    }
    const pack = await buildPack(ctx.scope, year, openYear);
    if (pack.kind !== "PACK") throw new OperationRefused(`${pack.reason}, so there is nothing to file.`);
    const filedOn = today();
    /* THE OCCUPATION IS KEPT WITH THE FIGURES (#61): a Filed pack shows what it was prepared under, and a later
       confirmation or profile edit is shown beside it, never over it. None confirmed is stored as none, not as
       the profile's value, which is an offer. */
    await ctx.scope.store.tax.saveFiledSnapshot({
      jurisdiction: code, year, filedOn, inputs: snapshotInputs(pack.forms), occupation: pack.occupation.confirmed,
    });
    return { year, filed: true, filedOn };
  },
});
/* --- end #51 --- */

/* --- #61 THE YEAR'S OCCUPATION ---------------------------------------------- */

/**
 * Confirm what the reader did for a living in one Tax year, or take the confirmation back.
 *
 * THE VALUE BELONGS TO THE YEAR AND NEVER TOUCHES THE PROFILE. The Employment reading offers the profile's
 * occupation; confirming it stores it HERE, so a later profile edit cannot change what an earlier year was
 * prepared under, and stating a different value changes this year only (ADR-0037). A blank value or null
 * clears the confirmation, so the year is unconfirmed again rather than confirmed as nothing.
 *
 * A FILED YEAR'S SNAPSHOT IS NOT REWRITTEN: confirming after filing changes what the year says now, and
 * `filing.occupation` still says what it was filed under. Filing again re-baselines it, as it does the figures.
 */
export const updateTaxOccupation = defineOperation<
  { year: number; occupation: string | null },
  { year: number; occupation: string | null }
>({
  name: "updateTaxOccupation",
  permission: "khipu.tax.write",
  kind: "write",
  target: (input) => `tax-occupation:${input.year}`,
  run: async (ctx, { year, occupation }) => {
    const value = occupation?.trim() || null;
    if (value !== null && value.length > OCCUPATION_MAX) {
      throw new OperationRefused(`An occupation is at most ${OCCUPATION_MAX} characters.`);
    }
    await packForMarks(ctx.scope, year); // refuses a year not begun and a year with no pack
    if (value === null) await ctx.scope.store.tax.clearOccupation(year);
    else await ctx.scope.store.tax.setOccupation(year, value);
    return { year, occupation: value };
  },
});
/* --- end #61 --- */
