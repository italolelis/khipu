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

   A FORM FILED PER SUBJECT IS ONE INSTANCE PER SUBJECT (`TaxForm.per`), and an
   instance's lines are addressed by the declared line key qualified with the
   subject: `v-interest@property:12`. That one key is what a tick, an override,
   a Filed figure and a document mark are stored under, so every one of them is
   per instance without a column of its own, and an ordinary form's keys are
   exactly what they were.

   A CERTIFICATE LINE TURNS THE ORDER ROUND (`FormLine.figureFrom`, #43). Its
   figure is the one the reader copies from a document they hold, and only that:
   Khipu's own sum is never the form's figure there, it is the cross-check beside
   the reader's (`CrossCheck`). So the line asks for the document rather than
   waiting on the sum's causes, and a difference between the two is said, never
   resolved: AGENTS.md, "if two sources disagree, surface the conflict".
--------------------------------------------------------------------------- */

import { round2 } from "@/lib/utils";
import { causeGroups } from "./causes";
import type {
  FormInput, FormLine, FormSubject, FormsPack, LinePlacement, TaxDocument, TaxFacts, TaxForm, WithheldCause,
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

/**
 * The latest earlier year that numbers this line, for a year whose forms are not
 * published yet. A HINT, NEVER THE NUMBER: the screen says which year's form it
 * is from, because a line moves between years and typing last year's number into
 * this year's field is the mistake it would invite if shown bare.
 */
export function earlierPlacementOf(forms: FormsPack, year: number, lineKey: string): { year: number; line: number } | null {
  const years = Object.keys(forms.lineMaps).map(Number).filter((y) => y < year).sort((a, b) => b - a);
  for (const y of years) {
    const at = forms.lineMaps[y]?.[lineKey];
    if (at) return { year: y, line: at.line };
  }
  return null;
}

/** "Line 7", "Line 7 on the 2025 form" when only an earlier year numbers it, or "" when none does. */
export function lineNumberText(l: Pick<PackLine, "line" | "earlier">): string {
  if (l.line !== null) return `Line ${l.line}`;
  return l.earlier ? `Line ${l.earlier.line} on the ${l.earlier.year} form` : "";
}

/* ------------------------------ instances ------------------------------ */

/** A subject as it appears in a key: `property:12`. */
export const subjectRef = (s: Pick<FormSubject, "kind" | "id">): string => `${s.kind}:${s.id}`;

/** A declared key (a line, a document, a form) as one instance carries it. */
export function qualify(key: string, subject: Pick<FormSubject, "kind" | "id"> | null): string {
  return subject ? `${key}@${subjectRef(subject)}` : key;
}

/** The declared key and the subject a qualified key names; `subject` is null for an ordinary key. */
export function unqualify(key: string): { key: string; subject: { kind: string; id: string } | null } {
  const at = key.lastIndexOf("@");
  if (at < 0) return { key, subject: null };
  const ref = key.slice(at + 1);
  const colon = ref.indexOf(":");
  if (colon < 1 || colon === ref.length - 1) return { key, subject: null };
  return { key: key.slice(0, at), subject: { kind: ref.slice(0, colon), id: ref.slice(colon + 1) } };
}

/** One form instance's derived lines: an ordinary form has one, with no subject. */
export type DerivedForm = {
  form: TaxForm;
  subject: FormSubject | null;
  /** By declared line key. */
  inputs: Map<string, FormInput>;
};

/** The reader's marks, as the pack reads them. */
export type LineMarks = Map<string, { entered: boolean; override: number | null }>;
export type DocumentMarks = Map<string, { gathered: boolean; note: string | null }>;

/** One line as the pack shows it. */
export type PackLine = {
  /** This line in this pack: the declared key, qualified with its form's subject when filed per subject. Marks are stored under it. */
  key: string;
  /** The declared `FormLine.key`, the same on every instance. */
  lineKey: string;
  form: string;
  /** Null when the year's layout is not declared: never filled with another year's number. */
  line: number | null;
  /** When `line` is null: the latest earlier year that numbers it, shown labelled with that year. */
  earlier: { year: number; line: number } | null;
  official: string | null;
  plain: string;
  explanation: string;
  authority: string;
  /** What Khipu derived, known or withheld. Kept even under an override. */
  derived: Exclude<FormInput, { kind: "absent" }>;
  /** The reader's own figure, which outranks `derived`. */
  override: number | null;
  /** What goes on the form: the override, else the derived figure (never on a certificate line), else null. */
  figure: number | null;
  provenance: "DERIVED" | "OVERRIDE" | "WITHHELD";
  /**
   * Why `figure` is null, as the card, the CSV and the API say it; empty when
   * there is a figure. The derivation's causes on an ordinary line; on a
   * certificate line with no entry, the one ask to copy it.
   */
  causes: WithheldCause[];
  /* --- #43 certificate lines --- */
  /** The document the figure is copied from, on a certificate line; else null. */
  figureFrom: { key: string; label: string } | null;
  /** On a certificate line, how Khipu's own sum checks the reader's figure; else null. */
  crossCheck: CrossCheck | null;
  /* --- end #43 certificate lines --- */
  entered: boolean;
  /** No figure, and an action the reader can take that would give it one. */
  needsReader: boolean;
  /** Keys of the documents it rests on. */
  documents: string[];

  /** Whether the form takes cents on this line; a whole-unit line's derived figure is already rounded. */
  cents: boolean;
  /** How the figure differs from the one filed, when the pack is Filed and it does; else null. */
  sinceFiling: SinceFiling | null;
};

export type PackForm = TaxForm & {
  /** This instance, for `?form=`: the form key, qualified with its subject when filed per subject. */
  ref: string;
  /** Who this instance is filed for; null on an ordinary form, and on a per-subject form with no subject yet. */
  subject: FormSubject | null;
  lines: PackLine[];
  entered: number;
  needsReader: number;
};

export type PackDocument = TaxDocument & {
  /** The declared `TaxDocument.key`; `key` is qualified with the subject when the document is one instance's. */
  documentKey: string;
  /** Whose document it is, when it backs a per-subject form: each property's contract is its own to gather. */
  subject: FormSubject | null;
  gathered: boolean;
  note: string | null;
  /** The keys of the lines in this pack that rest on it. */
  lines: string[];
};

/* --- #43 CERTIFICATE LINES ------------------------------------------------ */

/**
 * Khipu's own sum beside the figure the reader copied, on a certificate line.
 *
 * `known`: Khipu's figure, and the reader's less it once both are on the form's
 * terms (the line's rounding applied to the reader's): null before the reader
 * enters one, 0 when they agree. A difference is reported and never resolved.
 *
 * `withheld`: Khipu has no sum, so it cannot check the reader's. One short
 * sentence leads, and the sum's causes stay behind it: filling them improves
 * the check, but they no longer stand between the reader and the line.
 */
export type CrossCheck =
  | { kind: "known"; khipu: number; difference: number | null }
  | { kind: "withheld"; text: string; causes: WithheldCause[] };

/** The document a certificate line is copied from, among the line's own; null on an ordinary line. */
function figureFromOf(forms: FormsPack, l: FormLine): { key: string; label: string } | null {
  if (!l.figureFrom) return null;
  const doc = (forms.documents[l.kind] ?? []).find((d) => d.key === l.figureFrom)
    ?? Object.values(forms.documents).flat().find((d) => d.key === l.figureFrom);
  return { key: l.figureFrom, label: doc?.label ?? l.figureFrom };
}

/**
 * A document's title inside a sentence. A label is written to stand alone, so it
 * opens with a capital; after "Copy it from" an English determiner is lowered
 * ("each German bank's...") and anything else, a name or a German noun, is kept.
 */
function inSentence(label: string): string {
  return /^(A|An|The|Each|Every|Your)\b/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label;
}

/** What a certificate line with no entry asks for: the one figure the reader holds. */
function askFor(doc: { label: string }): WithheldCause {
  const label = `Copy it from ${inSentence(doc.label)}`;
  return { about: null, text: `${label}.`, fix: { kind: "override", label } };
}

/** The reader's figure less Khipu's, on the form's terms: the line's rounding applied to the reader's. */
function differenceOf(l: FormLine, reader: number, khipu: number): number {
  const exact = round2(reader);
  const onForm = l.rounding === "down" ? Math.floor(exact) : l.rounding === "up" ? Math.ceil(exact) : exact;
  return round2(onForm - khipu);
}

function crossCheckOf(l: FormLine, derived: Exclude<FormInput, { kind: "absent" }>, override: number | null): CrossCheck {
  if (derived.kind === "known") {
    return { kind: "known", khipu: derived.value, difference: override === null ? null : differenceOf(l, override, derived.value) };
  }
  const n = causeGroups(derived.causes).length;
  return { kind: "withheld", text: `Khipu can't check it: ${n} cause${n === 1 ? "" : "s"}.`, causes: derived.causes };
}
/* --- end #43 certificate lines --- */

/* --- #51 FILED SNAPSHOTS --------------------------------------------------- */

/**
 * What a Filed pack remembers of each line: what went on the form, and Khipu's own figure. Null is withheld.
 * `subject` names the instance's subject as it was, so a removed line can still say whose it was.
 */
export type FiledInputs = Record<string, { figure: number | null; derived: number | null; subject?: string }>;
export type FiledSnapshot = {
  filedOn: string; inputs: FiledInputs;
  /** The occupation the pack was prepared under (#61); null when none was confirmed. */
  occupation: string | null;
};

/** A line whose figure is not the one filed. `added` is a line the filing did not have at all. */
export type SinceFiling = { was: number | null; added: boolean };

/** A line the filing had and the pack no longer shows. `plain` names the subject too, for an instance's line. */
export type RemovedSinceFiling = { key: string; plain: string; was: number | null };

export type PackFiling = {
  filedOn: string;
  /** The occupation this pack was prepared under (#61, ADR-0037): the year's confirmed one on the day it was filed, null if none. */
  occupation: string | null;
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
      out[l.key] = {
        figure: l.figure, derived: l.derived.kind === "known" ? l.derived.value : null,
        ...(f.subject ? { subject: f.subject.name } : {}),
      };
    }
  }
  return out;
}

