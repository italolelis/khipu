/* ---------------------------------------------------------------------------
   REPORTED PENSIONS, AS A SERVICE (khipu-private#60). A Reported pension is a
   provider's figure and the day they gave it, and net worth counts it under
   Pensions, so it is a net worth record like an account's balance.

   IT USED TO LIVE IN `services/goals.ts`, beside the Retirement reading that
   listed it. When Goals and Retirement left core (#173) the record stayed: the
   figure is inside net worth, and dropping the table would have changed a total
   the reader sees for a reason that has nothing to do with their money.

   PERMISSIONS: `khipu.accounts.write`, the family the Net worth reads already
   use (`khipu.accounts.read`). They were `khipu.goals.write`, a family that went
   with Goals; a token that still carries it is valid and the retired Permission
   grants nothing (ADR-0010).

   THE REFUSALS ARE SENTENCES FOR THE READER. They come back as
   `{ ok: false, message }` from `lib/pensions/records`; here they are
   `OperationRefused`, which rolls the write back and answers `422`. "Not found,
   or not yours" becomes `OperationNotFound`, so an id that belongs to somebody
   else answers 404, indistinguishable from one that never existed.
--------------------------------------------------------------------------- */
import {
  deletePension as removePensionRow, savePension, type PensionDraft,
} from "@/lib/pensions/records";
import { defineOperation, OperationNotFound, OperationRefused } from "./operation";

const NOT_YOURS = /^Not found, or not yours/;

/* `lib/pensions/records` reports a refusal as a value and an unowned id as a
   thrown Error, and both become what the API's status codes expect. */
async function writtenPension(
  call: () => ReturnType<typeof savePension>,
): Promise<{ id: string; name: string }> {
  let r;
  try { r = await call(); } catch (e) {
    if (e instanceof Error && NOT_YOURS.test(e.message)) throw new OperationNotFound("No such pension.");
    throw e;
  }
  if (!r.ok) throw new OperationRefused(r.message);
  return { id: r.id, name: r.name };
}

export type PensionInput = PensionDraft;

/** Record a Reported pension: the provider's value and the date they gave it. */
export const createPension = defineOperation<PensionInput, { id: string; name: string }>({
  name: "createPension",
  permission: "khipu.accounts.write",
  kind: "write",
  target: (_in, out) => `pension:${out.id}`,
  run: async (ctx, input) => writtenPension(() => savePension(ctx.scope, null, input)),
});

export type PensionChange = Partial<PensionDraft>;

/** Change a Reported pension. Fields left out are kept as stored. */
export const updatePension = defineOperation<{ id: string; change: PensionChange }, { id: string; name: string }>({
  name: "updatePension",
  permission: "khipu.accounts.write",
  kind: "write",
  target: (i) => `pension:${i.id}`,
  run: async (ctx, { id, change }) => {
    const stored = await ctx.scope.store.pensions.find(id);
    if (!stored) throw new OperationNotFound("No such pension.");
    return writtenPension(() => savePension(ctx.scope, id, {
      name: change.name ?? stored.name,
      kind: change.kind === undefined ? stored.kind : change.kind,
      currentValue: change.currentValue ?? stored.currentValue,
      /* A ROW THAT NEVER HAD A DATE CANNOT BE EDITED WITHOUT ONE, which is the
         point: saving a figure under no date is how a stale statement comes to
         read as today's. The validation says so in a sentence. */
      valueDate: change.valueDate ?? stored.valueDate ?? "",
    }));
  },
});

/** Remove a Reported pension. Nothing else references one. */
export const deletePension = defineOperation<{ id: string }, { id: string; name: string }>({
  name: "deletePension",
  permission: "khipu.accounts.write",
  kind: "write",
  target: (i) => `pension:${i.id}`,
  run: async (ctx, { id }) => {
    try {
      const { name } = await removePensionRow(ctx.scope, id);
      return { id, name };
    } catch (e) {
      if (e instanceof Error && NOT_YOURS.test(e.message)) throw new OperationNotFound("No such pension.");
      throw e;
    }
  },
});
