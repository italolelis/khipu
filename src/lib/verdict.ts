import { money as fmtMoney } from "@/lib/format";
import type { Signal, SignalReport } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   ONE SENTENCE STATING WHAT IS TRUE, so a reader does not have to interpret a
   figure before knowing whether anything needs attention.

   THE SENTENCE IS ALREADY COMPUTED, which is the whole reason this file is small.
   `signals.ts` produces ranked deterministic findings, each with a `detail` of one
   or two sentences and a `basedOn` list naming the figures it rests on — written so
   that "any claim can be checked". That list IS the provenance line; nothing here
   invents prose about the reader's money.

   NO MODEL, AND THAT IS A RULE RATHER THAN A CHOICE. The non-negotiable is that
   arithmetic is never done by a model, and it extends to the sentence that states
   the arithmetic: given the same data this says the same thing tomorrow. It also
   adds no second opinion about what matters — the ranking is the report's own, and
   a verdict that re-ranked would be a second answer to a question already answered
   one screen away.

   AN EMPTY REPORT PRODUCES A SENTENCE, NEVER `null`. "Nothing is on the table" is a
   claim the report supports and an absent verdict is not a claim at all — it is a
   panel that looks broken, which is exactly the asymmetry the coverage stamp exists
   to fix one level down. The wording claims only what an empty report actually
   says: the checks ran and ranked nothing.

   IT DOES NOT REPLACE THE FIGURE. The hero stays. This is a claim placed beside a
   number, and the number is still what the page opens with.
--------------------------------------------------------------------------- */

export type Verdict = {
  /** The claim. One or two sentences, from the top-ranked finding. */
  sentence: string;
  /**
   * The figures the claim rests on, verbatim from the finding.
   *
   * May be empty, and the caller must render anyway. A finding without provenance
   * is a finding this app would rather show than drop — it still says something
   * true — and the type does not pretend otherwise with a non-empty guarantee.
   */
  basedOn: string[];
  /** Where to act on it, when the finding names a destination. */
  href?: string;
  /** Which finding this came from. Lets a test assert the ranking was obeyed. */
  from?: string;
  /**
   * The money on the table, when there is any.
   *
   * Present only for a monetary report, because it is the report's own
   * `totalOnTheTable` and that figure means nothing when nothing is monetary.
   */
  onTheTable?: { amount: number; currency: string; findings: number };
  /** Whether this is news to act on or news that there is none. */
  tone: "warn" | "pos";
};

/**
 * The report's top-ranked finding, or nothing.
 *
 * MONEY OUTRANKS ATTENTION, which is the report's own arrangement rather than a
 * decision made here: `worthMoney` is ranked by annual value and exists precisely
 * because a quantified finding can be ranked against another one. An attention
 * finding has a severity and no price, so it cannot be compared with a euro figure
 * — and inventing a comparison is what "twelve amber badges is not advice" warns
 * against.
 */
function topOf(report: SignalReport): Signal | undefined {
  return report.worthMoney[0] ?? report.worthAttention[0];
}

export function verdict(report: SignalReport): Verdict {
  const top = topOf(report);

  if (!top) {
    return {
      /* CLAIMS ONLY WHAT AN EMPTY REPORT SAYS. Not "your finances are healthy" —
         the report has no opinion about health, it ran a set of deterministic
         checks and ranked none of them. Naming which checks would be worse: the
         report does not enumerate what it looked for, so a sentence that did would
         be describing code rather than data.

         DELETING THIS BRANCH TURNS A TEST RED, which was verified by deleting it:
         `top.detail` throws and the overview renders an error boundary instead of
         good news. */
      sentence:
        "Nothing is on the table. Every check this app runs came back with nothing "
        + "worth ranking, which is a finding rather than an absence of one.",
      basedOn: [],
      tone: "pos",
    };
  }

  return {
    sentence: top.detail,
    basedOn: top.basedOn,
    ...(top.href ? { href: top.href } : {}),
    from: top.id,
    /* THE TOTAL COMES WITH THE MONETARY CASE AND NOT OTHERWISE. `totalOnTheTable`
       is the sum of the monetary findings, so on a report with only attention
       findings it is zero — and printing "€0 on the table" beside a real concern
       would read as the concern being worthless. */
    ...(report.worthMoney.length
      ? {
        onTheTable: {
          amount: report.totalOnTheTable,
          currency: report.currency,
          findings: report.worthMoney.length,
        },
      }
      : {}),
    tone: "warn",
  };
}

/**
 * The money line, formatted the way every other figure in the app is.
 *
 * Here rather than in the view so the sentence and its figure are produced by one
 * module — the same reason `signals.ts` formats the amounts inside its own details
 * with the app's formatter: a figure quoted in a claim has to match the tile it
 * refers to character for character.
 */
export function onTheTableLine(v: Verdict): string | undefined {
  if (!v.onTheTable) return undefined;
  const { amount, currency, findings } = v.onTheTable;
  return `${fmtMoney(amount, currency)} a year across `
    + `${findings} ${findings === 1 ? "finding" : "findings"}`;
}
