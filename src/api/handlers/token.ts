/* ---------------------------------------------------------------------------
   `describeCaller` (khipu-private#270): the API's `GET /token`. The handler maps the Service's
   description of the calling token to the wire (snake_case, ISO expiry). It never
   reads the token table itself and never sees a secret or hash: the Service
   function returns neither, so this cannot leak what it was not given.
--------------------------------------------------------------------------- */
import { describeCaller as describe } from "@/services/tokens";
import { need, type Handler } from "../handler-types";

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

export const describeCaller: Handler<"describeCaller"> = async ({ ctx }) => {
  const t = await describe(need(ctx));
  return {
    status: 200,
    body: {
      kind: t.kind,
      ...(t.name !== null ? { name: t.name } : {}),
      permissions: [...t.permissions],
      expires_at: iso(t.expiresAt),
    },
  };
};