/** Equal to the cent, because a form takes cents and a float sum differs in the last bit. */
const sameFigure = (a: number | null, b: number | null): boolean =>
  a === b || (a !== null && b !== null && round2(a) === round2(b));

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
 * Every form instance's Form inputs for one Tax year, in declared form order.
 *
 * `open` is whether the year has not ended; a line whose rule needs the year to
 * end is withheld then, with the date that fills it, and its rule is not run.
 *
 * A per-subject form runs its rules once per subject, each with `facts.subject`
 * set to it; with no subject it is one instance with nothing derived, so the
 * reading still shows the form and says it has no line yet.
 */
export async function deriveLines(
  forms: FormsPack, facts: TaxFacts, open: boolean,
): Promise<DerivedForm[]> {
  const run = async (lines: FormLine[], f: TaxFacts): Promise<Map<string, FormInput>> => {
    const out = new Map<string, FormInput>();
    for (const l of lines) {
      if (open && l.rule.needsYearEnd) {
        out.set(l.key, {
          kind: "withheld",
          causes: [{ about: null, text: `Rests on prices at the end of ${facts.year}, so it is filled once the year has ended.` }],
        });
        continue;
      }
      out.set(l.key, await l.rule.derive(f));
    }
    return out;
  };
  const out: DerivedForm[] = [];
  for (const form of forms.forms) {
    const lines = forms.lines.filter((l) => l.form === form.key);
    if (!form.per) {
      out.push({ form, subject: null, inputs: await run(lines, { ...facts, subject: null }) });
      continue;
    }
    const subjects = await facts.subjects(form.per);
    if (!subjects.length) out.push({ form, subject: null, inputs: new Map() });
    for (const subject of subjects) out.push({ form, subject, inputs: await run(lines, { ...facts, subject }) });
  }
  return out;
}

