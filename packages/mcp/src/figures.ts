/* ---------------------------------------------------------------------------
   THE FIGURE, AS THE WIRE HAS IT (ADR-0009, ADR-0012). Every later tool reuses these.

   A figure is `KNOWN` with its provenance or `WITHHELD` with a reason, never a bare
   number and never null, and these schemas are what each tool's outputSchema is built
   from, so an agent is told the same thing the API told us. `reason` is required and
   non-empty: a withheld figure that does not say why is a null wearing a field.

   They mirror `components.schemas.{Money,MoneyFigure,NumberFigure,Withheld}` in
   `api/openapi.yaml`, which is the source of truth. The tool tests validate a REAL API
   response against them (through the harness), so a drift fails there.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";

export const Money = z.object({ amount: z.number(), currency: z.string() });
export const Provenance = z.enum(["REPORTED", "DERIVED"]);
export const Withheld = z.object({ status: z.literal("WITHHELD"), reason: z.string().min(1) });

const known = <V extends z.ZodType>(value: V) => z.object({
  status: z.literal("KNOWN"),
  value,
  provenance: Provenance,
  derived_from: z.array(z.string()).optional(),
});

export const MoneyFigure = z.discriminatedUnion("status", [known(Money), Withheld]);
export const NumberFigure = z.discriminatedUnion("status", [known(z.number()), Withheld]);

export type MoneyFigure = z.infer<typeof MoneyFigure>;
export type NumberFigure = z.infer<typeof NumberFigure>;

/** `1,234.50 EUR`. The currency always travels with the amount. */
export const formatMoney = ({ amount, currency }: z.infer<typeof Money>): string =>
  `${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;

/** A figure in a sentence: its value and provenance, or that it is withheld and why. */
export function describeFigure(label: string, figure: MoneyFigure | NumberFigure): string {
  if (figure.status === "WITHHELD") return `${label} withheld: ${figure.reason}`;
  const value = typeof figure.value === "number" ? String(figure.value) : formatMoney(figure.value);
  return `${label} ${value} (${figure.provenance.toLowerCase()})`;
}

/** A category on a record, never a bare null: filed under `category_id`, or NONE and why. */
export const CategoryRef = z.discriminatedUnion("status", [
  z.object({ status: z.literal("SET"), category_id: z.string() }),
  z.object({ status: z.literal("NONE"), reason: z.string().min(1) }),
]);
export type CategoryRef = z.infer<typeof CategoryRef>;

export const categoryRef = (id: string | null | undefined, none: string): CategoryRef =>
  id ? { status: "SET", category_id: id } : { status: "NONE", reason: none };

export const describeCategory = (c: CategoryRef): string =>
  c.status === "SET" ? `category ${c.category_id}` : `no category (${c.reason})`;
