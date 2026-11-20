/* ---------------------------------------------------------------------------
   Does a sign-in belong to someone Khipu already knows? (khipu-private#304)

   ONE PURE FUNCTION, because the decision is the dangerous part and everything
   around it is plumbing. Joining a second sign-in method onto a user hands that
   sign-in the whole of their finances, so the rule is narrow and lives where a
   table of cases can pin it.

   THE RULE: join only when BOTH emails are verified by the provider and equal.
   Either side unverified is a takeover waiting to happen — Auth0's database
   connection lets anyone register `ada@example.test` without owning the inbox,
   and an unverified claim that joined would read Ada's accounts. So:

     incoming email unverified (or absent)  -> wait. No user is created either:
                                               a row for an address nobody has
                                               proved they own is a squat on it.
     an existing Identity unverified        -> it does not vouch for the email,
                                               so it cannot be joined onto.
     verified and equal, case-insensitive   -> join.
     anything else                          -> a new user.

   `existing` is the Identities of ONE candidate user, found by the caller; the
   function re-checks the email itself rather than trusting that selection,
   because a caller bug here is the takeover.
--------------------------------------------------------------------------- */

import type { SignInIdentity } from "@/domain/identity";

export type { SignInIdentity };

export type IdentityDecision =
  | { kind: "join" }
  | { kind: "new" }
  /** The email is unconfirmed: sign nobody in, create nothing. */
  | { kind: "wait" };

/** The comparison key for an email. Case-insensitive and trimmed, nothing cleverer. */
export function normaliseEmail(email: string | null | undefined): string | null {
  const trimmed = email?.trim().toLowerCase();
  return trimmed ? trimmed : null;
}

export function decideIdentity(
  existing: readonly SignInIdentity[], incoming: SignInIdentity,
): IdentityDecision {
  const email = normaliseEmail(incoming.email);
  if (email === null || !incoming.emailVerified) return { kind: "wait" };

  const vouched = existing.some((e) => e.emailVerified && normaliseEmail(e.email) === email);
  return vouched ? { kind: "join" } : { kind: "new" };
}
