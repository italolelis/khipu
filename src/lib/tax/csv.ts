/* ---------------------------------------------------------------------------
   A TAX PACK AS CSV (#43 US5): the document a filer hands an advisor, one row
   per line in the form's own order. A READING OF THE SAME PACK, never a second
   derivation: it takes the assembled `PackBody` the page, the printout and the
   API read, so the CSV cannot disagree with any of them.

   Shaped for the two readers it has:

     - A SPREADSHEET. RFC 4180 (comma, CRLF, quotes doubled), behind a UTF-8 byte
       order mark, because Excel opens a UTF-8 file without one as Windows-1252
       and every "§" and "ä" in an authority or a German label turns to mojibake.
     - A PERSON CHECKING A FIGURE. A withheld line leaves the figure EMPTY and
       says why in its own column; a 0 there would read as "nothing to declare",
       which is a claim Khipu has not made. Khipu's own figure sits beside the
       reader's override, as on the page.

   Figures are machine-readable ("1234.5", never "1.234,50"): a CSV is read by
   software first, and a locale's separators are what the copy button is for.
   A line the form takes in whole euros is written without cents, as copied.

   TEXT CELLS ARE NEUTRALISED AGAINST FORMULAS. A cell that starts with "=",
   "+", "-", "@", a tab or a carriage return is evaluated by a spreadsheet, and a
   Property's name is the reader's own text; it gets a leading apostrophe.
   Figures are written by this file and are never text cells.
--------------------------------------------------------------------------- */

import { showsCents, type PackBody, type PackLine } from "./pack";
import { causeSummary } from "./causes";

export const PACK_CSV_COLUMNS = [
  "form", "instance", "line", "official_label", "label", "figure", "provenance",
  "khipu_figure", "override", "entered", "withheld_because", "authority",
] as const;

const BOM = "\uFEFF";

/** One text cell, quoted when it must be and neutralised when a spreadsheet would run it. */
function text(s: string | null | undefined): string {
  if (!s) return "";
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** A figure on a line: with cents where the line shows them, else whole units. */
function figure(n: number | null, l: PackLine): string {
  if (n === null) return "";
  return n.toFixed(showsCents({ cents: l.cents, figure: n }) ? 2 : 0);
}

export function packCsv(pack: Pick<PackBody, "forms">): string {
  const rows: string[] = [PACK_CSV_COLUMNS.join(",")];
  for (const f of pack.forms) {
    for (const l of f.lines) {
      rows.push([
        text(f.name), text(f.subject?.name), l.line !== null ? String(l.line) : l.earlier ? `${l.earlier.line} (${l.earlier.year} form)` : "", text(l.official), text(l.plain),
        figure(l.figure, l), l.provenance,
        figure(l.derived.kind === "known" ? l.derived.value : null, l), figure(l.override, l),
        l.entered ? "yes" : "no",
        text(l.derived.kind === "withheld" ? causeSummary(l.derived.causes) : null), text(l.authority),
      ].join(","));
    }
  }
  return `${BOM}${rows.join("\r\n")}\r\n`;
}
