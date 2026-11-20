/* ---------------------------------------------------------------------------
   NO BARE NULL REACHES A MODEL (ADR-0009, ADR-0012).

   The API spells "this optional fact is not recorded" as `null` (`ended_on: null`,
   `note: null`). In a tool result that is the silence the figure rule forbids, and the
   harness refuses it. `dropNulls` turns each into an ABSENT key, which an outputSchema
   marks `.optional()`: absent says "not recorded" and the description of the tool says
   so. It is for FACTS only. A null where a FIGURE belongs (an account with no balance)
   is not dropped; the tool builds a `WITHHELD` figure with its reason instead, so it
   has to be handled before this runs or it would vanish rather than explain itself.
--------------------------------------------------------------------------- */
export function dropNulls<T>(value: T): T {
  if (Array.isArray(value)) return value.map(dropNulls) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).filter(([, v]) => v !== null).map(([k, v]) => [k, dropNulls(v)]),
    ) as T;
  }
  return value;
}
