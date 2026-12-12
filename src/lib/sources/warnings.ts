/* ---------------------------------------------------------------------------
   What an import complained about, kept and graded.

   THE WARNING THAT MATTERED WAS RENDERED ONCE AND DISCARDED. Trade Republic's
   adapter counts the transaction types it cannot classify and says so by name —
   it named four of them on the very first import, two of which move shares
   without moving cash. The sentence reached a toast, the toast closed, and the
   positions those rows should have corrected stayed wrong for two years while
   every other fact about that import sat in the `imports` table.

   SO STORING THEM IS HALF THE JOB, and grading them is the other half. An
   adapter emits a handful of sentences per run and most of them are the same
   sentences every run: how many rows the file had, that positions were rebuilt
   from trades and are therefore carried at cost. Persisting those next to
   "unrecognised types" with equal weight moves the burial one step later — from
   a toast nobody kept to a list nobody reads.

   THE DEFAULT IS `check`, AND THAT DIRECTION IS THE WHOLE SAFETY ARGUMENT. Only
   sentences recognised below are demoted. So when an adapter rewords a warning,
   or a new adapter is written by somebody who never read this file, the pattern
   stops matching and the warning becomes MORE visible rather than less. The
   opposite default — recognise the dangerous ones, treat the rest as noise — is
   the failure this module exists to close, rebuilt in a different shape.
--------------------------------------------------------------------------- */

/**
 * `routine` is earned; everything else is `check`.
 *
 * Two words rather than a severity scale, because there are exactly two things
 * a reader does with an import warning: ignore it because it says what it said
 * last time, or go and look. Four levels would need three boundaries nobody can
 * defend.
 */
export type WarningGrade = "check" | "routine";

export type ImportWarning = { text: string; grade: WarningGrade };

/**
 * Sentences that repeat on every import of a healthy file.
 *
 * Each one is here because it describes the adapter working as designed, not
 * because it is long or dull. A warning that could ever mean the data is wrong
 * does not belong in this list — "rows skipped: no usable date or amount" is
 * the sentence that hid five stranded share movements, and it is a `check`.
 */
const ROUTINE: RegExp[] = [
  /* THREE FACTS ABOUT AN EXPORT, NOT PROBLEMS WITH ONE. Each is true of every
     import of its source and asks nothing of the reader, and graded amber they
     made up much of the Import page's "worth checking" — which taught a reader
     to skip the amber, where the real warnings are. Anchored on the adapters'
     own wording (`amex.ts`, `traderepublic.ts`), so a reworded sentence falls
     back to "check" rather than silently staying quiet. */
  /^\d+ cards on this account \(.*\) imported together\b/,
  /^\d+ card settlements marked as internal transfers\b/,
  /* N26's Space moves are the same kind of fact (`n26.ts`): both legs were found,
     so they were netted. The UNPAIRED count is a different sentence and stays
     `check`, because it is the one that can mean the export is incomplete. */
  /^\d+ moves between N26 Spaces marked as internal transfers\b/,
  /^\d+ rows were originally in a different currency\b/,
  /* The file's own census. It says nothing about the data in it, and
     `rows_inserted` and `rows_skipped` already answer the question it raises. */
  /^[\d,.]+ rows read\b/,
  /* How every Kraken reward was costed (khipu-private#31). Stated on every sync because the
     treatment changes a cost basis and a return the reader will see, but it is
     the treatment working, not a problem with the data. A reward that could NOT
     be costed says so in a different sentence, which stays `check`. */
  /^\d+ staking rewards? recorded at market value on the day\b/,
  /* True of every Trade Republic import, because the export carries no prices.
     A permanent property of the source, not an event. */
  /positions reconstructed from trade history/,
  /* The other side of the same reconstruction: a position that reached zero is
     absent from the holdings list, which is what closing it means.

     THE WORDING IS LOAD-BEARING AND IT MOVED ONCE. The adapter said "fully
     sold" until transfers out could be imported, at which point that became a
     false claim about somebody's money and was corrected to "closed". This
     pattern still named the old sentence, which is exactly the coupling the
     default-to-`check` rule is designed to survive: the match simply stops,
     and the warning becomes MORE visible rather than silently vanishing. It is
     matched on the stable half of the sentence for that reason. */
  /(closed|fully sold) in this period/,
  /* Amex, describing a mapping it chose on purpose. */
  /kept as refunds, not as payments/,
];

