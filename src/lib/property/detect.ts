import { getJurisdiction } from "@/lib/tax/registry";
import { costKind } from "./kinds";

/* ---------------------------------------------------------------------------
   Recognising a property cost in a bank description.

   PURE, AND THAT IS THE POINT OF THE FILE. No database, no clock, no scope.
   Everything here is a function of the rows it is handed and the pack for a
   country, so the whole of it can be tested with a literal array — which is what
   `detectSubscriptions` beside it does, and for the same reason: the bugs a
   matcher can contain are all matching bugs, and matching bugs are hard to see
   through a fixture.

   NO CLOCK AT ALL, not even an `asOf`. The ticket allowed one; nothing here
   needs it, and a parameter that is threaded through but never read is a lie
   about what the function depends on. If a date rule ever arrives — "not before
   the contract date" — it takes the property's dates, which are data, not the
   time of day.

   THE PACK'S OWN WORDS, NEVER A TRANSLATION. "Grunderwerbsteuer" is what a
   German bank export contains; "transfer tax" is what nothing contains. So a
   country with no pack proposes nothing, which is silence working correctly
   rather than a gap to be filled with English guesses.

   IT NAMES WHAT MATCHED, and that is not decoration. A proposal that says only
   "this is a notary fee" asks the reader to trust it; one that says the word
   "notar" appeared in the payee lets them check it in a second. The reader is
   the one deciding, so they need the evidence, not the conclusion.

   ONE PROPOSAL PER CHARGE, AND IT ADMITS WHEN IT IS UNSURE. A description can
   contain two patterns, and the German completion invoice is the case the pack
   itself warns about: "Notar ... Grundschuld" names the purchase AND the
   lender's charge, and those have different purposes — one is part of what the
   property cost, the other is a cost of borrowing. The pack lists `notary`
   before `loan-security`, so first-match-wins would file the financing fee as
   acquisition and quietly inflate `atCost`.

   Proposing it twice is not the answer either: one payment accepted as two costs
   double-counts the money. So the proposal carries the best guess AND the other
   kinds that matched, and the reader picks when there is more than one. An app
   that guessed silently here would be wrong in the direction that flatters the
   asset, which is the worst available direction.
--------------------------------------------------------------------------- */

/** One allocation, as the matcher needs it. Deliberately not the row type. */
export type CostRow = {
  /**
   * Stable across re-runs, and what a dismissal is recorded against.
   *
   * AN ALLOCATION, NOT A TRANSACTION, so a German invoice split into an
   * acquisition line and a financing line offers each line separately — and so
   * claiming one half does not hide the other. `tx:1` or `split:9`.
   */
  key: string;
  transactionId: number;
  /** Null when the whole transaction is the charge. */
  splitId: number | null;
  date: string;
  /** Negative for money out. The matcher only ever sees outflows. */
  amount: number;
  currency: string;
  description: string;
  counterparty: string | null;
};

/** One kind the pack recognised, and the word that says so. */
export type CostMatch = {
  kind: string;
  /** What the core calls it — "Transfer tax". */
  label: string;
  /** What the pack calls it — "Grunderwerbsteuer". */
  localName: string;
  /** The exact pattern that matched, so the reader can check the claim. */
  matched: string;
  /** Which field it matched in, because a payee and a memo carry different weight. */
  matchedIn: "counterparty" | "description";
};

/** A cost the pack thinks a charge is, and the evidence for thinking so. */
export type CostProposal = {
  /**
   * What a dismissal is recorded against.
   *
   * THE CHARGE, NOT THE CHARGE-AND-KIND. Dismissing means "this money is not a
   * cost of this property", which is a judgement about the payment and not about
   * which label the pack guessed. Keying on the kind too would resurrect a
   * dismissed row the day a pack learns a new word.
   */
  key: string;
  transactionId: number;
  splitId: number | null;
  date: string;
  /** Positive. The sign is implied by a cost being money out. */
  amount: number;
  currency: string;
  description: string;
  /** The best guess: the payee's match if there was one, else the memo's. */
  best: CostMatch;
  /**
   * Other kinds the same text matched, best first, never including `best`.
   *
   * Empty almost always. Non-empty is the German completion invoice, and the
   * screen has to let the reader choose rather than accepting a guess that the
   * pack's own note says is likely wrong.
   */
  alternatives: CostMatch[];
};

/**
 * The kind a description looks like, and the word that says so.
 *
 * Returns undefined rather than a best guess. A misfiled cost moves money
 * between the asset and the expense side, and the reader has to be the one who
 * decides — the same rule `matchCostKind` has always had, now carrying its
 * evidence out with it.
 */
export function matchCostPattern(
  countryCode: string | null, text: string,
  matchedIn: CostMatch["matchedIn"] = "description",
): CostMatch[] {
  const pack = getJurisdiction(countryCode).property;
  if (!pack) return [];

  const haystack = text.toLowerCase();
  const out: CostMatch[] = [];
  for (const cost of pack.costs) {
    const hit = cost.patterns?.find((pattern) => haystack.includes(pattern));
    if (hit === undefined) continue;
    out.push({
      kind: cost.kind,
      label: costKind(cost.kind)?.label ?? cost.kind,
      localName: cost.localName,
      matched: hit,
      matchedIn,
    });
  }
  return out;
}

