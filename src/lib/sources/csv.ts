/* ---------------------------------------------------------------------------
   CSV helpers shared by every file adapter.

   Bank exports are hostile in predictable ways, so handle them once here rather
   than in each adapter:

     - delimiter is `;` as often as `,` in German exports
     - decimals are "1.234,56" as often as "1,234.56"
     - dates come as DD.MM.YYYY, YYYY-MM-DD or ISO timestamps
     - a BOM at the start silently corrupts the first header name
     - column names drift between export versions and locales

   Everything is tolerant and reports what it could not understand, rather than
   guessing. A misparsed amount is worse than a refused file.
--------------------------------------------------------------------------- */

export type Row = Record<string, string>;

/** Pick the delimiter that yields a consistent, plural column count. */
function sniffDelimiter(head: string): string {
  const candidates = [";", ",", "\t", "|"];
  let best = ",", bestScore = -1;
  for (const d of candidates) {
    const counts = head.split(/\r?\n/).slice(0, 5).filter(Boolean)
      .map((l) => splitLine(l, d).length);
    if (!counts.length) continue;
    const consistent = counts.every((c) => c === counts[0]);
    const score = (consistent ? 100 : 0) + (counts[0] ?? 0);
    if (counts[0]! > 1 && score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

/** Split one line, honouring double-quoted fields containing the delimiter. */
function splitLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "", inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === delim && !inQuotes) {
      out.push(cur); cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/* HOW WIDE AND HOW LONG A CSV MAY BE, because a row is one key per header and the 10 MB
   upload limit is a byte limit. A header of twenty thousand columns above thousands of
   one-cell rows is a few hundred kilobytes that builds a twenty-thousand-key object per
   row: rows × columns assignments, on the shared event loop, and a heap to match. The
   widest real export carries a few dozen columns, so 256 refuses nothing; the cell budget
   (rows × columns) is what actually bounds the work, and is set above the biggest
   plausible statement (150 000 rows of 25 columns) so that one is never refused. */
export const MAX_CSV_COLUMNS = 256;
export const MAX_CSV_CELLS = 5_000_000;

export function parseCsv(content: string): { rows: Row[]; headers: string[]; delimiter: string } {
  const text = content.replace(/^﻿/, "").trim();       // strip BOM
  const delimiter = sniffDelimiter(text.slice(0, 2000));
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { rows: [], headers: [], delimiter };

  const headers = splitLine(lines[0]!, delimiter).map((h) => h.replace(/^"|"$/g, ""));
  if (headers.length > MAX_CSV_COLUMNS || headers.length * (lines.length - 1) > MAX_CSV_CELLS) {
    throw new Error(
      `This file has ${headers.length} columns and ${lines.length - 1} rows, which is too large to read as ` +
      `a statement (at most ${MAX_CSV_COLUMNS} columns, and ${MAX_CSV_CELLS.toLocaleString("en")} cells in all). ` +
      `A bank export is a few dozen columns wide.`,
    );
  }
  const rows: Row[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitLine(line, delimiter);
    if (cells.every((c) => !c)) continue;
    const row: Row = {};
    headers.forEach((h, i) => { row[h] = (cells[i] ?? "").replace(/^"|"$/g, ""); });
    rows.push(row);
  }
  return { rows, headers, delimiter };
}

const normKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/* THE KEY MAP, KEPT FOR THE LAST HEADER SEEN. Every row of a file has the keys of its
   header, and `col` is called a dozen times per row: rebuilding the normalised map
   each call cost about 100 microseconds a row, which is seconds on a file at the
   upload cap and hid a quadratic de-duplication behind it (F-f9a0917156). One
   remembered header, compared key by key, because rows are distinct objects.

   MODULE STATE, AND SAFE AS SUCH FOR TWO REASONS. `col` is synchronous: it reads and
   rewrites the pair with no `await` between, so two imports parsing at once in this
   process can interleave only between calls, never inside one. And the pair is keyed
   on the header's CONTENTS, not on which file or reader it came from: a row whose keys
   differ in any position rebuilds the map before it is read, so a map built for one
   file can only ever answer for a row with exactly that header, where it is right.
   It holds column names, never a cell. */
let lastKeys: string[] = [];
let lastMap = new Map<string, string>();

/** Find a column by any of several aliases, case- and space-insensitively. */
export function col(row: Row, ...aliases: string[]): string | undefined {
  const keys = Object.keys(row);
  if (keys.length !== lastKeys.length || keys.some((k, i) => k !== lastKeys[i])) {
    lastKeys = keys;
    lastMap = new Map(keys.map((k) => [normKey(k), k]));
  }
  for (const a of aliases) {
    const hit = lastMap.get(normKey(a));
    if (hit !== undefined && row[hit] !== "") return row[hit];
  }
  return undefined;
}

/**
 * Parse a number written in either European or Anglo convention.
 * Decides by which separator appears last — that one is the decimal point.
 */
export function num(v: string | undefined): number | undefined {
  if (!v) return undefined;
  let s = v.replace(/[^\d,.\-+]/g, "").trim();
  if (!s || s === "-" || s === "+") return undefined;
  const lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) {
    s = lastComma > lastDot
      ? s.replace(/\./g, "").replace(",", ".")   // 1.234,56
      : s.replace(/,/g, "");                     // 1,234.56
  } else if (lastComma > -1) {
    // A lone comma is a decimal separator unless it looks like a thousands group.
    s = /,\d{3}$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Normalise a date cell to YYYY-MM-DD.
 *
 * `-` IS A DAY-FIRST SEPARATOR TOO, and leaving it out moved dates by months.
 * Wise writes `31-07-2026`, and the two branches below used to accept `.` and `/`
 * only, so such a cell fell through to `new Date(s)` — where V8 reads it as
 * MONTH-first American, then UTC-shifts it. `11-07-2026` came back as
 * `2026-11-06`: 11 July filed as 6 November, no error, no warning. Its sibling
 * `31-07-2026` is simply `Invalid Date`, so the row was dropped instead.
 *
 * Safe to widen because the ISO branch runs first and demands a four-digit year
 * at the start, so `YYYY-MM-DD` can never reach the day-first branch.
 */
export function date(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const s = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

/**
 * Deterministic id for a row that carries no native identifier.
 *
 * Content-hashed so re-importing an overlapping export cannot duplicate rows —
 * the same transaction always produces the same key. The trade-off is that two
 * genuinely identical transactions on one day collapse into one; the index
 * disambiguates within a single file to limit that.
 */
export function syntheticId(parts: Array<string | number | undefined>, index: number): string {
  const s = parts.map((p) => String(p ?? "")).join("|");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `csv-${(h >>> 0).toString(36)}-${index}`;
}
