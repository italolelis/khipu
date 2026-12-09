/* ---------------------------------------------------------------------------
   THE TAX ENDPOINTS (#46, ADR-0036), over the same Operations the Tax pages call
   (`src/services/tax.ts`). Nothing here computes: a line's figure, its reason
   and its provenance are the Service's, said on the wire.

   EVERY LINE CARRIES TWO FIGURES, `figure` and `derived`, and the pair is the
   Line override rule made visible. `figure` is what goes on the form (the
   reader's own figure, else Khipu's, else withheld with Khipu's reason);
   `derived` is Khipu's alone, kept beside an override so a difference is never
   lost. Without an override the two are the same figure, said twice on purpose:
   a caller that reads `figure` is never told less than one that reads both.

   EXCEPT ON A CERTIFICATE LINE (#43, `figure_from`), where `figure` is the
   reader's copy of the document or withheld asking for it, and never `derived`:
   Khipu's sum there is the check, said in `cross_check` with how the two compare.

   A YEAR WITH NO PACK IS A 200 WITH `unavailable`, never a 404. The year exists
   and the reader asked about it; "no tax forms for Portugal yet" is the answer,
   said in the same words as the page and the MCP tool. A year that has not
   begun is the 404.
--------------------------------------------------------------------------- */
import {
  exportTaxPack as exportTaxPackOp, getTaxPack as getTaxPackOp, getTaxYears as getTaxYearsOp, setTaxResidence as setTaxResidenceOp,
  updateTaxDocument as updateTaxDocumentOp, updateTaxFiling as updateTaxFilingOp, updateTaxLine as updateTaxLineOp,
  updateTaxOccupation as updateTaxOccupationOp, causeSummary, firstFix, type TaxDocumentChange, type TaxLineChange, type TaxPack,
} from "@/services/tax";
import type { PackLine } from "@/lib/tax/pack";
import type { FormNeed, FormSubject } from "@/lib/tax/types"; // #47
import type { components } from "../generated/openapi";
import { money, moneyFigure } from "../figure";
import { need, type Handler } from "../handler-types";
import { writeCall } from "./writes";

type Schemas = components["schemas"];

/** What was filed, on the wire: a figure, or the withheld one that says there was none. */
function wasFigure(was: number | null, cur: string): Schemas["MoneyFigure"] {
  return was !== null ? moneyFigure(was, cur) : moneyFigure({ withheld: "No figure when the pack was filed" }, cur);
}

/* --- #43 certificate lines --- */
function crossCheckToWire(l: PackLine, cur: string): Schemas["TaxLineCrossCheck"] | null {
  const c = l.crossCheck;
  if (!c) return null;
  if (c.kind === "withheld") return { khipu: moneyFigure({ withheld: c.text }, cur) };
  return {
    khipu: moneyFigure(c.khipu, cur),
    ...(c.difference !== null ? { difference: money(c.difference, cur), matches: c.difference === 0 } : {}),
  };
}
/* --- end #43 certificate lines --- */

function lineToWire(l: PackLine, cur: string): Schemas["TaxLine"] {
  const derived = l.derived.kind === "known"
    ? moneyFigure(l.derived.value, cur)
    : moneyFigure({ withheld: causeSummary(l.derived.causes) }, cur);
  const check = crossCheckToWire(l, cur);
  const fix = firstFix(l.causes);
  return {
    key: l.key, line_key: l.lineKey, form: l.form,
    ...(l.line !== null ? { line_number: l.line } : {}),
    ...(l.official !== null ? { official_label: l.official } : {}),
    plain_label: l.plain, explanation: l.explanation, authority: l.authority,
    figure: l.figure !== null ? moneyFigure(l.figure, cur) : moneyFigure({ withheld: causeSummary(l.causes) }, cur),
    derived,
    ...(l.override !== null ? { override: money(l.override, cur) } : {}),
    provenance: l.provenance,
    ...(l.sinceFiling ? { changed_since_filing: { was: wasFigure(l.sinceFiling.was, cur), added: l.sinceFiling.added } } : {}),
    entered: l.entered, needs_you: l.needsReader, takes_cents: l.cents,
    ...(fix ? { fix: fix.label } : {}),
    /* --- #43 --- */
    ...(l.figureFrom ? { figure_from: { document_key: l.figureFrom.key, label: l.figureFrom.label } } : {}),
    ...(check ? { cross_check: check } : {}),
    /* --- end #43 --- */
    workings: l.derived.kind === "known" ? l.derived.workings : [],
    sources: l.derived.kind === "known"
      ? l.derived.sources.map((s) => ({ label: s.label, amount: money(s.amount, cur) })) : [],
    documents: l.documents,
    /* --- #47 --- */
    ...(l.derived.needs?.length ? { needs: l.derived.needs.map(needToWire) } : {}),
    /* --- end #47 --- */
  };
}

