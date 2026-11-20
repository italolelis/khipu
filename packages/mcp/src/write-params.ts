/* ---------------------------------------------------------------------------
   WHAT EVERY WRITE TOOL SENDS ALONGSIDE ITS BODY, AND WHAT EVERY DELETE ANSWERS.

   `writeParams` turns `defineWriteTool`'s `WriteCall` into the `dry_run` query and
   `Idempotency-Key` header the API takes, once, so a tool cannot send one without the
   other. `DeletedResult` is the projection of the API's `Deleted` body (a DELETE answers
   200 with what was removed, and a dry run answers the same plus `dry_run`): a delete
   tool's PREVIEW therefore shows exactly what the confirmed call would take with it.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import type { WriteCall } from "./write.js";

export const writeParams = (w: WriteCall) => ({
  query: w.dryRun ? { dry_run: true as const } : {},
  header: w.idempotencyKey ? { "Idempotency-Key": w.idempotencyKey } : {},
});

export const DeletedResult = z.object({
  id: z.string().describe("The identifier that was asked for."),
  note: z.string().optional().describe("What the API says about what went with it or what it left alone."),
  effects: z.record(z.string(), z.number().int()).optional()
    .describe("Counts of what goes with it, by kind. Absent when it touches nothing else."),
});
export type DeletedResult = z.infer<typeof DeletedResult>;

type DeletedWire = { deleted: { id: string; note?: string; effects?: Record<string, number> } };
export const deletedResult = (w: DeletedWire): DeletedResult => ({
  id: w.deleted.id,
  ...(w.deleted.note ? { note: w.deleted.note } : {}),
  ...(w.deleted.effects ? { effects: w.deleted.effects } : {}),
});

export const describeEffects = (d: DeletedResult): string =>
  `${d.note ? ` ${d.note}` : ""}${d.effects ? ` Effects: ${Object.entries(d.effects).map(([k, n]) => `${n} ${k}`).join(", ")}.` : ""}`;
