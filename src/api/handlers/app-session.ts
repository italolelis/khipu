/* ---------------------------------------------------------------------------
   `endOwnAppSession`: the API's `DELETE /app-session`, which is signing out on the
   phone (ADR-0045). The path names no device: the Operation ends the one whose
   token made the call, and refuses every other credential.

   NO `Idempotency-Key`. A key is compared by user, Operation and input, and there is
   no input, so two devices sending one key would have the second replayed and left
   signed in. A retry needs none: the token is dead and answers 401.
--------------------------------------------------------------------------- */
import { endOwnAppSession as endOwn } from "@/services/app-sessions";
import { need, type Handler } from "../handler-types";
import { deleted, writeCall } from "./writes";

export const endOwnAppSession: Handler<"endOwnAppSession"> = async ({ ctx, query }) => {
  const w = writeCall({ query, headers: {} });
  const out = await endOwn(need(ctx), undefined, w.options);
  return deleted(w, out.id);
};