/* --- #47 --- */
function needToWire(n: FormNeed): Schemas["TaxLineNeed"] {
  if (n.kind === "ownership-share") {
    return {
      kind: "OWNERSHIP_SHARE", account_id: n.accountId, account: n.account, share: n.share, basis: n.basis,
      ...(n.authority ? { authority: n.authority } : {}),
    };
  }
  if (n.kind === "cost-proposals") {
    return {
      kind: "COST_PROPOSALS", property_id: String(n.propertyId), cost_kind: n.costKind, total: n.total,
      proposals: n.proposals.map((p) => ({ key: p.key, date: p.date, amount: p.amount, description: p.description })),
    };
  }
  return {
    kind: "TAX_CLASSIFICATION", security_id: n.securityId, name: n.name,
    ...(n.isin ? { isin: n.isin } : {}),
    ...(n.proposal?.from === "MODEL" ? { proposal: { value: n.proposal.value, ...(n.proposal.citation ? { citation: n.proposal.citation } : {}) } } : {}),
  };
}
/* --- end #47 --- */

function subjectToWire(s: FormSubject): Schemas["TaxFormSubject"] {
  return { kind: s.kind.toUpperCase().replace("-", "_"), id: s.id, name: s.name };
}

/** The Service's pack on the wire. Exported so the MCP test can hand it a pack with lines. */
export function packToWire(p: TaxPack): Schemas["TaxPack"] {
  const residence = {
    ...(p.residence.country ? { country: p.residence.country } : {}),
    source: p.residence.source, changed_residence: p.residence.changedResidence,
  };
  if (p.kind === "NONE") {
    return {
      year: p.year, state: p.state, provisional: p.provisional, residence,
      ...(p.country ? { country: p.country } : {}),
      unavailable: { why: p.why, reason: p.reason },
      lines_entered: 0, lines_total: 0, lines_ready: 0, forms: [], documents: [],
    };
  }
  return {
    year: p.year, state: p.state, provisional: p.provisional, country: p.country, currency: p.currency, residence,
    occupation: {
      ...(p.occupation.confirmed !== null ? { confirmed: p.occupation.confirmed } : {}),
      ...(p.occupation.profile !== null ? { profile: p.occupation.profile } : {}),
    },
    lines_entered: p.entered, lines_total: p.total, lines_ready: p.ready,
    ...(p.filing ? {
      filing: {
        filed_on: p.filing.filedOn, lines_changed: p.filing.changed,
        ...(p.filing.occupation !== null ? { occupation: p.filing.occupation } : {}),
        removed: p.filing.removed.map((r) => ({ key: r.key, plain_label: r.plain, was: wasFigure(r.was, p.currency) })),
      },
    } : {}),
    forms: p.forms.map((f) => ({
      key: f.key, ref: f.ref, ...(f.subject ? { subject: subjectToWire(f.subject) } : {}),
      name: f.name, plain: f.plain, reading: f.reading.toUpperCase(),
      lines_entered: f.entered, lines_total: f.lines.length, lines_needing_you: f.needsReader,
      lines: f.lines.map((l) => lineToWire(l, p.currency)),
    })),
    documents: p.documents.map((d) => ({
      key: d.key, document_key: d.documentKey, ...(d.subject ? { subject: subjectToWire(d.subject) } : {}),
      label: d.label, why: d.why, gathered: d.gathered,
      ...(d.note !== null ? { note: d.note } : {}), lines: d.lines,
    })),
  };
}

