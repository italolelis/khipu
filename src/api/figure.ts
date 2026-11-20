/* ---------------------------------------------------------------------------
   THE DOMAIN-TO-WIRE FIGURE MAPPER. ADR-0009 § "A figure is a union".

   Every figure the API returns goes through here, so the wire rule is held in
   ONE place rather than at every call site: a figure is `KNOWN` (a value, its
   provenance, and what a derived one was worked out from) or `WITHHELD` (a
   reason), and is never `null`, `NaN` or an amount without a currency. An agent
   that reads `null` invents a number; one that reads the reason can pass it on.

   THE CALLER DECIDES WHETHER TO WITHHOLD, THIS FILE DECIDES HOW. Only the code
   that computed a figure knows why it could not, so a domain function hands over
   a number or `{ withheld: reason }` (the same shape `Stat` and `Hero` take) and
   the reason is not rewritten here.

   WHAT THIS FILE DOES REFUSE, AND ON WHICH SIDE:
     - a number that is not finite is WITHHELD, with a reason that says so. It
       is a bug upstream, but a response that says "not a finite number" is honest
       and one that serialises NaN as `null` is not;
     - an empty reason, a missing currency, or a missing value THROWS
       (`FigureError`). Those are the caller's mistake and a 500 surfaces it;
       papering over them would put back the silence this layer exists to remove.

   PROVENANCE IS ABOUT INPUTS. `REPORTED` means every input was stated by an
   institution or by the owner; `DERIVED` means Khipu worked out at least one from
   the transactions (`lib/balances.ts`), and `derived_from` names which. A figure
   Khipu merely summed from reported inputs is still `REPORTED`.
--------------------------------------------------------------------------- */
import type { components } from "./generated/openapi";

type Schemas = components["schemas"];
export type Money = Schemas["Money"];
export type MoneyFigure = Schemas["MoneyFigure"];
export type NumberFigure = Schemas["NumberFigure"];
export type WithheldFigure = Schemas["Withheld"];
export type Provenance = Schemas["Provenance"];

/** What a domain function hands over for a figure it could not state. */
export type Withhold = { withheld: string };
/** A figure as the domain holds it: the number, or why there is none. */
export type DomainFigure = number | Withhold;

export type FigureSource = {
  /** Names of what Khipu worked out; non-empty makes the figure `DERIVED`. */
  derivedFrom?: readonly string[];
};

/** A mistake by the caller of this file, not a property of the data. */
export class FigureError extends Error {}

/** `-0` reads as a sign to anything that inspects it, and means nothing. */
const noNegativeZero = (n: number) => (n === 0 ? 0 : n);

export function money(amount: number, currency: string): Money {
  if (!currency) throw new FigureError("An amount needs its currency.");
  if (!Number.isFinite(amount)) throw new FigureError("An amount must be a finite number; use moneyFigure to withhold one.");
  return { amount: noNegativeZero(amount), currency };
}

export function withheld(reason: string): WithheldFigure {
  if (typeof reason !== "string" || !reason.trim()) {
    throw new FigureError("A withheld figure must say why: its reason is empty.");
  }
  return { status: "WITHHELD", reason };
}

const NOT_FINITE =
  "the figure could not be computed: the calculation produced a value that is not a finite number";

function isWithhold(v: unknown): v is Withhold {
  return typeof v === "object" && v !== null && "withheld" in v;
}

/** The shared part: resolve to a finite number, or to the withheld figure that says why not. */
function resolve(value: DomainFigure): number | WithheldFigure {
  if (isWithhold(value)) return withheld(value.withheld);
  if (typeof value !== "number") {
    throw new FigureError(
      `A figure needs a number or a { withheld } reason, not ${value === null ? "null" : typeof value}.`,
    );
  }
  return Number.isFinite(value) ? noNegativeZero(value) : withheld(NOT_FINITE);
}

function provenanceOf(source: FigureSource) {
  const names = source.derivedFrom ?? [];
  return names.length
    ? { provenance: "DERIVED" as const, derived_from: [...names] }
    : { provenance: "REPORTED" as const };
}

/** A money figure in `currency`, or the withheld figure that says why there is none. */
export function moneyFigure(value: DomainFigure, currency: string, source: FigureSource = {}): MoneyFigure {
  if (!currency) throw new FigureError("An amount needs its currency.");
  const r = resolve(value);
  if (typeof r !== "number") return r;
  return { status: "KNOWN", value: money(r, currency), ...provenanceOf(source) };
}

/** A figure with no currency: a ratio, a percentage, a count. */
export function numberFigure(value: DomainFigure, source: FigureSource = {}): NumberFigure {
  const r = resolve(value);
  if (typeof r !== "number") return r;
  return { status: "KNOWN", value: r, ...provenanceOf(source) };
}