/**
 * The column inventory Trade Republic appends to its row count.
 *
 * Dropped rather than demoted. It is the longest string any adapter emits, it
 * is identical for every export of the same layout, and it is a fact about the
 * FILE FORMAT rather than about the money — the one reader it would help is
 * somebody debugging the parser, who has the file. Everything before it is
 * kept, so the row count survives.
 */
function withoutColumnInventory(raw: string): string {
  /* BY `indexOf`, NOT THE REGEX `/[,;]?\s*Columns:[\s\S]*$/` it replaces. Unanchored, that
     one starts a scan at every character of a whitespace run and each scan runs to the end
     of the run before failing, so a cell with a million spaces in it (a warning quotes an
     unfamiliar Buchungstext cell, and the uploader writes the cell) was quadratic on the
     shared event loop. Same cut: from the first "Columns:", back over the whitespace before
     it and one `,` or `;` before that. */
  const at = raw.indexOf("Columns:");
  if (at < 0) return raw;
  let end = at;
  while (end > 0 && /\s/.test(raw[end - 1]!)) end--;
  if (end > 0 && (raw[end - 1] === "," || raw[end - 1] === ";")) end--;
  return raw.slice(0, end);
}

/**
 * The adapter's warnings, ready to store.
 *
 * Repeats are collapsed and counted, which is not tidiness: ING pushes
 * `Unfamiliar Buchungstext "…"` from inside its row loop despite a comment
 * saying it says so once, so one unfamiliar type in a long statement is
 * hundreds of identical strings. Stored verbatim they would push every other
 * warning off the page — the same burial, arriving by a different route.
 *
 * Checks are ordered first here rather than in the view, so that every reader
 * of the stored column gets the ordering, including a person running SQL.
 */
export function gradeWarnings(warnings: readonly string[]): ImportWarning[] {
  const times = new Map<string, number>();
  for (const raw of warnings) {
    const text = withoutColumnInventory(raw).trim();
    if (!text) continue;
    times.set(text, (times.get(text) ?? 0) + 1);
  }

  const graded: ImportWarning[] = [...times].map(([text, n]) => ({
    text: n > 1 ? `${text} (×${n})` : text,
    grade: ROUTINE.some((p) => p.test(text)) ? "routine" : "check",
  }));

  // Stable, so within a grade the adapter's own order is preserved — it runs
  // roughly in the order the parser met the problems.
  return graded.sort((a, b) => Number(a.grade === "routine") - Number(b.grade === "routine"));
}

/** The stored form. `null` for an import that raised nothing, not `"[]"`. */
export function encodeWarnings(graded: readonly ImportWarning[]): string | null {
  return graded.length ? JSON.stringify(graded) : null;
}

/**
 * Back out of the column, defensively.
 *
 * EVERY IMPORT RECORDED BEFORE THIS COLUMN EXISTED HAS `null` HERE, and there
 * is no way to recover what those runs said — that history is gone, which is
 * the cost of the two years. Rows written by an older or newer shape of this
 * module are the same problem in miniature, so anything unreadable is dropped
 * rather than thrown: a malformed value in one row must not take the settings
 * page down for the other forty-nine.
 */
export function readWarnings(stored: string | null | undefined): ImportWarning[] {
  if (!stored) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((w): ImportWarning[] => {
    if (typeof w !== "object" || w === null) return [];
    const { text, grade } = w as { text?: unknown; grade?: unknown };
    if (typeof text !== "string" || !text) return [];
    return [{ text, grade: grade === "routine" ? "routine" : "check" }];
  });
}

/** The ones asking for a person. */
export function toCheck(warnings: readonly ImportWarning[]): ImportWarning[] {
  return warnings.filter((w) => w.grade === "check");
}
