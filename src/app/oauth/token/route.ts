import { readBody } from "@/api/body";
import { ApiProblem } from "@/api/problem";
import { INVALID_GRANT, parseTokenRequest, type OAuthError } from "@/lib/auth/app-handoff";
import { signInProvider } from "@/lib/auth/current";
import { exchangeAppCode, refreshAppSession } from "@/services/app-sessions";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   A CODE OR A REFRESH TOKEN IN, A NEW PAIR OF TOKENS OUT (ADR-0045).

   IT READS NO COOKIE AND NO `Authorization`. What it is sent is the whole proof, which
   is why `proxy.ts` lets this one exact path past the sign-in redirect, and why a form
   posted here by another site gains nothing: it would have to hold the secret already.

   IT SPEAKS RFC 6749's JSON, NOT Problem JSON, and so sits outside `/api` and the spec:
   an OAuth library reads `{ error }` and would make nothing of a Problem.
--------------------------------------------------------------------------- */

/* The largest real request is a code, a verifier and a redirect, under 1 KB. Anyone can
   post here, so the body is capped as it is read. */
const MAX_BODY_BYTES = 8 * 1024;

const FORM = "application/x-www-form-urlencoded";
const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", pragma: "no-cache" } });
const refuse = (e: OAuthError) => json(400, { error: e.error, error_description: e.description });

export async function POST(request: Request): Promise<Response> {
  const media = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (media !== FORM) return refuse({ error: "invalid_request", description: `The body must be ${FORM}.` });

  let body: string;
  try {
    body = new TextDecoder().decode(await readBody(request, MAX_BODY_BYTES));
  } catch (e) {
    if (e instanceof ApiProblem) return refuse({ error: "invalid_request", description: "The body is too large." });
    throw e;
  }
  const asked = parseTokenRequest(new URLSearchParams(body));
  if ("error" in asked) return refuse(asked);

  const { mode } = signInProvider();
  const tokens = asked.grant === "authorization_code"
    ? await exchangeAppCode({ code: asked.code, verifier: asked.verifier, mode })
    : await refreshAppSession({ refreshToken: asked.refreshToken, mode });
  if (!tokens) return refuse(INVALID_GRANT);

  return json(200, {
    access_token: tokens.accessToken, token_type: "Bearer", expires_in: tokens.expiresIn,
    refresh_token: tokens.refreshToken,
  });
}