/** A loan as a description might name it: by its account reference or its lender. */
export type LoanRef = { name: string; lender: string | null; reference: string | null };

/** The property's own loans, and every other property's, so a charge naming one is attached to the right property. */
export type LoansNamed = { own: LoanRef[]; others: LoanRef[] };
const NO_LOANS: LoansNamed = { own: [], others: [] };

/**
 * Fewer digits than this is not a reference worth matching: a year or a day
 * number would name every loan. A German loan account number is ten digits.
 */
const MIN_REFERENCE_DIGITS = 5;

const digits = (s: string) => s.replace(/\D/g, "");

/**
 * The numbers a stored reference holds. ONE FIELD OFTEN HOLDS SEVERAL: found on
 * real data as "Konto <account> / IBAN <iban>", whose digits run together are a
 * number no bank export prints, so a debit naming the account matched nothing.
 * Split on the separators a person lists numbers with; WITHIN a part, digits
 * only, since a stored "4711-0815" is "47110815" in an export.
 */
function referenceNumbers(reference: string | null): string[] {
  if (!reference) return [];
  return reference.split(/[/;,|\n]/).map(digits).filter((d) => d.length >= MIN_REFERENCE_DIGITS);
}

/**
 * Whether a text names a loan: one of its reference's numbers inside the text's
 * own digits, or its lender's name.
 */
function names(text: string, loan: LoanRef): boolean {
  const own = digits(text);
  if (referenceNumbers(loan.reference).some((ref) => own.includes(ref))) return true;
  const lender = loan.lender?.trim().toLowerCase() ?? "";
  return lender.length >= 4 && text.toLowerCase().includes(lender);
}

/** The pack's words that count only beside one of the property's own loans (`loanPatterns`). */
function matchLoanPattern(countryCode: string | null, text: string, matchedIn: CostMatch["matchedIn"]): CostMatch[] {
  const pack = getJurisdiction(countryCode).property;
  if (!pack) return [];
  const haystack = text.toLowerCase();
  const out: CostMatch[] = [];
  for (const cost of pack.costs) {
    const hit = cost.loanPatterns?.find((pattern) => haystack.includes(pattern));
    if (hit === undefined) continue;
    out.push({ kind: cost.kind, label: costKind(cost.kind)?.label ?? cost.kind, localName: cost.localName, matched: hit, matchedIn });
  }
  return out;
}

/**
 * Every charge the pack recognises, as a proposal.
 *
 * THE PAYEE IS TRIED BEFORE THE MEMO. A counterparty is what the bank says the
 * money went to and is the stronger evidence; a description is free text that
 * may be quoting an invoice number or a reference the payer typed. When both
 * match, the payee wins, so the reason shown is the better of the two.
 */
export function detectCosts(rows: CostRow[], countryCode: string | null, loans: LoansNamed = NO_LOANS): CostProposal[] {
  const pack = getJurisdiction(countryCode).property;
  if (!pack) return [];
  const byKind = new Map(pack.costs.map((c) => [c.kind, c]));

  const out: CostProposal[] = [];
  for (const row of rows) {
    // Only money out. A refund of a notary fee is not a cost, and proposing it
    // would add a negative to what the property cost.
    if (row.amount >= 0) continue;

    /* Payee first, so its matches rank above the memo's. Then de-duplicated by
       kind: a payee and a memo both saying "notar" is one kind matched twice,
       not an ambiguity, and offering the reader the same choice twice would
       manufacture doubt the evidence does not support. */
    const matches: CostMatch[] = [];
    const seen = new Set<string>();
    const whole = `${row.counterparty ?? ""} ${row.description}`;
    const ours = loans.own.some((l) => names(whole, l));
    const theirs = !ours && loans.others.some((l) => names(whole, l));
    for (const [where, text] of [
      ["counterparty", row.counterparty] as const,
      ["description", row.description] as const,
    ]) {
      if (!text) continue;
      const found = [...matchCostPattern(countryCode, text, where), ...(ours ? matchLoanPattern(countryCode, text, where) : [])];
      for (const match of found) {
        if (seen.has(match.kind)) continue;
        const t = byKind.get(match.kind);
        /* A VETO OR ANOTHER PROPERTY'S LOAN rules the kind out for this row entirely,
           whichever field it was seen in: a repayment named in the memo is not made
           interest by a payee that says "Zinsen". */
        if (t?.excludes?.some((w) => whole.toLowerCase().includes(w))) { seen.add(match.kind); continue; }
        if (t?.boundToLoan && theirs) { seen.add(match.kind); continue; }
        seen.add(match.kind);
        matches.push(match);
      }
    }

    const [best, ...alternatives] = matches;
    if (!best) continue;

    out.push({
      key: row.key,
      transactionId: row.transactionId,
      splitId: row.splitId,
      date: row.date,
      amount: Math.abs(row.amount),
      currency: row.currency,
      description: row.description,
      best,
      alternatives,
    });
  }

  /* Newest first, because a completion statement's costs arrive together and the
     reader is almost always looking for the purchase they just made rather than
     one from four years ago. */
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
}
