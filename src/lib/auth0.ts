import { Auth0Client } from "@auth0/nextjs-auth0/server";
import { resolveAuthConfig } from "@/lib/auth/config";
import { sessionClientOptions } from "@/lib/auth/domains";

/* ---------------------------------------------------------------------------
   The Auth0 client.

   Configuration comes entirely from the environment — AUTH0_DOMAIN,
   AUTH0_CLIENT_ID, AUTH0_CLIENT_SECRET, AUTH0_SECRET, APP_BASE_URL — so this
   file holds no secrets and needs none.

   Auth0 is OPTIONAL, deliberately. Khipu is designed as if hosted and operated
   self-hosted; a single person running it on their laptop should not have to
   stand up an identity provider to see their own money. When the variables are
   absent the app falls back to the sole-user scope (see lib/auth/current.ts),
   and every query is scoped exactly as tightly either way — unless a generic
   OIDC provider is configured instead (ADR-0018). Which of the three it is, is
   decided once, in `lib/auth/config.ts`; `authEnabled` is that answer read here.

   SIGN-IN GOES THROUGH AUTH0_CUSTOM_DOMAIN WHEN IT IS SET, and AUTH0_DOMAIN stays
   the tenant's own domain for everything else. Passkeys need the first and the
   Management API refuses the second (khipu-private#323); `lib/auth/domains.ts` says why.
--------------------------------------------------------------------------- */

/** AUTH0 ONLY: false under OIDC too. "Does anyone sign in?" is `hasSignInProvider()`. */
export const authEnabled = resolveAuthConfig().mode === "auth0";

/* BUILT ON FIRST USE, NOT AT MODULE EVALUATION. The SDK's constructor prints a
   "Not all required options were provided" warning for every variable it cannot
   find, and the module is evaluated in every server bundle, so a self-hosted
   install with no Auth0 at all logged three warnings per request under
   `next dev`. Every caller already checks `authEnabled` first, so on that path
   nothing below ever runs and the client is never built. The two methods are
   the whole surface Khipu uses; a test mocks exactly this shape. */
let client: Auth0Client | undefined;
const instance = () => (client ??= new Auth0Client(sessionClientOptions()));

export const auth0: Pick<Auth0Client, "getSession" | "middleware"> = {
  getSession: ((...args: Parameters<Auth0Client["getSession"]>) =>
    instance().getSession(...args)) as Auth0Client["getSession"],
  middleware: (request) => instance().middleware(request),
};
