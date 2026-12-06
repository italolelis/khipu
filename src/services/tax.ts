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

import { getJurisdiction, JURISDICTIONS } from "@/lib/tax/registry";
import {
  assemblePack, declaredDocuments, deriveLines, taxYearOf, taxYearWindow,
  type DocumentMarks, type LineMarks, type PackBody,
} from "@/lib/tax/pack";
import type { FormsPack, Jurisdiction, PropertyTaxFact, TaxFacts } from "@/lib/tax/types";
/* --- #48 --- */
import { readPropertyFacts } from "@/lib/tax/property-facts";
/* --- end #48 --- */
/* --- #47 --- */
import { investmentFacts } from "@/lib/tax/investment-facts";
import type { InvestmentFacts } from "@/lib/tax/types";
/* --- end #47 --- */
import type { Scope } from "@/lib/scope";
import { today } from "@/lib/subscriptions/cadence";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

export type TaxYearState = "OPEN" | "PREPARING" | "FILED" | "NO_FORMS";

/** Why a year has no pack. Each names a different thing to do, or nothing. */
export type NoPackWhy = "NO_RESIDENCE" | "CHANGED_RESIDENCE" | "NO_FORMS";

export type Residence = {
  /** ISO 3166-1 alpha-2, or null when none is known for the year. */
  country: string | null;
  /** Where it came from: the year's own record, or the profile for the open year. */
  source: "RECORDED" | "PROFILE" | "NONE";
  changedResidence: boolean;
};

export type TaxPack =
  | (PackBody & {
    kind: "PACK";
    year: number;
    /**
     * FILED is declared and never produced yet: marking a pack Filed, with its
     * snapshot, is its own slice (#43). Until then an ended year is PREPARING.
     */
    state: Exclude<TaxYearState, "NO_FORMS">;
    /** The year has not ended, so every figure in it may still move. */
    provisional: boolean;
    country: { code: string; name: string };
    currency: string;
    /** The pack's own locale, so a figure is copied the way the filing tool reads it ("1234,56"). */
    locale: string;
    residence: Residence;
    residenceChoices: ResidenceChoice[];
  })
  | {
    kind: "NONE";
    year: number;
    state: "NO_FORMS";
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
  /** When it was marked Filed. Always null until Filed is built (#43). */
  filedOn: string | null;
};

export type TaxYears = {
  openYear: number;
  /** Newest first. */
  years: TaxYearRow[];
  /** The year being prepared: the newest ended year with a pack, else the open year if it has one. */
  leading: number | null;
};

/* ------------------------------ residence ------------------------------ */

