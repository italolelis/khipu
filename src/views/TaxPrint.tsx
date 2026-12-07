import type { ReactNode } from "react";
import type { PackLine } from "@/lib/tax/pack";
import type { TaxPack } from "@/services/tax";
import { PrintButton } from "@/components/tax/PrintButton";
import { formTitle, showsCents } from "@/lib/tax/pack";
import { causeGroups, firstFix, groupSentence } from "@/lib/tax/causes";
import { Dt } from "@/components/ui/date-text";
import { Money } from "@/components/ui/money";

/* ---------------------------------------------------------------------------
   THE PRINTOUT OF A TAX PACK (#51, ADR-0036): the pack as a plain document for an
   advisor or a drawer, headed on every page as prepared by Khipu from the
   reader's records, not an official form, and not filed.

   THE HEADING IS A TABLE HEAD, AND THE WHOLE DOCUMENT ONE TABLE, because a
   `<thead>` is the one thing every browser repeats at the top of each printed
   page. A fixed-position banner repeats in Chromium and is drawn once in
   Firefox, and a banner that is missing from page three is a page that reads as
   an official form torn out of the pack. The cost is the table semantics; the
   figures are tabular, so they are earned.

   NO REPLICA OF THE OFFICIAL DESIGN, and no server-side PDF: the browser's print
   dialog is the PDF. A form's lines follow the order the pack declares, each with
   its line number, the form's own wording, the figure and a footnote number; the
   workings are footnoted under the form so a line stays one row and the way a
   figure was reached is still on the paper.

   A FIGURE THAT IS NOT THERE SAYS WHY, in the figure's place and in words, as on
   the screen: a printed dash is a figure someone may read as zero.

   A CERTIFICATE LINE (#43) prints the reader's copy, names the document it came
   from, and footnotes Khipu's sum as the check, with any difference said.

   ONE PERSON'S PACK: it is built from the signed-in reader's records and carries
   no name, so nothing here can be mistaken for a joint return.

   Reads no database and runs no client code but the print button, so the same
   element renders in a unit test.
--------------------------------------------------------------------------- */

/* INK FROM THE SYSTEM'S COLOURS, NOT THE THEME'S AND NOT A LITERAL. Paper is light
   whatever the screen's theme: the theme's variables would print white ink for a
   reader in dark mode, and a named colour here is the one place in the app a
   component picked its own. `color-scheme: light` makes the CSS system colours
   (CanvasText, Canvas, GrayText) resolve to the platform's ink on paper, on the
   screen preview as on the page. */
const PRINT_CSS = `
@page { margin: 16mm 14mm; }
.tax-print { font-family: var(--font-sans, system-ui, sans-serif); color-scheme: light; color: CanvasText; background: Canvas; }
.tax-print table { width: 100%; border-collapse: collapse; }
.tax-print thead { display: table-header-group; }
.tax-print tfoot { display: table-footer-group; }
.tax-print th, .tax-print td { text-align: left; vertical-align: top; padding: 4px 6px; }
.tax-print .banner { border: 1.5px solid CanvasText; padding: 8px 10px; font-size: 11.5px; line-height: 1.4; }
.tax-print .banner strong { text-transform: uppercase; letter-spacing: .04em; }
.tax-print .form-head th { padding-top: 18px; font-size: 14px; border-bottom: 1px solid CanvasText; }
.tax-print .form-head small { font-weight: 400; color: GrayText; margin-left: 8px; }
.tax-print .lines td { border-bottom: 1px solid color-mix(in srgb, GrayText 40%, Canvas); font-size: 12px; }
.tax-print .lines tr, .tax-print .notes li { break-inside: avoid; }
.tax-print .num { width: 4.5rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
.tax-print .fig { width: 8rem; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.tax-print .why { font-size: 11px; color: GrayText; }
.tax-print .notes { font-size: 10.5px; color: CanvasText; padding-left: 1.4em; margin: 6px 0 0; }
.tax-print .notes li { margin-bottom: 3px; }
.tax-print sup { font-size: 9px; margin-left: 2px; }
@media screen {
  .tax-print { max-width: 820px; margin: 0 auto; padding: 24px 20px 64px; }
}
@media print {
  .tax-print .screen-only { display: none !important; }
}
`;

type Note = { n: number; body: ReactNode };

/** Source rows a footnote names before it sums the rest. */
const PRINT_SOURCES = 5;

/**
 * The footnote for one line: its authority, how it was worked out, what it rests on and what
 * changed. AMOUNTS GO THROUGH `<Money>` LIKE EVERY OTHER, so the same marker is on the screen
 * preview; the paper is what the reader chose to print.
 */
