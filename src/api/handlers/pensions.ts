/* ---------------------------------------------------------------------------
   THE REPORTED PENSION ENDPOINTS (khipu-private#284), over the Operations in
   `src/services/pensions.ts`. A Reported pension is a net worth record, so these
   stayed when the Retirement reading that used to sit beside them left core
   (#173); `GET /retirement` and the state provision endpoints went with it.

   PATCH IS A MERGE PATCH, and the Operation does the merge, so the page and the
   API cannot differ in what "change only the value" does to the date.
--------------------------------------------------------------------------- */
import {
  createPension as createPensionOp, deletePension as deletePensionOp,
  updatePension as updatePensionOp, type PensionChange,
} from "@/services/pensions";
import { need, type Handler } from "../handler-types";
import { deleted, memberLocation, writeCall } from "./writes";

export const createPension: Handler<"createPension"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await createPensionOp(need(ctx), {
    name: body.name, kind: body.kind ?? null, currentValue: body.value, valueDate: body.value_date,
  }, w.options);
  return {
    status: 201,
    body: { ...out, ...w.marker() },
    headers: { location: memberLocation(request, out.id), ...w.headers() },
  };
};

export const updatePension: Handler<"updatePension"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const change: PensionChange = {};
  if (body.name !== undefined) change.name = body.name;
  if (body.kind !== undefined) change.kind = body.kind;
  if (body.value !== undefined) change.currentValue = body.value;
  if (body.value_date !== undefined) change.valueDate = body.value_date;
  const out = await updatePensionOp(need(ctx), { id: path.id, change }, w.options);
  return { status: 200, body: { ...out, ...w.marker() }, headers: w.headers() };
};

export const deletePension: Handler<"deletePension"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deletePensionOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};
