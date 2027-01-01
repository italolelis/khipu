/* ---------------------------------------------------------------------------
   The amounts privacy mode deliberately leaves readable, each with its reason.

   AN EXEMPTION IS MARKED IN THE MARKUP, NOT IN THE CHECK. An element carrying
   `data-privacy-exempt="<reason>"` is skipped by `privacyCheck` and by the
   browser sweep; a reason not listed here fails both. The alternative the
   batches reached for first — drawing the privacy fixture without the badge so
   the check never meets it — passes by omission: the check then guards a page
   nobody sees, and the next real amount added beside the badge is unguarded
   too. Named here, the exemption is one grep away and has to argue for itself.

   THE LIST IS THE ARGUMENT. Privacy mode hides the reader's finances from a
   shared screen (khipu-private#369). Each entry is an amount that is not the reader's
   finances; anything that is, belongs in `<Money>`.

   PLAIN DATA, like `page-contract.ts`, because Playwright imports it.
--------------------------------------------------------------------------- */

/* EMPTY SINCE #180. The one entry was `ai-spend`, what a model call cost as the
   app's own API bill; Khipu calls no model now, so there is no such amount, and
   every `data-privacy-exempt` in the markup is refused until a reason is argued
   here again. */
export const PRIVACY_EXEMPT: Readonly<Record<string, string>> = {};

export type PrivacyExemptReason = string;

export const isPrivacyExemptReason = (v: string): v is PrivacyExemptReason =>
  Object.hasOwn(PRIVACY_EXEMPT, v);