export const getTaxYears: Handler<"getTaxYears"> = async ({ ctx }) => {
  const y = await getTaxYearsOp(need(ctx), undefined);
  return {
    status: 200,
    body: {
      open_year: y.openYear,
      ...(y.leading !== null ? { leading_year: y.leading } : {}),
      years: y.years.map((r) => ({
        year: r.year, state: r.state,
        ...(r.country ? { country: r.country } : {}),
        ...(r.why && r.reason ? { unavailable: { why: r.why, reason: r.reason } } : {}),
        lines_entered: r.entered, lines_total: r.total,
        ...(r.filedOn ? { filed_on: r.filedOn } : {}),
        ...(r.changedSinceFiling !== null ? { lines_changed_since_filing: r.changedSinceFiling } : {}),
      })),
    },
  };
};

export const getTaxPack: Handler<"getTaxPack"> = async ({ ctx, path }) => {
  return { status: 200, body: packToWire(await getTaxPackOp(need(ctx), { year: path.year })) };
};

export const exportTaxPack: Handler<"exportTaxPack"> = async ({ ctx, path }) => {
  /* THE FILE INSIDE JSON, NOT text/csv. Zalando 172, which ADR-0009 adopts without
     exceptions and `api:lint` enforces, holds responses to application/json; the
     session's download at /tax/{year}/export serves the same text as a file. */
  const { filename, csv } = await exportTaxPackOp(need(ctx), { year: path.year });
  return { status: 200, body: { filename, media_type: "text/csv", csv } };
};

export const setTaxResidence: Handler<"setTaxResidence"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await setTaxResidenceOp(need(ctx), {
    year: path.year, country: body.country, changedResidence: body.changed_residence ?? false,
  }, w.options);
  return {
    status: 200,
    body: { year: out.year, country: out.country, changed_residence: out.changedResidence, ...w.marker() },
    headers: w.headers(),
  };
};

export const updateTaxLine: Handler<"updateTaxLine"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const change: TaxLineChange = {};
  if (body.entered !== undefined) change.entered = body.entered;
  if (body.override !== undefined) change.override = body.override;
  const out = await updateTaxLineOp(need(ctx), { year: path.year, line: path.line_key, change }, w.options);
  return {
    status: 200,
    body: {
      year: out.year, line_key: out.line, entered: out.entered,
      ...(out.override !== null ? { override: out.override } : {}), ...w.marker(),
    },
    headers: w.headers(),
  };
};

export const updateTaxDocument: Handler<"updateTaxDocument"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const change: TaxDocumentChange = {};
  if (body.gathered !== undefined) change.gathered = body.gathered;
  if (body.note !== undefined) change.note = body.note;
  const out = await updateTaxDocumentOp(need(ctx), { year: path.year, document: path.document_key, change }, w.options);
  return {
    status: 200,
    body: {
      year: out.year, document_key: out.document, gathered: out.gathered,
      ...(out.note !== null ? { note: out.note } : {}), ...w.marker(),
    },
    headers: w.headers(),
  };
};

/* --- #51 --- */
export const updateTaxFiling: Handler<"updateTaxFiling"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await updateTaxFilingOp(need(ctx), { year: path.year, filed: body.filed }, w.options);
  return {
    status: 200,
    body: { year: out.year, filed: out.filed, ...(out.filedOn ? { filed_on: out.filedOn } : {}), ...w.marker() },
    headers: w.headers(),
  };
};
/* --- end #51 --- */

/* --- #61 --- */
export const updateTaxOccupation: Handler<"updateTaxOccupation"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await updateTaxOccupationOp(need(ctx), { year: path.year, occupation: body.occupation }, w.options);
  return {
    status: 200,
    body: { year: out.year, ...(out.occupation !== null ? { occupation: out.occupation } : {}), ...w.marker() },
    headers: w.headers(),
  };
};
/* --- end #61 --- */
