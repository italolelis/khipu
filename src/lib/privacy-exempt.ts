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

export const PRIVACY_EXEMPT = {
  /* What a model call cost, as the app's own API bill: "$0.0012". It says nothing
     about the reader's money, and `<Money>` cannot carry its four decimals
     without changing the figure. */
  "ai-spend": "what a model call cost — the app's API bill, not the reader's finances",
} as const;

export type PrivacyExemptReason = keyof typeof PRIVACY_EXEMPT;

export const isPrivacyExemptReason = (v: string): v is PrivacyExemptReason =>
  Object.hasOwn(PRIVACY_EXEMPT, v);
