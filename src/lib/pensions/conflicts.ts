import type { FinanceData } from "@/lib/schema";
import { PENSION_ACCOUNT_KINDS } from "@/lib/selectors";

/* ---------------------------------------------------------------------------
   The same pension plan recorded twice (khipu-private#60).

   A Reported pension and a Funded one whose normalised names match are, almost
   certainly, one plan typed in by hand AND imported as an account: net worth adds
   both, so the pot is counted twice with nothing on screen to betray it.
   `pensionConflicts` names each pair; neither side is dropped (which one is right
   is the reader's to say, and a manual figure outranks a computed one only when
   somebody has said it is the same plan), and Net worth says so beside its total.

   MOVED OUT OF `lib/goals/provision.ts` when Goals and the Retirement reading left
   core (#173). The check stayed because Net worth still counts both kinds of
   pension, and the double count it names is a Net worth problem, not a Goals one.
--------------------------------------------------------------------------- */

export type PensionConflict = {
  /** The shared, normalised name. */
  plan: string;
  reported: { id: string; name: string };
  funded: { id: string; name: string };
};

/** Case, accents, punctuation and spacing do not make a different plan. */
export const normalisePlanName = (n: string): string =>
  n.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Every Reported pension that shares a plan name with a Funded one. */
export function conflictsAmong(
  items: Array<{ id: string; name: string; basis: "reported" | "funded" }>,
): PensionConflict[] {
  const funded = items.filter((i) => i.basis === "funded" && normalisePlanName(i.name) !== "");
  return items.filter((i) => i.basis === "reported").flatMap((r) => {
    const key = normalisePlanName(r.name);
    return funded.filter((f) => normalisePlanName(f.name) === key).map((f) => ({
      plan: key, reported: { id: r.id, name: r.name }, funded: { id: f.id, name: f.name },
    }));
  });
}

/** The same check from the read model, for a surface that does not build the provision (net worth). */
export function pensionConflicts(d: Pick<FinanceData, "accounts" | "pensions">): PensionConflict[] {
  return conflictsAmong([
    ...d.pensions.map((p) => ({ id: p.id, name: p.name, basis: "reported" as const })),
    ...d.accounts.filter((a) => PENSION_ACCOUNT_KINDS.has(a.kind))
      .map((a) => ({ id: a.id, name: a.name, basis: "funded" as const })),
  ]);
}
