/* ---------------------------------------------------------------------------
   Reading a number a person typed.

   `Number("287.351")` IS 287.351, AND THAT IS HOW A FLAT BECAME WORTH TWO
   HUNDRED AND EIGHTY-SEVEN EUROS. Every amount field in this app went through bare `Number()`,
   which reads the English convention and nothing else. A reader in Germany or
   Brazil — where the dot groups thousands and the comma is the decimal point —
   types the price off their own contract and gets a figure a thousand times too
   small. `Number("287,351")` is worse: NaN, so the form rejects a correctly
   typed price.

   THE AMBIGUITY IS REAL AND CANNOT BE ARGUED AWAY. "1.500" is fifteen hundred to
   a German and one and a half to an American, and no amount of cleverness
   recovers the intent from the string alone. So this file picks a rule, states
   it, and the forms show the reader what was understood — a parsed figure they
   can see is worth more than a parser they have to trust.

   THE RULE, in order:

     1. Both separators present — the RIGHTMOST is the decimal point and the
        other groups. "1.234.567,89" and "1,234,567.89" both mean the same thing
        and both come out right.

     2. One kind of separator, appearing more than once — it groups. Nothing has
        two decimal points.

     3. One separator, followed by exactly THREE digits — it groups. This is the
        ambiguous case and it is decided in favour of grouping, because that is
        what "287.351" means to the reader this app is for, and because a price
        with exactly three decimal places is not a thing anyone types. It is why
        "64.3" stays 64.3: one digit, so it is a decimal.

     4. Anything else — it is a decimal point. "12,50" is twelve fifty.

   AREA IS WHY RULE 3 COUNTS DIGITS rather than assuming a locale. The same form
   takes a purchase price of 287.351 and an area of 64.3, and both are right.
--------------------------------------------------------------------------- */

/** What the parser understood, and whether it had to make a judgement call. */
export type ParsedAmount = {
  /** Null when the text is empty or not a number at all. */
  value: number | null;
  /**
   * True when a single separator followed by three digits was read as grouping.
   *
   * The screen uses this to show the reader what it decided. "1.500" is the case
   * that matters: it could be 1500 or 1.5, this returns 1500, and the reader
   * needs to be able to see that before they save.
   */
  ambiguous: boolean;
};

const NON_NUMERIC = /[^\d.,-]/g;

/**
 * Read a number typed in either the English or the European convention.
 *
 * Deliberately not locale-aware: a self-hosted app for one person whose
 * contracts are in German and Portuguese should not change how it reads a
 * number because of a browser setting.
 */
export function parseAmount(text: string): ParsedAmount {
  // Currency symbols, spaces and non-breaking spaces are noise, not information.
  const cleaned = text.trim().replace(NON_NUMERIC, "");
  if (!cleaned || !/\d/.test(cleaned)) return { value: null, ambiguous: false };

  const negative = cleaned.startsWith("-");
  const body = cleaned.replace(/-/g, "");

  const lastDot = body.lastIndexOf(".");
  const lastComma = body.lastIndexOf(",");
  let decimalAt = -1;
  let ambiguous = false;

  if (lastDot >= 0 && lastComma >= 0) {
    // Rule 1: the rightmost separator is the decimal point.
    decimalAt = Math.max(lastDot, lastComma);
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? "." : ",";
    const at = lastDot >= 0 ? lastDot : lastComma;
    const count = body.split(sep).length - 1;
    const after = body.length - at - 1;

    if (count > 1) {
      // Rule 2: nothing has two decimal points.
      decimalAt = -1;
    } else if (after === 3) {
      // Rule 3: the ambiguous one. Grouping, and the caller is told.
      decimalAt = -1;
      ambiguous = true;
    } else {
      // Rule 4.
      decimalAt = at;
    }
  }

  const digitsOnly = (s: string) => s.replace(/[.,]/g, "");
  const whole = decimalAt >= 0 ? digitsOnly(body.slice(0, decimalAt)) : digitsOnly(body);
  const fraction = decimalAt >= 0 ? digitsOnly(body.slice(decimalAt + 1)) : "";

  const value = Number(`${whole || "0"}${fraction ? `.${fraction}` : ""}`);
  if (!Number.isFinite(value)) return { value: null, ambiguous: false };
  return { value: negative ? -value : value, ambiguous };
}

/** Just the number, for callers with nothing useful to do with the caveat. */
export const amountOf = (text: string): number | null => parseAmount(text).value;
