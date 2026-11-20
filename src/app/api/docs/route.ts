/* ---------------------------------------------------------------------------
   `GET /api/docs` — THE RENDERED REFERENCE. PUBLIC. ADR-0009.

   Public because a client has to be able to read how to authenticate before it
   can; the reference describes the contract and holds no data of anyone's. It is
   exempt from the login proxy (`src/proxy.ts`), and everything under `/api/` is,
   for the reason given there.
--------------------------------------------------------------------------- */
import { DOCS_CSP, docsHtml } from "@/api/docs";

export const dynamic = "force-dynamic";

export function GET() {
  return new Response(docsHtml(), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": DOCS_CSP,
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    },
  });
}
