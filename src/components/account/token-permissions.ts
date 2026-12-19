/* ---------------------------------------------------------------------------
   The Permission grid's arithmetic, apart from the component that draws it, so
   it is tested without a browser.

   BULK SELECTION TICKS BOXES; IT NEVER SENDS `khipu.read`. Every `.read` ticked
   by hand looks like "Read everything" and is not: `khipu.read` also covers a
   resource family added in a later release, so swapping the ticked set for it
   would widen the token on an upgrade the reader never consented to. A Permission
   narrows what a token may do (GLOSSARY.md § Permission); a bulk control that
   quietly widened one would be the opposite. What is ticked is what is sent.

   The column is the unit because it is what readers reach for: "read all of it
   and write these three" is the common shape, and every write at once is the one
   choice worth making deliberately — hence a control per column, and a separate
   "Select all" for the reader who means everything.
--------------------------------------------------------------------------- */

export type Access = "read" | "write";

/** The ticked state of one column of the grid: the header checkbox draws it. */
export type ColumnState = "all" | "some" | "none";

export const permissionOf = (resource: string, access: Access) => `khipu.${resource}.${access}`;

export function columnState(
  chosen: ReadonlySet<string>, resources: readonly string[], access: Access,
): ColumnState {
  const n = resources.filter((r) => chosen.has(permissionOf(r, access))).length;
  if (n === 0) return "none";
  return n === resources.length ? "all" : "some";
}

/** Tick or clear one whole column, leaving the other column as it was. */
export function setColumn(
  chosen: ReadonlySet<string>, resources: readonly string[], access: Access, on: boolean,
): Set<string> {
  const next = new Set(chosen);
  for (const r of resources) {
    if (on) next.add(permissionOf(r, access)); else next.delete(permissionOf(r, access));
  }
  return next;
}

/** Every box in the grid, or none. */
export function setAll(resources: readonly string[], on: boolean): Set<string> {
  return on ? setColumn(setColumn(new Set(), resources, "read", true), resources, "write", true) : new Set();
}

const list = (xs: string[]) =>
  xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/**
 * One line for a token's row: "Reads everything", "Reads everything, writes
 * rules and categories", "Reads and writes everything", "N permissions".
 *
 * "Everything" is judged against the resource families that exist TODAY. A
 * token ticked in full stays exactly that set when a family is added, so after
 * an upgrade it falls back to its count, which is the true statement.
 */
export function summarise(permissions: readonly string[], resources: readonly string[]): string {
  const held = new Set(permissions);
  const readsAll = held.has("khipu.read") || resources.every((r) => held.has(permissionOf(r, "read")));
  const writesAll = resources.length > 0 && resources.every((r) => held.has(permissionOf(r, "write")));
  if (readsAll && writesAll) return "Reads and writes everything";

  const all = held.has("khipu.read");
  const writes = permissions
    .filter((p) => p.endsWith(".write")).map((p) => p.split(".")[1]!.toLowerCase());
  const reads = permissions.filter((p) => p.endsWith(".read") && p !== "khipu.read");
  if (all && !reads.length && !writes.length) return "Reads everything";
  if (all && !reads.length && writes.length <= 3) return `Reads everything, writes ${list(writes)}`;
  return `${permissions.length} permission${permissions.length === 1 ? "" : "s"}`;
}
