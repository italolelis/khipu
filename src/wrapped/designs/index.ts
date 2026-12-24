import type { DesignVersion } from "@/lib/wrapped/designs";
import type { CardInput, WrappedCard, WrappedDesign } from "@/wrapped/types";
import { design2026 } from "./2026";

/* ---------------------------------------------------------------------------
   Every released design, by the version a snapshot stores (ADR-0042).

   A SNAPSHOT IS DRAWN BY THE DESIGN IT WAS WRAPPED UNDER, not by this year's. So
   the map keeps every version a stored row can name, and `satisfies` makes
   adding a version to `DESIGN_VERSIONS` without a design here a type error.
--------------------------------------------------------------------------- */

export const DESIGNS = { "2026": design2026 } as const satisfies Record<DesignVersion, WrappedDesign>;

/** The design a snapshot names, or null for one this Khipu does not carry. */
export function designFor(version: string): WrappedDesign | null {
  return (DESIGNS as Record<string, WrappedDesign>)[version] ?? null;
}

/** The cards a design draws for one year, the ones without their facts left out. */
export function cardsFor(design: WrappedDesign, input: CardInput): WrappedCard[] {
  return design.cards.map((build) => build(input)).filter((c): c is WrappedCard => c !== null);
}
