import { institutionLabel } from "@/lib/sources/registry";

/* ---------------------------------------------------------------------------
   How a row names its account (khipu-private#107): "Wise EUR", not "EUR".

   SERVER-SIDE ONLY, and kept out of `lead.ts` for it: the sentinel for "no
   institution" is read from the source registry, which pulls every adapter into
   whatever imports it, and the Transactions view is a browser bundle.
--------------------------------------------------------------------------- */

/**
 * An account as a row names it: "Wise EUR", not "EUR".
 *
 * Two accounts called "EUR" at two banks are indistinguishable in a list of
 * rows, and the institution is the part that tells them apart. It is left out
 * when the name already says it ("Trade Republic depot"), and when there is no
 * institution to name: an account added by hand has none, and "Added by hand
 * Wallet" is a description of how the row got here, not of where the money is.
 */
export function accountLabel(institution: string | null | undefined, name: string): string {
  const bank = institution?.trim();
  if (!bank || bank === institutionLabel(null)) return name;
  return name.toLowerCase().includes(bank.toLowerCase()) ? name : `${bank} ${name}`;
}