/**
 * The documents a line rests on, each with the key it is marked under and whose it is. An ordinary document is the
 * line's form's (qualified by the form's subject); a document declared `per` a subject kind is one copy per subject
 * the line's figure names, so two purchases are two receipts.
 */
function documentRefs(
  forms: FormsPack, l: FormLine, subject: FormSubject | null, input: Exclude<FormInput, { kind: "absent" }>,
): Array<{ doc: TaxDocument; key: string; subject: FormSubject | null }> {
  return (forms.documents[l.kind] ?? []).flatMap((doc) => doc.per
    ? (input.documentSubjects ?? []).filter((s) => s.kind === doc.per).map((s) => ({ doc, key: qualify(doc.key, s), subject: s }))
    : [{ doc, key: qualify(doc.key, subject), subject }]);
}

function packLine(
  forms: FormsPack, year: number, l: FormLine, subject: FormSubject | null, input: FormInput,
  marks: LineMarks, filed: FiledSnapshot | null,
): PackLine | null {
  if (input.kind === "absent") return null;
  const derived = wholeUnits(forms, l, input);
  const key = qualify(l.key, subject);
  const mark = marks.get(key);
  const override = mark?.override ?? null;
  const at = placementOf(forms, year, l.key);
  const from = figureFromOf(forms, l);
  /* ON A CERTIFICATE LINE THE READER'S ENTRY IS THE ONLY FIGURE: Khipu's sum checks it. */
  const figure = override ?? (!from && derived.kind === "known" ? derived.value : null);
  const causes = figure !== null ? [] : from ? [askFor(from)] : derived.kind === "withheld" ? derived.causes : [];
  return {
    key, lineKey: l.key, form: l.form, line: at?.line ?? null, official: at?.official ?? null,
    earlier: at ? null : earlierPlacementOf(forms, year, l.key),
    plain: l.plain, explanation: l.explanation,
    /* THE LINE'S STATUTE, THEN WHAT ITS WORKINGS REST ON, so a note can say one
       thing in plain words and every consumer (drawer, CSV, printout, API) still
       carries the citations. */
    authority: [...new Set([l.rule.authority, ...(derived.kind === "known" ? derived.authorities ?? [] : [])])].join("; "),
    derived, override, figure,
    provenance: override !== null ? "OVERRIDE" : figure !== null ? "DERIVED" : "WITHHELD",
    causes,
    figureFrom: from,
    crossCheck: from ? crossCheckOf(l, derived, override) : null,
    entered: mark?.entered ?? false,
    needsReader: figure === null && causes.some((c) => c.fix),
    documents: documentRefs(forms, l, subject, input).map((r) => r.key),
    cents: !l.rounding,
    sinceFiling: sinceFiling(filed, key, figure),
  };
}

