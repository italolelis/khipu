import { requireOwned, type Scope } from "@/lib/scope";
import type { StatePeriod } from "@/domain/state-provisions";

/* ---------------------------------------------------------------------------
   Writing a State provision down (khipu-private#63), as `./pension-records.ts` writes a
   Reported pension: scope-taking functions, refusals as sentences a reader meets.

   THE FORM ASKS FOR AN AMOUNT PER PERIOD AND A START DATE, and nothing that is a
   worth. There is no "current value" to refuse because there is no field to
   carry one.

   THE START DATE MAY BE IN THE FUTURE — that is what it is for — and the amount
   must be above zero: an entitlement of nothing is no entitlement, and a zero is
   how an unfilled field would otherwise be saved as a fact.

   AN EDIT KEEPS WHAT THE FORM NEVER SENDS (the note), by reading the stored row.
--------------------------------------------------------------------------- */

export type StateProvisionDraft = {
  name: string;
  /** Income per `period`, in `currency`. */
  amount: number;
  period: StatePeriod;
  /** `YYYY-MM-DD` the income begins. */
  startsOn: string;
  /** ISO 4217. */
  currency: string;
};

export type StateProvisionRefusal = { ok: false; message: string };
export type StateProvisionSaved = { ok: true; id: string; name: string };

export function validateStateProvision(draft: StateProvisionDraft): StateProvisionRefusal | {
  ok: true; value: StateProvisionDraft;
} {
  const name = draft.name.trim();
  if (!name) return { ok: false, message: "Give the state provision a name." };
  if (!Number.isFinite(draft.amount) || draft.amount <= 0) {
    return { ok: false, message: "The income has to be more than zero." };
  }
  if (draft.period !== "month" && draft.period !== "year") {
    return { ok: false, message: "Say whether the amount is paid per month or per year." };
  }
  const startsOn = draft.startsOn?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn) || Number.isNaN(Date.parse(startsOn))) {
    return { ok: false, message: "Give the date this income starts." };
  }
  const currency = draft.currency?.trim().toUpperCase() ?? "";
  if (!/^[A-Z]{3}$/.test(currency)) {
    return { ok: false, message: "Give the currency it is paid in, as a three-letter code." };
  }
  return { ok: true, value: { name, amount: draft.amount, period: draft.period, startsOn, currency } };
}

/** Record State provision, or change one. `id` decides which. */
export async function saveStateProvision(
  scope: Scope, id: string | null, draft: StateProvisionDraft,
): Promise<StateProvisionRefusal | StateProvisionSaved> {
  const checked = validateStateProvision(draft);
  if (!checked.ok) return checked;
  /* READ THROUGH THE SCOPED `find` FIRST, as `savePension` does: an upsert keyed
     on the id alone must never be handed somebody else's. */
  const found = id ? await scope.store.stateProvisions.find(id) : undefined;
  const stored = id ? requireOwned(scope, () => found) : undefined;
  const row = await scope.store.stateProvisions.upsert({
    id: stored?.id ?? crypto.randomUUID(), ...checked.value, note: stored?.note ?? null,
  });
  return { ok: true, id: row.id, name: row.name };
}

export async function deleteStateProvision(scope: Scope, id: string): Promise<{ name: string }> {
  const found = await scope.store.stateProvisions.find(id);
  const row = requireOwned(scope, () => found);
  await scope.store.stateProvisions.remove(id);
  return { name: row.name };
}
