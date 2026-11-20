/* ---------------------------------------------------------------------------
   THE PUBLIC API'S ONE ROUTE. ADR-0009.

   Every `/api/*` request that is not the reference (`/api/docs`) or the raw spec
   (`/api/openapi.yaml`) — those are static segments and Next prefers them — lands
   here, and `src/api/dispatch.ts` decides what it is from the spec. A path the
   spec does not list is a Problem JSON 404 from the dispatcher rather than the
   HTML 404 page, because this catch-all is what receives it.

   THIS FILE HOLDS NO LOGIC and must not grow any: the methods the spec can use
   are each exported as the dispatcher, and the route is the transport adapter of
   ADR-0009 in its entirety. HEAD and OPTIONS are left to Next, which answers
   HEAD from GET and OPTIONS with `Allow`.

   `dynamic = "force-dynamic"` because every answer depends on the request, and
   a cached `GET /api` would outlive the credential that asked for it.
--------------------------------------------------------------------------- */
import { createDispatcher } from "@/api/dispatch";
import { handlers } from "@/api/handlers";
import { loadSpec } from "@/api/spec";

export const dynamic = "force-dynamic";

/* Built on first use, not at import: `next build` evaluates route modules while
   collecting page data, and the spec is read from the working directory. */
let dispatcher: ReturnType<typeof createDispatcher> | undefined;
const dispatch = (request: Request) =>
  (dispatcher ??= createDispatcher({ spec: loadSpec(), handlers }))(request);

export const GET = dispatch;
export const POST = dispatch;
export const PUT = dispatch;
export const PATCH = dispatch;
export const DELETE = dispatch;