/**
 * A known figure on a line the form takes in whole units, rounded the way the
 * line declares, with the exact figure kept in the workings.
 *
 * HERE AND NOT IN EACH RULE, for the reason the year-end lines are withheld
 * here: a rule that forgot would put cents into a field that has none, and the
 * filing tool would round them its own way, not necessarily the filer's.
 */
function wholeUnits(forms: FormsPack, l: FormLine, derived: Exclude<FormInput, { kind: "absent" }>): Exclude<FormInput, { kind: "absent" }> {
  if (!l.rounding || derived.kind !== "known") return derived;
  const exact = round2(derived.value);
  const value = l.rounding === "down" ? Math.floor(exact) : Math.ceil(exact);
  if (value === exact) return { ...derived, value };
  const how = l.rounding === "down" ? "rounded down to whole euros, as an income" : "rounded up to whole euros, as a cost or loss";
  return {
    ...derived, value,
    workings: [...derived.workings, `${exact.toFixed(2)} ${how}. The form takes no cents, and rounding is in your favour.`],
    ...(forms.rounding ? { authorities: [...(derived.authorities ?? []), forms.rounding.authority] } : {}),
  };
}

/** Whether a line's figure is shown with cents: when the form takes them, or when the reader typed some. */
export function showsCents(l: Pick<PackLine, "cents" | "figure">): boolean {
  return l.cents || (l.figure !== null && !Number.isInteger(l.figure));
}

function sinceFiling(filed: FiledSnapshot | null, key: string, figure: number | null): SinceFiling | null {
  if (!filed) return null;
  const then = filed.inputs[key];
  if (!then) return { was: null, added: true };
  return sameFigure(then.figure, figure) ? null : { was: then.figure, added: false };
}

