import type { Identities } from "@/domain/identity";
import { globalScope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   HAS THIS CREDENTIAL BEEN ENDED? (ADR-0040)

   Every credential Khipu accepts is stateless: the Auth0 SDK's session cookie,
   the OIDC adapter's sealed cookie and an Auth0 access token each carry their
   own proof and no server record. Before ADR-0040 nothing could end one early,
   so removing an intruder's passkey, resetting the password or detaching a
   Google login left a copied cookie working for up to three days.

   A user now has ONE moment, `sessions_valid_after`, before which none of their
   credentials counts. Every account-security change raises it to now. A
   credential states when it was issued (the cookie's `createdAt`, the token's
   `iat`), and one issued before the cutoff is ended.

   ONE RULE, `isEnded`, PURE, used by every door that has already found the user:
   `sign-in.ts` on the read every request makes (`identities.bySub`, which carries
   the cutoff so the check costs no query) and `api/authenticate.ts` on the same
   read. `credentialEnded` is for the one door that has not found the user yet,
   the proxy, which signs an ended session out before any page runs.

   A CREDENTIAL THAT CANNOT SAY WHEN IT WAS ISSUED IS ENDED once there is a
   cutoff: it cannot show it postdates it, and refusing is the side that fails
   closed. Before anything has been ended (`null`) nothing changes for it.

   STRICTLY BEFORE. A credential issued in the same second as the cutoff stands,
   so the owner who signs in again straight after ending everything is not
   ended with the rest. An intruder issued a credential in that one second is
   the cost, and it needs the owner's sign-in in that same second.
--------------------------------------------------------------------------- */

/** Whether a credential issued at `issuedAt` (seconds) is ended by this cutoff. */
export function isEnded(sessionsValidAfter: number | null | undefined, issuedAt: number | null | undefined): boolean {
  if (sessionsValidAfter === null || sessionsValidAfter === undefined) return false;
  if (typeof issuedAt !== "number" || !Number.isFinite(issuedAt)) return true;
  return issuedAt < sessionsValidAfter;
}

/**
 * Whether the user this subject signs in as has ended credentials issued at `issuedAt`.
 * A subject attached to nobody is not ended here: there is no cutoff to compare with,
 * and what happens to it is sign-in's decision (`sign-in.ts`), not this one's.
 */
export async function credentialEnded(
  sub: string, issuedAt: number | null | undefined,
  /** A seam for tests that need a store of their own. */
  identities?: Identities,
): Promise<boolean> {
  /* scope-audit: reaches the client directly because a subject is resolved to a user
     before a scope exists, which is what this asks about. One indexed read. */
  const owner = await (identities ?? globalScope().shared.identities).bySub(sub);
  return owner !== undefined && isEnded(owner.sessionsValidAfter, issuedAt);
}
