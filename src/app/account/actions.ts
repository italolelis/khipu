"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { currentAuth0Sub, currentScope, currentSignInProof } from "@/lib/auth/current";
import {
  accountOverview as overview, changeEmail as changeEmailOp, changeName as changeNameOp,
  removeTwoFactor as removeTwoFactorOp, requestPasswordReset as requestPasswordResetOp,
  startTwoFactorEnrolment as startEnrolmentOp,
} from "@/services/account";
import { OperationRefused, sessionContext } from "@/services/operation";
import { SignInAgain } from "@/services/recent-sign-in";
import {
  recordPasskeyAdded as recordPasskeyAddedOp, removeSignInMethod as removeSignInMethodOp,
  startGoogleLink as startGoogleLinkOp,
} from "@/services/sign-in-methods";
import { LINK_COOKIE, googleLoginUrl } from "@/lib/auth/link-google";

/* ---------------------------------------------------------------------------
   ADAPTERS NOW (khipu-private#257): each resolves the session and the Auth0 subject, calls the
   Operation in `src/services/account.ts` as a SESSION Actor and turns a refusal
   into the `{ ok, message }` the card reads. Auth0 is the source of truth, every
   write goes there first and mirrors locally only on success, and no token can
   reach any of it; all of that is the Service's, and its header says why.
--------------------------------------------------------------------------- */

/** A refusal, and whether its remedy is to sign in again (khipu-private#327); the page builds the link. */
type Refused = { ok: false; message: string; reauth?: true };
type Result = { ok: true; message: string } | Refused;

/** A refusal is an answer for the reader; anything else is a bug and propagates. */
const failed = (e: unknown): Refused => {
  if (e instanceof SignInAgain) return { ok: false, message: e.message, reauth: true as const };
  if (e instanceof OperationRefused) return { ok: false, message: e.message };
  throw e;
};

export async function accountOverview() {
  const scope = await currentScope();
  return overview(sessionContext(scope), { sub: await currentAuth0Sub() });
}

export async function changeName(name: string): Promise<Result> {
  const scope = await currentScope();
  try {
    const r = await changeNameOp(sessionContext(scope), { sub: await currentAuth0Sub(), name });
    revalidatePath("/account");
    return { ok: true, message: r.message };
  } catch (e) {
    return failed(e);
  }
}

export async function changeEmail(email: string): Promise<Result> {
  const scope = await currentScope();
  try {
    const r = await changeEmailOp(sessionContext(scope), {
      sub: await currentAuth0Sub(), email, signIn: await currentSignInProof(),
    });
    revalidatePath("/account");
    return { ok: true, message: r.message };
  } catch (e) {
    return failed(e);
  }
}

export async function requestPasswordReset(): Promise<Result> {
  const scope = await currentScope();
  try {
    const r = await requestPasswordResetOp(sessionContext(scope), { sub: await currentAuth0Sub() });
    return { ok: true, message: r.message };
  } catch (e) {
    return failed(e);
  }
}

/** Start enrolling a factor. Returns a one-time Auth0 URL to redirect to. */
export async function startTwoFactorEnrolment(): Promise<{ ok: true; url: string } | Refused> {
  // The session is resolved BEFORE a ticket is issued: refuse an unauthenticated request.
  const scope = await currentScope();
  try {
    const r = await startEnrolmentOp(sessionContext(scope), {
      sub: await currentAuth0Sub(), signIn: await currentSignInProof(),
    });
    return { ok: true, url: r.url };
  } catch (e) {
    return failed(e);
  }
}

/** Take one way of signing in away. The Service refuses the last one, and the one in use. */
export async function removeSignInMethod(key: string): Promise<Result> {
  const scope = await currentScope();
  try {
    const r = await removeSignInMethodOp(sessionContext(scope), {
      sub: await currentAuth0Sub(), key, signIn: await currentSignInProof(),
    });
    revalidatePath("/account");
    return { ok: true, message: r.message };
  } catch (e) {
    return failed(e);
  }
}

/** The browser saved a passkey; write it in the audit log. The saving itself is the SDK's. */
export async function passkeyAdded(): Promise<Result> {
  const scope = await currentScope();
  try {
    const r = await recordPasskeyAddedOp(sessionContext(scope));
    revalidatePath("/account");
    return { ok: true, message: r.message };
  } catch (e) {
    return failed(e);
  }
}

/**
 * Start linking Google. The secret goes into an httpOnly cookie and nowhere else: the
 * address returned carries no proof, so a copied link links nothing. See the Service.
 */
export async function startGoogleLink(): Promise<{ ok: true; url: string } | Refused> {
  const scope = await currentScope();
  try {
    const r = await startGoogleLinkOp(sessionContext(scope), { signIn: await currentSignInProof() });
    (await cookies()).set(LINK_COOKIE, r.secret, {
      httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
      path: "/account", maxAge: r.expiresInSeconds,
    });
    return { ok: true, url: googleLoginUrl() };
  } catch (e) {
    return failed(e);
  }
}

/** Remove an enrolled factor. The Service refuses the last real one. */
export async function removeTwoFactor(methodId: string): Promise<Result> {
  const scope = await currentScope();
  try {
    const r = await removeTwoFactorOp(sessionContext(scope), {
      sub: await currentAuth0Sub(), methodId, signIn: await currentSignInProof(),
    });
    revalidatePath("/account");
    return { ok: true, message: r.message };
  } catch (e) {
    return failed(e);
  }
}
