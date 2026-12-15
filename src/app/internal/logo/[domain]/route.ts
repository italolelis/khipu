import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getLogo, isLogoHost } from "@/services/subscriptions";

/* ---------------------------------------------------------------------------
   Serve a cached logo, fetching it once if we do not have it.

   WHY A ROUTE AND NOT A DATA URL IN THE PAGE. Inlining twenty base64 icons into
   the server-rendered HTML makes every render of the page carry a few hundred
   kilobytes that never change, and it defeats the browser cache entirely —
   the same bytes arrive again on every navigation.

   WHY THE FETCH HAPPENS HERE AND NOT DURING THE RENDER. A page render that
   makes outbound requests to twenty different companies is a page render whose
   speed depends on the slowest of them, and one of them will be down. Here it is
   one request per merchant, in parallel, after the page is already on screen,
   and a failure is an image that does not load rather than a page that does not.

   The response is immutable for a day: a company's logo changes about never,
   and the cost of a stale one is nil.
--------------------------------------------------------------------------- */

/* THE BYTES ARE A REMOTE HOST'S, SERVED FROM THE APP'S OWN ORIGIN. An SVG
   navigated to directly runs its script with the reader's session, so the type
   is an allow-list of raster formats (the fetcher already decides it from the
   bytes; this is the last trusted decision before the browser) and EVERY answer
   carries `nosniff` and a sandboxing CSP, refusals included, so that the header
   is what holds if the type check above it is ever wrong. */
const RASTER = /^image\/(png|x-icon|jpeg|gif|webp)$/;
const INERT = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox; default-src 'none'",
};
const refuse = (body: string) => new Response(body, { status: 404, headers: INERT });

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ domain: string }> },
) {
  const { domain } = await params;
  /* Refused before any session or database work: a host that is not public is
     never worth a lookup, and this is the cheapest place to say so. */
  if (!isLogoHost(domain)) return refuse("Not found");

  /* Scoped even though a logo is not personal data, for two reasons: the
     preference that governs whether any outbound request may happen is
     per-user, and an unauthenticated endpoint that fetches an arbitrary
     attacker-chosen host is a server-side request forgery tool regardless of
     what it returns. `getLogo` reads the preference and does the fetch. */
  const result = await getLogo(sessionContext(await currentScope()), { domain });
  if (result.status === "disabled") return refuse("Disabled");
  if (result.status === "none") return refuse("Not found");
  const logo = result.logo;
  if (!RASTER.test(logo.contentType)) return refuse("Not found");

  return new Response(Buffer.from(logo.data, "base64"), {
    headers: {
      ...INERT,
      "content-type": logo.contentType,
      "cache-control": "public, max-age=86400, immutable",
    },
  });
}