/** A country's English name, for a country no pack names. */
function countryName(code: string): string {
  const pack = JURISDICTIONS.find((j) => j.code === code);
  if (pack) return pack.name;
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

async function residenceFor(scope: Scope, year: number, openYear: number): Promise<Residence> {
  const recorded = (await scope.store.tax.residences()).find((r) => r.year === year);
  if (recorded) return { country: recorded.country, source: "RECORDED", changedResidence: recorded.changedResidence };
  if (year === openYear) {
    const profile = (await scope.store.meta.read())?.residence ?? null;
    if (profile) return { country: profile, source: "PROFILE", changedResidence: false };
  }
  return { country: null, source: "NONE", changedResidence: false };
}

type Resolved =
  | { ok: true; jurisdiction: Jurisdiction; forms: FormsPack; residence: Residence }
  | { ok: false; why: NoPackWhy; reason: string; residence: Residence };

async function resolve(scope: Scope, year: number, openYear: number): Promise<Resolved> {
  const residence = await residenceFor(scope, year, openYear);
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

function taxFacts(
  scope: Scope, year: number, jurisdiction: Jurisdiction, residence: string,
  /* --- #47 --- */ shared: SharedFacts = new Map(), /* --- end #47 --- */
): TaxFacts {
  const window = taxYearWindow(year);
  /* --- #48 --- */
  /* LAZY AND MEMOISED: read once, and only when a rule asks, so a pack whose
     rules need no property (every line of a reader with none) costs nothing. */
  let properties: Promise<PropertyTaxFact[]> | undefined;
  /* --- end #48 --- */
  return {
    year, ...window, currency: jurisdiction.currency,
    /* --- #48 --- */
    residence,
    properties: () => (properties ??= readPropertyFacts(scope, window, jurisdiction.currency)),
    /* --- end #48 --- */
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

/* -------------------------------- pack --------------------------------- */

function openYearOf(): number {
  return taxYearOf(today());
}

function stateOf(year: number, openYear: number): "OPEN" | "PREPARING" {
  return year >= openYear ? "OPEN" : "PREPARING";
}

async function buildPack(
  scope: Scope, year: number, openYear: number,
  /* --- #47 --- */ shared: SharedFacts = new Map(), /* --- end #47 --- */
): Promise<TaxPack> {
  const r = await resolve(scope, year, openYear);
  const residenceChoices = JURISDICTIONS.filter((j) => j.code !== "XX").map((j) => ({ code: j.code, name: j.name }));
  if (!r.ok) {
    const code = r.residence.country;
    return {
      kind: "NONE", year, state: "NO_FORMS", provisional: year >= openYear, why: r.why, reason: r.reason, residence: r.residence,
      country: code ? { code, name: countryName(code) } : null, residenceChoices,
    };
  }
  const { jurisdiction, forms } = r;
  const open = year >= openYear;
  const [derived, lineRows, docRows] = await Promise.all([
    deriveLines(forms, taxFacts(scope, year, jurisdiction, r.residence.country ?? jurisdiction.code, shared), open),
    scope.store.tax.lineMarks(jurisdiction.code, year),
    scope.store.tax.documentMarks(jurisdiction.code, year),
  ]);
  const lineMarks: LineMarks = new Map(lineRows.map((m) => [m.lineKey, { entered: m.entered, override: m.override }]));
  const documentMarks: DocumentMarks = new Map(docRows.map((m) => [m.documentKey, { gathered: m.gathered, note: m.note }]));
  return {
    kind: "PACK", year, state: stateOf(year, openYear), provisional: open,
    country: { code: jurisdiction.code, name: jurisdiction.name },
    currency: jurisdiction.currency, locale: jurisdiction.locale, residence: r.residence, residenceChoices,
    ...assemblePack(forms, year, derived, lineMarks, documentMarks),
  };
}

function checkYear(year: number, openYear: number): void {
  if (!Number.isInteger(year)) throw new OperationNotFound("A Tax year is a whole year, such as 2025.");
  if (year > openYear) throw new OperationNotFound(`${year} has not begun, so it has no Tax pack.`);
}

/** The pack a write applies to, or a refusal naming why that year takes no marks. */
async function packForMarks(scope: Scope, year: number): Promise<{ code: string; forms: FormsPack }> {
  const openYear = openYearOf();
  checkYear(year, openYear);
  const r = await resolve(scope, year, openYear);
  if (!r.ok) throw new OperationRefused(`${r.reason}, so there is nothing to mark.`);
  return { code: r.jurisdiction.code, forms: r.forms };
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
    const first = Math.min(span.first ? taxYearOf(span.first) : openYear, openYear);
    const years: TaxYearRow[] = [];
    const shared: SharedFacts = new Map(); // #47: one ledger for every year listed
    for (let y = openYear; y >= first; y--) {
      const p = await buildPack(ctx.scope, y, openYear, shared);
      years.push(p.kind === "PACK"
        ? { year: y, state: p.state, country: p.country, why: null, reason: null, entered: p.entered, total: p.total, filedOn: null }
        : { year: y, state: "NO_FORMS", country: p.country, why: p.why, reason: p.reason, entered: 0, total: 0, filedOn: null });
    }
    const leading = years.find((r) => r.state === "PREPARING")?.year
      ?? years.find((r) => r.state === "OPEN")?.year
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
    if (!Number.isInteger(input.year) || input.year > openYear) {
      throw new OperationRefused(`A residence is recorded for a Tax year that has begun, up to ${openYear}.`);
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
    const { code, forms } = await packForMarks(ctx.scope, year);
    if (!forms.lines.some((l) => l.key === line)) {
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
    const { code, forms } = await packForMarks(ctx.scope, year);
    if (!declaredDocuments(forms).has(document)) {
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