/** The pack the reader sees: form instances in declared order, their lines, and the document checklist. */
export function assemblePack(
  forms: FormsPack, year: number, derived: DerivedForm[],
  lineMarks: LineMarks, documentMarks: DocumentMarks, filed: FiledSnapshot | null = null,
): PackBody {
  const built = derived.map((d) => {
    const own = forms.lines
      .filter((l) => l.form === d.form.key)
      .map((l) => packLine(forms, year, l, d.subject, d.inputs.get(l.key) ?? { kind: "absent" }, lineMarks, filed))
      .filter((l): l is PackLine => l !== null);
    const form: PackForm = {
      ...d.form, ref: qualify(d.form.key, d.subject), subject: d.subject, lines: own,
      entered: own.filter((l) => l.entered).length,
      needsReader: own.filter((l) => l.needsReader).length,
    };
    return form;
  });
  /* A SUBJECT WITH NOTHING TO DECLARE HAS NO INSTANCE: a home the reader lives in
     is a Property and no Anlage V. With none left, the form stays once and empty,
     so the reading says it has no line rather than losing the form. */
  const packForms: PackForm[] = [];
  for (const f of built) {
    if (f.subject && f.lines.length === 0) {
      const any = built.some((g) => g.key === f.key && g.lines.length > 0);
      if (any || packForms.some((g) => g.key === f.key)) continue;
      packForms.push({ ...f, ref: f.key, subject: null });
      continue;
    }
    packForms.push(f);
  }
  const lines = packForms.flatMap((f) => f.lines);
  const declared = new Map(forms.lines.map((l) => [l.key, l]));

  /* THE CHECKLIST IS GENERATED FROM THE LINES THIS PACK HAS, so a reader with no
     letting is never asked for a rental contract. A line still withheld counts:
     the document is what the reader will need once it is filled. A per-subject
     form's documents are its subject's own: two flats are two purchase contracts. */
  const byKey = new Map<string, PackDocument>();
  for (const f of packForms) {
    for (const l of f.lines) {
      for (const { doc: d, key, subject } of documentRefs(forms, declared.get(l.lineKey)!, f.subject, l.derived)) {
        const have = byKey.get(key);
        if (have) { if (!have.lines.includes(l.key)) have.lines.push(l.key); continue; }
        const mark = documentMarks.get(key);
        byKey.set(key, {
          ...d, key, documentKey: d.key, subject,
          gathered: mark?.gathered ?? false, note: mark?.note ?? null, lines: [l.key],
        });
      }
    }
  }

  /* A FILED LINE THAT HAS GONE IS A CHANGE TOO. A rule that now returns nothing
     (a position closed, a payment reclassified, a property sold) would otherwise
     drop out of the pack with no trace, which is the silent version of what this
     exists to show. */
  const removed: RemovedSinceFiling[] = filed
    ? Object.entries(filed.inputs)
      .filter(([key]) => !lines.some((l) => l.key === key))
      .map(([key, v]) => {
        const plain = declared.get(unqualify(key).key)?.plain ?? key;
        return { key, plain: v.subject ? `${plain} (${v.subject})` : plain, was: v.figure };
      })
    : [];

  return {
    filing: filed
      ? { filedOn: filed.filedOn, occupation: filed.occupation, changed: lines.filter((l) => l.sinceFiling).length + removed.length, removed }
      : null,
    forms: packForms,
    documents: [...byKey.values()],
    entered: lines.filter((l) => l.entered).length,
    total: lines.length,
    ready: lines.filter((l) => l.figure !== null).length,
  };
}

/** Every declared document key a pack declares, whichever lines are present. */
export function declaredDocuments(forms: FormsPack): Set<string> {
  return new Set(Object.values(forms.documents).flat().map((d) => d.key));
}

/** A form instance's name as a heading: the form, and whose it is when filed per subject ("Anlage V: Flat A"). */
export function formTitle(f: { name: string; subject: { name: string } | null }): string {
  return f.subject ? `${f.name}: ${f.subject.name}` : f.name;
}
