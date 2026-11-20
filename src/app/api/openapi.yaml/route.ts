/* ---------------------------------------------------------------------------
   `GET /api/openapi.yaml` — THE CONTRACT, BYTE FOR BYTE. PUBLIC. ADR-0009.

   THIS IS A FILE ROUTE AND NOT AN OPERATION IN THE SPEC, on purpose. The linter
   forbids a dot in a path segment (Zalando 129), and a document that served
   itself would have to describe itself in itself. It is served exactly as read:
   a client that diffs it against the one it generated its types from must see
   the same bytes.
--------------------------------------------------------------------------- */
import { specText } from "@/api/spec";

export const dynamic = "force-dynamic";

export function GET() {
  return new Response(specText(), {
    headers: {
      "content-type": "application/yaml; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}
