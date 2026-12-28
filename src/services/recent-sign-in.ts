import { isRecent, SIGN_IN_AGAIN, type SignInProof } from "@/lib/auth/recent-sign-in";
import { OperationRefused, PermissionDenied, type Ctx } from "./operation";

/* ---------------------------------------------------------------------------
   THE CHECK EVERY SENSITIVE ACCOUNT OPERATION MAKES FIRST (khipu-private#327).

   In the Service, not in a button: a hidden button stops nobody holding a stale
   tab, a second window, or a request that never came from the screen. The
   Operations that call this are the ones a person with a borrowed session could
   use to keep the account — the sign-in email, adding or removing a way in or a
   second step, and minting a token. The rest are left alone on purpose: a name
   is a label, a password reset proves the mailbox by itself, and revoking a token
   only takes access away. `lib/auth/recent-sign-in.ts` says what "recent" is.

   ONLY A SESSION IS ASKED, AND ANYTHING ELSE BUT A SCRIPT IS REFUSED. A SYSTEM
   Actor is a script acting for the operator, with no sign-in to be recent. A token
   never gets this far — every caller of this is session-only — and if one ever
   did, it is refused here too rather than waved through by default. An instance
   with no sign-in at all is not asked either: there is nothing to repeat, and it
   is how such an instance mints a token in the first place (ADR-0010).

   THIS DOES NOT ASK `APP_SESSION_OPERATIONS`. The question is not who may call the
   Operation, which its own guard answered, but who has a sign-in to be recent, and an
   App Session has none however it is listed.
--------------------------------------------------------------------------- */

/** A refusal whose remedy is to sign in again; adapters say so, and the page builds the link. */
export class SignInAgain extends OperationRefused {
  constructor() { super(SIGN_IN_AGAIN); }
}

export function assertRecentSignIn(ctx: Ctx, proof: SignInProof, now?: number): void {
  if (ctx.actor.kind === "SYSTEM") return;
  if (ctx.actor.kind !== "SESSION") throw new PermissionDenied("This can only be done from a signed-in session.");
  if (proof.auth === "off") return;
  if (!isRecent(proof.signedInAt, now)) throw new SignInAgain();
}
