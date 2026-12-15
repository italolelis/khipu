/* ---------------------------------------------------------------------------
   What the Google link's round trip shares between the action that starts it and
   the route that finishes it (khipu-private#310). The logic is `src/services/sign-in-methods.ts`;
   this is only where they agree on a name.
--------------------------------------------------------------------------- */

/** The httpOnly cookie that carries the link's secret. Scoped to /account, where the return route lives. */
export const LINK_COOKIE = "khipu_link";

/** Where Auth0 sends the browser once Google has answered. */
export const LINK_RETURN = "/account/link-google";

/**
 * Auth0's sign-in, forced to Google and to ask for the Google login again. `prompt=login`
 * stops a browser that is already signed in to one Google login from silently using it.
 */
export function googleLoginUrl(): string {
  const params = new URLSearchParams({ connection: "google-oauth2", prompt: "login", returnTo: LINK_RETURN });
  return `/auth/login?${params}`;
}

/** What the account page says once the browser is back, from `?link=`. */
export const LINK_DONE = "Google added. You can now sign in with it.";

/* ---------------------------------------------------------------------------
   WHAT TO DO WHEN GOOGLE HAS ANSWERED (khipu-private#303 review). Pure, so the one decision that
   used to sign people out by accident can be tested without a request.

   THE OLD ROUTE SIGNED OUT ON ANY REFUSAL, including "there was no link to finish".
   A signed-in person whose browser reached `/account/link-google` with no intent (a
   top-level GET from another site rides the SameSite=Lax session cookie) was logged
   out, silently. With no intent nothing has changed and the session is whoever it
   was, so the answer is a quiet message on /account and the session stays.

   A SESSION THAT IS NOT GOOGLE'S is refused before the intent is redeemed, and signs nobody
   out (X-edc7a27576): it is a top-level GET from another site, not Auth0's answer.

   A REFUSAL AFTER THE INTENT WAS SPENT is different: the session now is Google's and
   is attached to nobody of ours, so keeping it would mint a new empty Khipu on the
   next page and look like data loss. That one signs out, and says why on the page
   they land on (`/login`, through `LINK_NOTICE_COOKIE`, because Auth0's logout only
   returns to URLs the tenant allows and `/` is the one that is).
--------------------------------------------------------------------------- */

import type { LinkOutcome } from "@/services/sign-in-methods";

/** Short-lived, read by /login, so a refusal that ended the session still gets explained. */
export const LINK_NOTICE_COOKIE = "khipu_notice";
export const LINK_NOTICE_VALUE = "link-refused";

export const LINK_REFUSED_QUIET =
  "Google was not added. That link had run out of time or was not started from this page. Choose Add Google to try again.";
export const LINK_REFUSED_SIGNED_OUT =
  "Google was not added, and you were signed out. Sign in the way you usually do, then choose Add Google to try again.";

export type LinkDestination = { to: string; signOut: boolean };

export function linkDestination(outcome: LinkOutcome): LinkDestination {
  if (outcome.linked) return { to: "/account/security?link=done", signOut: false };
  /* "not-google" is refused BEFORE the intent is redeemed (X-edc7a27576): the session is whoever it
     was, and signing it out would let any other site end a person's session with a link. */
  if (outcome.why === "no-intent" || outcome.why === "not-google") {
    return { to: "/account/security?link=refused", signOut: false };
  }
  return { to: "/auth/logout", signOut: true };
}

/**
 * Whether the outcome consumed the pending intent, and so its cookie. A session that is not
 * Google's consumed nothing, and clearing the cookie anyway let another site cancel a link
 * the person was in the middle of: the real return then arrived with no secret.
 */
export function intentSpent(outcome: LinkOutcome): boolean {
  return outcome.linked || outcome.why !== "not-google";
}
