/* ---------------------------------------------------------------------------
   Where "Continue with Google" and "Use a password" go. khipu-private#306.

   BOTH HAND OFF THROUGH THE SDK'S OWN `/auth/login`, which forwards every query
   parameter it does not use to Auth0's `/authorize`. So `connection` skips the
   chooser and goes straight to that way in, and `screen_hint=signup` opens the
   password form on its sign-up screen. Nothing here touches a password: Khipu
   never receives one (ADR-0014).

   BUILT ON THE SERVER AND PASSED DOWN, because the database connection's name is
   an environment variable (`AUTH0_DB_CONNECTION`, the same one `management.ts`
   reads) and a client component cannot see it.
--------------------------------------------------------------------------- */

export interface Handoffs { google: string; password: string }

const GOOGLE_CONNECTION = process.env.AUTH0_GOOGLE_CONNECTION ?? "google-oauth2";
const DB_CONNECTION = process.env.AUTH0_DB_CONNECTION ?? "Username-Password-Authentication";

export function handoffs(mode: "login" | "signup", returnTo: string): Handoffs {
  const link = (extra: Record<string, string>) =>
    `/auth/login?${new URLSearchParams({ ...extra, returnTo })}`;
  return {
    google: link({ connection: GOOGLE_CONNECTION }),
    password: link({
      connection: DB_CONNECTION,
      ...(mode === "signup" ? { screen_hint: "signup" } : {}),
    }),
  };
}
