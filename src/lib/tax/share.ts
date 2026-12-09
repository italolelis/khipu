/* ---------------------------------------------------------------------------
   OWNERSHIP SHARE (#47, GLOSSARY § Ownership share). Generic: any pack, any
   holding a Form input is drawn from. Pure.

   THE ORDER IS ADR-0036's "ASK LAST": what the reader said outranks everything;
   then a default the pack derives from a fact a Source recorded (an account the
   Source calls joint gets the pack's presumption, spouses half each in Germany);
   then all of it. The reader is never asked up front: the share is shown where
   it was applied, with where it came from, and changed there.

   WRITTEN FOR ACCOUNTS, GENERIC OVER ANY HOLDING: a Property (#48 keeps its own
   share today) has no Source to call it joint, so it would pass `joint: false`
   and its own share and get the same answer shape, and the same `FormNeed`
   (`lib/tax/types.ts`), to state on its lines.
--------------------------------------------------------------------------- */

import type { FormsPack } from "./types";

export type OwnershipShare = {
  /** A fraction in (0, 1]. */
  share: number;
  /** READER: they set it. JOINT_DEFAULT: the pack's presumption for a joint holding. WHOLE: nothing says otherwise. */
  basis: "READER" | "JOINT_DEFAULT" | "WHOLE";
  /** The rule behind a default, so the reader can see why half. Null otherwise. */
  authority: string | null;
};

/** Whether a figure is a valid Ownership share: a fraction above nothing, up to all of it. */
export function isShare(n: number): boolean {
  return Number.isFinite(n) && n > 0 && n <= 1;
}

export function ownershipShare(
  holding: { joint: boolean; ownershipShare: number | null },
  forms: Pick<FormsPack, "jointAccountShare">,
): OwnershipShare {
  if (holding.ownershipShare !== null && isShare(holding.ownershipShare)) {
    return { share: holding.ownershipShare, basis: "READER", authority: null };
  }
  if (holding.joint) {
    return { share: forms.jointAccountShare.share, basis: "JOINT_DEFAULT", authority: forms.jointAccountShare.authority };
  }
  return { share: 1, basis: "WHOLE", authority: null };
}

/** The sentence a Form input carries for a holding it applied a share to. Null for all of it. */
export function shareWorking(name: string, s: OwnershipShare): string | null {
  if (s.share === 1 && s.basis !== "READER") return null;
  const pct = `${Math.round(s.share * 10_000) / 100}%`;
  return s.basis === "JOINT_DEFAULT"
    ? `${name} is joint, so your share of it is ${pct}, the default ${s.authority} presumes; change it if yours differs`
    : `${name} counts at your share of ${pct}, as you set it`;
}
