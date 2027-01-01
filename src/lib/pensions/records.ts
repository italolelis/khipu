import { requireOwned, type Scope } from "@/lib/scope";
import { today } from "@/lib/subscriptions/cadence";

/* ---------------------------------------------------------------------------
   Writing a Reported pension down (khipu-private#60).

   A REPORTED PENSION IS A FIGURE AND THE DAY ITS PROVIDER GAVE IT, and the date
   is not optional on the way in. Nothing can refresh the figure, so a value with
   no date reads as today's, and a statement from three years ago is worse than
   no figure. Rows that predate the column have none and say so; every row
   written here has one.

   SCOPE-TAKING FUNCTIONS: the refusals are sentences a reader meets, and they
   belong where a unit test can reach them.

   THE FUTURE IS REFUSED. A provider cannot have valued a plan on a day that has
   not happened; a date ahead of today is a typed year, and accepting it would
   hide the real age of the figure.

   AN EDIT KEEPS WHAT THE FORM NEVER SENDS. The table also carries a monthly
   contribution, a projected value, a retirement date and a note; none of them is
   a field of this record, so an edit reads the stored row and rewrites only what
   it was given, so a field the form does not show is never cleared by saving it.
--------------------------------------------------------------------------- */

export type PensionDraft = {
  name: string;
  /** What kind of plan, in the reader's words (`private`, `state`, an insurer). */
  kind?: string | null;
  /** The provider's figure, in the reporting currency. */
  currentValue: number;
  /** `YYYY-MM-DD`, the day the provider gave `currentValue` for. */
  valueDate: string;
};

export type PensionRefusal = { ok: false; message: string };
export type PensionSaved = { ok: true; id: string; name: string };

export function validatePension(draft: PensionDraft, now = today()): PensionRefusal | {
  ok: true; value: { name: string; kind: string | null; currentValue: number; valueDate: string };
} {
  const name = draft.name.trim();
  if (!name) return { ok: false, message: "Give the pension a name." };
  if (!Number.isFinite(draft.currentValue) || draft.currentValue < 0) {
    return { ok: false, message: "A pension's value has to be zero or more." };
  }
  const valueDate = draft.valueDate?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valueDate)) {
    return { ok: false, message: "Give the date your provider stated this value for." };
  }
  if (valueDate > now) {
    return { ok: false, message: "A provider cannot have valued a pension on a day that has not happened yet." };
  }
  return {
    ok: true,
    value: { name, kind: draft.kind?.trim() || null, currentValue: draft.currentValue, valueDate },
  };
}

/** Record a Reported pension, or change one. `id` decides which. */
export async function savePension(
  scope: Scope, id: string | null, draft: PensionDraft,
): Promise<PensionRefusal | PensionSaved> {
  const checked = validatePension(draft);
  if (!checked.ok) return checked;

  /* THE STORED ROW IS READ FIRST, through the scoped `find`: `upsert` is keyed on
     the id alone, so handing it somebody else's id would overwrite their row.
     `requireOwned` is given the already-awaited row because a Promise is always
     truthy, so handing it the pending lookup would pass every id. */
  const found = id ? await scope.store.pensions.find(id) : undefined;
  const stored = id ? requireOwned(scope, () => found) : undefined;
  const row = await scope.store.pensions.upsert({
    id: stored?.id ?? crypto.randomUUID(),
    name: checked.value.name,
    kind: checked.value.kind,
    currentValue: checked.value.currentValue,
    valueDate: checked.value.valueDate,
    monthlyContribution: stored?.monthlyContribution ?? null,
    projectedValue: stored?.projectedValue ?? null,
    retirementDate: stored?.retirementDate ?? null,
    note: stored?.note ?? null,
  });
  return { ok: true, id: row.id, name: row.name };
}

export async function deletePension(scope: Scope, id: string): Promise<{ name: string }> {
  const found = await scope.store.pensions.find(id);
  const row = requireOwned(scope, () => found);
  await scope.store.pensions.remove(id);
  return { name: row.name };
}
