/* ---------------------------------------------------------------------------
   A Tax pack, assembled from what a jurisdiction's forms half declares (#46,
   ADR-0036). Pure: the rules are handed their facts, the reader's marks are
   handed in, and nothing here reads a database.

   THIS IS THE ONLY PLACE A FORM INPUT MEETS A LINE OVERRIDE, and the order is
   fixed: the override outranks the derived figure, and the derived figure is
   kept beside it, known or withheld, so a difference is visible rather than
   lost (GLOSSARY § Line override).

   THE OPEN YEAR'S YEAR-END LINES ARE WITHHELD HERE, NOT IN EACH RULE. A rule
   declares `needsYearEnd` and never runs before the year is over: a levy priced
   on 31 December guessed from a price in June is the confident wrong number the
   pack exists to refuse, and a flag one rule forgets is exactly how it would
   appear.
--------------------------------------------------------------------------- */

import type {
  FormInput, FormLine, FormsPack, LinePlacement, TaxDocument, TaxFacts, TaxForm,
} from "./types";

/** The Tax years a calendar-year jurisdiction runs, by date. */
export function taxYearOf(date: string): number {
  return Number(date.slice(0, 4));
}

/** First and last day of a calendar Tax year. */
export function taxYearWindow(year: number): { from: string; to: string } {
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

/** Where a line sits on one year's form, or null when that year's layout is not declared. */
export function placementOf(forms: FormsPack, year: number, lineKey: string): LinePlacement | null {
  return forms.lineMaps[year]?.[lineKey] ?? null;
}

/** The reader's marks, as the pack reads them. */
export type LineMarks = Map<string, { entered: boolean; override: number | null }>;
export type DocumentMarks = Map<string, { gathered: boolean; note: string | null }>;

/** One line as the pack shows it. */
export type PackLine = {
  key: string;
  form: string;
  /** Null when the year's layout is not declared: shown with no number rather than last year's. */
  line: number | null;
  official: string | null;
  plain: string;
  explanation: string;
  authority: string;
  /** What Khipu derived, known or withheld. Kept even under an override. */
  derived: Exclude<FormInput, { kind: "absent" }>;
  /** The reader's own figure, which outranks `derived`. */
  override: number | null;
  /** What goes on the form: the override, else the derived figure, else null. */
  figure: number | null;
  provenance: "DERIVED" | "OVERRIDE" | "WITHHELD";
  entered: boolean;
  /** Withheld with an action the reader can take, and no figure of their own. */
  needsReader: boolean;
  /** Keys of the documents it rests on. */
  documents: string[];
  /** How the figure differs from the one filed, when the pack is Filed and it does; else null. */
  sinceFiling: SinceFiling | null;
};

export type PackForm = TaxForm & {
  lines: PackLine[];
  entered: number;
  needsReader: number;
};

export type PackDocument = TaxDocument & {
  gathered: boolean;
  note: string | null;
  /** The keys of the lines in this pack that rest on it. */
  lines: string[];
};

/* --- #51 FILED SNAPSHOTS --------------------------------------------------- */

/** What a Filed pack remembers of each line: what went on the form, and Khipu's own figure. Null is withheld. */
export type FiledInputs = Record<string, { figure: number | null; derived: number | null }>;
export type FiledSnapshot = { filedOn: string; inputs: FiledInputs };

/** A line whose figure is not the one filed. `added` is a line the filing did not have at all. */
export type SinceFiling = { was: number | null; added: boolean };

/** A line the filing had and the pack no longer shows. */
export type RemovedSinceFiling = { key: string; plain: string; was: number | null };

export type PackFiling = {
  filedOn: string;
  /** Lines whose figure moved, plus the ones removed: what there is to tell the tax office. */
  changed: number;
  removed: RemovedSinceFiling[];
};

/**
 * The inputs to store when a pack is marked Filed: every line the pack shows, as it
 * stands. Withheld lines are kept as null so a figure that arrives later is a change.
 */
export function snapshotInputs(forms: PackForm[]): FiledInputs {
  const out: FiledInputs = {};
  for (const f of forms) {
    for (const l of f.lines) {
      out[l.key] = { figure: l.figure, derived: l.derived.kind === "known" ? l.derived.value : null };
    }
  }
  return out;
}

/** Equal to the cent, because a form takes cents and a float sum differs in the last bit. */
const sameFigure = (a: number | null, b: number | null): boolean =>
  a === b || (a !== null && b !== null && Math.round(a * 100) === Math.round(b * 100));

export type PackBody = {
  filing: PackFiling | null;
  forms: PackForm[];
  documents: PackDocument[];
  /** Lines entered, lines in the pack, lines with a figure. */
  entered: number;
  total: number;
  ready: number;
};

/**
 * Every line's Form input for one Tax year.
 *
 * `open` is whether the year has not ended; a line whose rule needs the year to
 * end is withheld then, with the date that fills it, and its rule is not run.
 */
export async function deriveLines(
  forms: FormsPack, facts: TaxFacts, open: boolean,
): Promise<Map<string, FormInput>> {
  const out = new Map<string, FormInput>();
  for (const l of forms.lines) {
    if (open && l.rule.needsYearEnd) {
      out.set(l.key, {
        kind: "withheld",
        reason: `Rests on prices at the end of ${facts.year}, so it is filled once the year has ended.`,
      });
      continue;
    }
    out.set(l.key, await l.rule.derive(facts));
  }
  return out;
}

function packLine(
  forms: FormsPack, year: number, l: FormLine, derived: FormInput, marks: LineMarks, filed: FiledSnapshot | null,
): PackLine | null {
  if (derived.kind === "absent") return null;
  const mark = marks.get(l.key);
  const override = mark?.override ?? null;
  const at = placementOf(forms, year, l.key);
  const figure = override ?? (derived.kind === "known" ? derived.value : null);
  return {
    key: l.key, form: l.form, line: at?.line ?? null, official: at?.official ?? null,
    plain: l.plain, explanation: l.explanation, authority: l.rule.authority,
    derived, override, figure,
    provenance: override !== null ? "OVERRIDE" : derived.kind === "known" ? "DERIVED" : "WITHHELD",
    entered: mark?.entered ?? false,
    needsReader: override === null && derived.kind === "withheld" && derived.fix !== undefined,
    documents: (forms.documents[l.kind] ?? []).map((d) => d.key),
    sinceFiling: sinceFiling(filed, l.key, figure),
  };
}

function sinceFiling(filed: FiledSnapshot | null, key: string, figure: number | null): SinceFiling | null {
  if (!filed) return null;
  const then = filed.inputs[key];
  if (!then) return { was: null, added: true };
  return sameFigure(then.figure, figure) ? null : { was: then.figure, added: false };
}

/** The pack the reader sees: forms in declared order, their lines, and the document checklist. */
export function assemblePack(
  forms: FormsPack, year: number, derived: Map<string, FormInput>,
  lineMarks: LineMarks, documentMarks: DocumentMarks, filed: FiledSnapshot | null = null,
): PackBody {
  const lines = forms.lines
    .map((l) => packLine(forms, year, l, derived.get(l.key) ?? { kind: "absent" }, lineMarks, filed))
    .filter((l): l is PackLine => l !== null);

  const packForms: PackForm[] = forms.forms.map((f) => {
    const own = lines.filter((l) => l.form === f.key);
    return {
      ...f, lines: own,
      entered: own.filter((l) => l.entered).length,
      needsReader: own.filter((l) => l.needsReader).length,
    };
  });

  /* THE CHECKLIST IS GENERATED FROM THE LINES THIS PACK HAS, so a reader with no
     letting is never asked for a rental contract. A line still withheld counts:
     the document is what the reader will need once it is filled. */
  const byKey = new Map<string, PackDocument>();
  for (const l of forms.lines) {
    const shown = lines.find((x) => x.key === l.key);
    if (!shown) continue;
    for (const d of forms.documents[l.kind] ?? []) {
      const have = byKey.get(d.key);
      if (have) { have.lines.push(l.key); continue; }
      const mark = documentMarks.get(d.key);
      byKey.set(d.key, { ...d, gathered: mark?.gathered ?? false, note: mark?.note ?? null, lines: [l.key] });
    }
  }

  /* A FILED LINE THAT HAS GONE IS A CHANGE TOO. A rule that now returns nothing
     (a position closed, a payment reclassified) would otherwise drop out of the
     pack with no trace, which is the silent version of what this exists to show. */
  const removed: RemovedSinceFiling[] = filed
    ? Object.entries(filed.inputs)
      .filter(([key]) => !lines.some((l) => l.key === key))
      .map(([key, v]) => ({ key, plain: forms.lines.find((l) => l.key === key)?.plain ?? key, was: v.figure }))
    : [];

  return {
    filing: filed
      ? { filedOn: filed.filedOn, changed: lines.filter((l) => l.sinceFiling).length + removed.length, removed }
      : null,
    forms: packForms,
    documents: [...byKey.values()],
    entered: lines.filter((l) => l.entered).length,
    total: lines.length,
    ready: lines.filter((l) => l.figure !== null).length,
  };
}

/** Every document key a pack declares, whichever lines are present. */
export function declaredDocuments(forms: FormsPack): Set<string> {
  return new Set(Object.values(forms.documents).flat().map((d) => d.key));
}
