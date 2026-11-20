/* `GET /api/docs/redoc.js` — the vendored Redoc bundle the reference page loads.
   Public for the same reason as the page. See `src/api/docs.ts` for why it is
   vendored and served from here rather than from a CDN. */
import { redocBundle } from "@/api/docs";

export const dynamic = "force-dynamic";

export function GET() {
  return new Response(redocBundle(), {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
}