function noteFor(l: PackLine, currency: string): ReactNode {
  const m = (n: number) => <Money n={n} currency={currency} decimals />;
  const parts: ReactNode[] = [l.authority + "."];
  /* --- #43 certificate lines --- */
  if (l.figureFrom) {
    parts.push(l.figure !== null ? `Copied from ${l.figureFrom.label}.` : causeGroups(l.causes).map(groupSentence).join(" "));
    const c = l.crossCheck;
    if (c?.kind === "withheld") parts.push(c.text);
    else if (c) {
      parts.push(<>Khipu&apos;s own sum: {m(c.khipu)}.</>);
      if (c.difference === 0) parts.push("It matches.");
      else if (c.difference !== null) parts.push(<>Yours is {m(Math.abs(c.difference))} {c.difference > 0 ? "higher" : "lower"}.</>);
    }
    if (l.sinceFiling) parts.push(sinceFilingNote(l.sinceFiling, m));
    return parts.map((p, i) => <span key={i}>{i > 0 ? " " : ""}{p}</span>);
  }
  /* --- end #43 certificate lines --- */
  if (l.provenance === "OVERRIDE") {
    parts.push(l.derived.kind === "known"
      ? <>Your own figure; Khipu derived {m(l.derived.value)}.</>
      : "Your own figure; Khipu could not derive one.");
  }
  if (l.derived.kind === "known") {
    /* THE ROWS, THEN THE NOTES, as the drawer has them: the first few rows and a
       count of the rest with the total, so a year of daily rewards is not a page
       of footnote. A note ends in a full stop once, whoever wrote it. */
    const sources = l.derived.sources;
    for (const s of sources.slice(0, PRINT_SOURCES)) parts.push(<>{s.label}: {m(s.amount)}.</>);
    if (sources.length > PRINT_SOURCES) {
      const rest = sources.slice(PRINT_SOURCES);
      parts.push(<>{rest.length} more: {m(rest.reduce((n, s) => n + s.amount, 0))}.</>);
    }
    parts.push(...l.derived.workings.map((w) => (/[.!?]$/.test(w) ? w : `${w}.`)));
  } else {
    /* EACH CAUSE ONCE, grouped as the drawer groups them, then the first thing the reader can do. */
    parts.push(...causeGroups(l.derived.causes).map(groupSentence));
    const fix = firstFix(l.derived.causes);
    if (fix) parts.push(`What fills it: ${fix.label}.`);
  }
  if (l.sinceFiling) parts.push(sinceFilingNote(l.sinceFiling, m));
  return parts.map((p, i) => <span key={i}>{i > 0 ? " " : ""}{p}</span>);
}

function sinceFilingNote(s: NonNullable<PackLine["sinceFiling"]>, m: (n: number) => ReactNode): ReactNode {
  return s.was !== null
    ? <>Changed since filed: {m(s.was)} when filed.</>
    : s.added ? "Changed since filed: this line was not in the filing." : "Changed since filed: it had no figure when filed.";
}

export function TaxPrint({ pack }: { pack: TaxPack & { kind: "PACK" } }): ReactNode {
  let counter = 0;

  return (
    <div className="tax-print">
      <style>{PRINT_CSS}</style>
      <div className="screen-only" style={{ display: "flex", justifyContent: "space-between", marginBottom: 14, fontSize: 13 }}>
        <a href={`/tax/${pack.year}`}>Back to the pack</a>
        <PrintButton />
      </div>
      <table>
        <thead>
          <tr>
            <th colSpan={3} style={{ padding: 0, paddingBottom: 10 }}>
              <div className="banner">
                <strong>Prepared by Khipu from your records. Not an official form. Not filed.</strong>
                <div>
                  {pack.country.name}, tax year {pack.year}
                  {pack.provisional ? ", provisional: the year has not ended, so any figure may still move" : ""}
                  {pack.filing ? <>. Marked filed by you on <Dt iso={pack.filing.filedOn} />.</> : "."}
                  {" "}Figures are inputs to the lines named, never the tax owed.
                </div>
              </div>
            </th>
          </tr>
        </thead>
        {pack.forms.map((form) => {
          /* Footnote numbers run through the whole document, so one marker never names two notes. */
          const notes: Note[] = [];
          return (
            <tbody key={form.ref}>
              <tr className="form-head">
                <th colSpan={3}>{formTitle(form)}<small>{form.plain}</small></th>
              </tr>
              {form.lines.length === 0 && (
                <tr><td colSpan={3} className="why">No line on this form is prepared yet.</td></tr>
              )}
              {form.lines.map((l) => {
                const mark = ++counter;
                notes.push({ n: mark, body: noteFor(l, pack.currency) });
                return (
                  <tr key={l.key} className="lines">
                    <td className="num">{l.line !== null ? l.line : l.earlier ? <small>{l.earlier.line} ({l.earlier.year} form)</small> : ""}</td>
                    <td>
                      {l.official ?? l.plain}
                      {l.official && <div className="why">{l.plain}</div>}
                      {l.sinceFiling && <div className="why">Changed since filed.</div>}
                    </td>
                    <td className="fig">
                      {l.figure !== null
                        ? <><Money n={l.figure} currency={pack.currency} decimals={showsCents(l)} /><sup>{mark}</sup></>
                        : <span className="why">Not prepared<sup>{mark}</sup></span>}
                    </td>
                  </tr>
                );
              })}
              {notes.length > 0 && (
                <tr className="lines">
                  <td colSpan={3} style={{ borderBottom: 0 }}>
                    <ol className="notes">
                      {notes.map((n) => <li key={n.n} value={n.n}>{n.body}</li>)}
                    </ol>
                  </td>
                </tr>
              )}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
