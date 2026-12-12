/* ---------------------------------------------------------------------------
   SIGN-IN METHODS, AS A SERVICE (khipu-private#310, ADR-0014 decision 4): the ways a person can
   get into Khipu, read together and changed one at a time. EVERY OPERATION HERE IS
   `sessionOnly` AND NONE IS IN THE SPEC: `operation-parity.test.ts` names each with
   its reason. The screen calls them "sign-in methods"; the code calls the rows of
   `user_identities` Identities, and no screen says that word.

   TWO SOURCES, JOINED, AND ONE LIST TO NAME THEM. Khipu's `user_identities` says
   which provider subjects are this user (Google, an emailed code, a password). Auth0
   says what is behind a database subject: its passkeys, by device name and date, and
   whether a password is set. Neither is enough alone, so the list is read from both,
   and a failed Auth0 read makes the list `readable: false` rather than quietly
   shorter. Each passkey's app is then named from the committed AAGUID list
   (`lib/auth/passkey-providers.ts`, khipu-private#328), here and not in the browser, so the id
   itself never leaves the server.

   THE LAST METHOD IS REFUSED HERE, NOT IN THE BUTTON. `removeSignInMethod` recomputes
   the list itself and refuses to take away the only entry, and refuses when it cannot
   read the list at all: a screen that hid the button would not stop a second tab, a
   stale page, or a call that never came from the screen. It also refuses the method
   the caller is signed in with right now, because detaching it would sign the reader
   out into a brand-new empty Khipu.

   ADDING OR REMOVING A WAY IN ASKS FOR A RECENT SIGN-IN FIRST (khipu-private#327): linking a
   Google login of one's own to someone else's Khipu, or taking the owner's passkey
   away, is how a borrowed session becomes a kept account. A passkey is added
   through the SDK's routes rather than an Operation, so `proxy.ts` asks there.

   THE KEY OF A METHOD IS SERVER-MADE (`passkey:<owner>:<id>` or `identity:<sub>`) AND
   ONLY EVER LOOKED UP in the list built here. A key the client invented matches
   nothing and is refused; it is never parsed into a subject to act on.

   LINKING GOOGLE, AND WHY IT IS A SERVER-HELD INTENT. ADR-0014 joins two sign-ins by
   email only when both prove the same one. A person signed in is better proof than an
   email, so from here a Google sign-in may be attached to THIS user even with another
   address. That power must not be something a request can claim, so:

     1. `startGoogleLink` (a session) stores the SHA-256 of a random 256-bit secret
        with the user's id and a ten-minute expiry, and hands the secret to the adapter,
        which keeps it in an httpOnly cookie for the round trip to Google.
     2. `completeGoogleLink` runs when Google has sent the browser back. The session by
        then IS the Google one, so it does not know who started; the cookie's secret
        does. Redeeming DELETES the row in the statement that reads it, so a replay or a
        second tab finds nothing; an unknown, forged or expired secret finds nothing.
     3. Only then is the Google subject attached to the user who started it. A subject
        another user already holds is refused, never moved: that would hand one person's
        finances to another.

   `completeGoogleLink` takes an Actor and not a Ctx for step 2's reason, and refuses a
   token before it touches the intent. Nothing about the Google session is trusted
   beyond its subject: the intent, not the email, is the proof.

   THE MANAGEMENT API IS THE SAME SEAM AS THE ACCOUNT SERVICE'S (`management`), so a
   test replaces it once and no test of this repository reaches Auth0. The scopes used
   are the ones the account screen already needs: read:authentication_methods to list
   passkeys and delete:authentication_methods to remove one.
--------------------------------------------------------------------------- */
import { createHash, randomBytes } from "node:crypto";
import { globalScope, scopeFor } from "@/lib/scope";
import { ManagementError } from "@/lib/auth/management-core";
import { passkeyProvider, type PasskeyProvider } from "@/lib/auth/passkey-providers";
import type { AuthMethod } from "@/lib/auth/management";
import { canSetPassword, management, recordAccountChange } from "./account";
import { inTurn } from "./in-turn";
import type { SignInProof } from "@/lib/auth/recent-sign-in";
import { assertRecentSignIn } from "./recent-sign-in";
import {
  assertMay, defineOperation, OperationRefused, PermissionDenied, sessionContext, isFirstParty,
  type Actor, type Ctx,
} from "./operation";

/** How long a started link stays redeemable. Long enough to pick a Google account, short enough to be a handshake. */
export const LINK_INTENT_SECONDS = 10 * 60;

/** Auth0's name for the Google connection, and so the provider prefix of its subjects. */
export const GOOGLE_CONNECTION = "google-oauth2";

export type MethodKind = "passkey" | "google" | "password" | "email-code" | "other";

export type SignInMethod = {
  /** Server-made and opaque to the client; the only handle `removeSignInMethod` accepts. */
  key: string;
  kind: MethodKind;
  /** "Passkey", "Google", "Password", "Email codes": plain words, never a provider's. */
  label: string;
  /** The device name for a passkey, the address for Google and email codes. */
  detail: string | null;
  /** ISO time it was added, when the provider says. */
  addedAt: string | null;
  /** ISO time it was last used to sign in, when the provider says. */
  lastUsedAt: string | null;
  /** A passkey only: whether it syncs to the person's other devices. Null when nobody said. */
  syncs: boolean | null;
  /**
   * A passkey only: the app that holds it — "Google Password Manager", "1Password" —
   * with its icon (khipu-private#328). Resolved here from the authenticator id so the id itself
   * never reaches the browser; null when the id is missing, zero or unknown.
   */
  provider: PasskeyProvider | null;
  /** True for the method the reader is signed in with right now. */
  current: boolean;
  /** Whether it can be taken off at all, ignoring "is it the last one". */
  removable: boolean;
  /** When it cannot, why, in plain words. */
  whyNot: string | null;
};

export type SignInMethods = {
  methods: SignInMethod[];
  /** False when Auth0 could not be read: the list may be missing passkeys and nothing can be removed. */
  readable: boolean;
  /** Whether changing anything is possible on this instance. */
  canEdit: boolean;
  /** Whether "set a password" can work: false for a Khipu that only has emailed codes or Google. */
  canSetPassword: boolean;
  /**
   * Whether a password is among the methods READ. Decided here, once, because the
   * list also carries a placeholder of kind "password" when it could not be read,
   * and three callers telling the two apart three ways is how one of them got it
   * wrong — the screen used to parse the method's key, which is opaque to it.
   */
  hasPassword: boolean;
};

const providerOf = (sub: string): string => sub.split("|")[0] ?? sub;

/**
 * Whether a passkey syncs to the person's other devices, or null when the provider
 * did not say. BACKED UP IS THE FACT and the device type only the eligibility: a
 * `multi_device` credential may still not be backed up yet, so the type is read
 * only when the backup flag is missing, and only its "never leaves the device"
 * answer is trusted from it.
 */
function syncsOf(m: AuthMethod): boolean | null {
  if (typeof m.credential_backed_up === "boolean") return m.credential_backed_up;
  return m.credential_device_type === "single_device" ? false : null;
}

function sessionOnly(actor: Actor, name: string): void {
  if (!isFirstParty(actor)) {
    throw new PermissionDenied(`${name} can only be done from a signed-in session.`);
  }
}

const refusal = (e: unknown): OperationRefused =>
  new OperationRefused(e instanceof ManagementError ? e.message : "Something went wrong. Nothing was changed.");

/* --------------------------------- the list -------------------------------- */

/**
 * Join Khipu's sign-ins with what Auth0 can tell about each. Pure of the request: the
 * subject of the current session is an input, like everywhere in the account Service.
 */
async function gather(ctx: Ctx, currentSub: string | null): Promise<SignInMethods> {
  const identities = await ctx.scope.shared.identities.signInsOf(ctx.scope.userId);
  const canRead = management.enabled();
  let readable = true;
  let hasPassword = false;
  const methods: SignInMethod[] = [];

  for (const identity of identities) {
    const provider = providerOf(identity.sub);
    const current = identity.sub === currentSub;

    if (provider === "auth0") {
      /* A DATABASE SUBJECT: its passkeys and its password live at Auth0. */
      let listed: AuthMethod[] | null = null;
      if (canRead) {
        try { listed = await management.listAuthMethods(identity.sub); } catch { listed = null; }
      }
      if (listed === null) {
        readable = false;
        methods.push({
          key: `identity:${identity.sub}`, kind: "password", label: "Password or passkeys",
          detail: identity.email, addedAt: null, lastUsedAt: null, syncs: null, provider: null, current,
          removable: false, whyNot: "We could not read these just now, so they cannot be changed here yet.",
        });
        continue;
      }
      for (const m of listed) {
        if (m.type === "passkey") {
          methods.push({
            key: `passkey:${identity.sub}:${m.id}`, kind: "passkey", label: "Passkey",
            detail: m.name ?? null, addedAt: m.created_at ?? null, lastUsedAt: m.last_auth_at ?? null,
            syncs: syncsOf(m), provider: passkeyProvider(m.aaguid), current: false, removable: true, whyNot: null,
          });
        } else if (m.type === "password") {
          hasPassword = true;
          methods.push({
            key: `password:${identity.sub}`, kind: "password", label: "Password",
            detail: identity.email, addedAt: m.created_at ?? null, lastUsedAt: m.last_auth_at ?? null,
            syncs: null, provider: null, current, removable: false,
            whyNot: "A password cannot be removed here. Add another way to sign in and stop using it.",
          });
        }
      }
      continue;
    }

    const kind: MethodKind = provider === GOOGLE_CONNECTION ? "google" : provider === "email" ? "email-code" : "other";
    methods.push({
      key: `identity:${identity.sub}`, kind,
      label: kind === "google" ? "Google" : kind === "email-code" ? "Email codes" : "Another sign-in service",
      detail: identity.email, addedAt: null, lastUsedAt: null, syncs: null, provider: null, current,
      removable: !current,
      whyNot: current ? "You are signed in with this right now. Sign in another way first." : null,
    });
  }

  return { methods, readable, canEdit: canRead && readable, canSetPassword: await canSetPassword(ctx), hasPassword };
}

export const signInMethods = defineOperation({
  name: "signInMethods",
  permission: "khipu.profile.read",
  kind: "read",
  sessionOnly: true,
  run: (ctx: Ctx, input: { sub: string | null }): Promise<SignInMethods> => gather(ctx, input.sub),
});

/* -------------------------------- the writes ------------------------------- */

type Done = { message: string };

const META = { permission: "khipu.profile.write" as const, kind: "write" as const, sessionOnly: true as const };

/**
 * Take one sign-in method away. Refuses, in this order and before anything is changed:
 * a token; a method the list does not hold; a list it cannot read; the only method;
 * the method in use right now; a method that cannot be removed.
 */
export const removeSignInMethod = Object.assign(
  (ctx: Ctx, input: { sub: string | null; key: string; signIn: SignInProof }): Promise<Done> =>
    inTurn(ctx.scope.userId, () => removeOne(ctx, input)),
  { operationName: "removeSignInMethod", ...META },
);

/* ONE REMOVAL PER USER AT A TIME, in the queue second steps share (`inTurn`, in-turn.ts):
   the refusals above read the list and the delete comes after, and two removals of the
   last two methods would otherwise each see "two" and strip both. The Identity delete is
   ALSO guarded inside the port's transaction (`detach`), which is what holds across
   processes; the queue is what covers the passkeys within one. */

async function removeOne(ctx: Ctx, input: { sub: string | null; key: string; signIn: SignInProof }): Promise<Done> {
    sessionOnly(ctx.actor, "removeSignInMethod");
    assertMay(ctx, "removeSignInMethod", "khipu.profile.write");
    assertRecentSignIn(ctx, input.signIn);
    if (!management.enabled()) throw new OperationRefused("Changing how you sign in is not available on this instance.");

    const { methods, readable } = await gather(ctx, input.sub);
    if (!readable) {
      throw new OperationRefused("We could not read your sign-in methods just now, so nothing was removed. Try again in a moment.");
    }
    const target = methods.find((m) => m.key === input.key);
    if (!target) throw new OperationRefused("That sign-in method is not on your Khipu.");
    if (methods.length <= 1) {
      throw new OperationRefused(
        "This is the only way you can sign in. Add another one first, because removing it would lock you out.",
      );
    }
    if (target.current) {
      throw new OperationRefused("You are signed in with this right now. Sign in another way first, then remove it.");
    }
    if (!target.removable) throw new OperationRefused(target.whyNot ?? "That cannot be removed here.");

    if (target.kind === "passkey") {
      const [, owner, id] = target.key.split(":") as [string, string, string];
      try { await management.deleteAuthMethod(owner, id); } catch (e) { throw refusal(e); }
    } else {
      const sub = target.key.slice("identity:".length);
      const result = await ctx.scope.shared.identities.detach(ctx.scope.userId, sub);
      if (result === "last") {
        throw new OperationRefused(
          "This is the only way you can sign in. Add another one first, because removing it would lock you out.",
        );
      }
      if (result === "missing") throw new OperationRefused("That sign-in method is not on your Khipu.");
    }
    await recordAccountChange(ctx, { change: "sign-in-method-removed" });
    return { message: target.kind === "passkey" ? "Passkey removed." : `${target.label} removed.` };
}

/**
 * A passkey was enrolled through the SDK's own routes; record that it was. Called by the
 * proxy when the SDK answers the verify step with a success (X-2189e3ed8c), so the row is
 * written where the enrolment happens and not on a page's say-so.
 */
export const recordPasskeyAdded = Object.assign(
  async (ctx: Ctx): Promise<Done> => {
    sessionOnly(ctx.actor, "recordPasskeyAdded");
    assertMay(ctx, "recordPasskeyAdded", "khipu.profile.write");
    await recordAccountChange(ctx, { change: "sign-in-method-added" });
    return { message: "Passkey added." };
  },
  { operationName: "recordPasskeyAdded", ...META },
);

/**
 * The proxy's entry to `recordPasskeyAdded`: it holds a session's subject and no user, so the
 * subject is resolved and the context built HERE, in the layer that may build one. The proxy
 * used to import the scope and call `sessionContext` itself, around the Service (the import
 * guard now walks it). A subject that belongs to nobody records nothing.
 */
export async function recordPasskeyAddedFor(sub: string): Promise<void> {
  /* scope-audit: reaches the client directly because a subject is resolved to a user before a scope exists. */
  const owner = await globalScope().shared.identities.bySub(sub);
  if (owner) await recordPasskeyAdded(sessionContext(scopeFor(owner.id)));
}

const hashOf = (secret: string): string => createHash("sha256").update(secret).digest("hex");

/**
 * Begin linking Google to the signed-in user. Returns the secret, once, for the adapter
 * to keep in an httpOnly cookie; only its hash is stored.
 */
export const startGoogleLink = Object.assign(
  async (ctx: Ctx, input: { signIn: SignInProof; now?: number }): Promise<{ secret: string; expiresInSeconds: number }> => {
    sessionOnly(ctx.actor, "startGoogleLink");
    assertMay(ctx, "startGoogleLink", "khipu.profile.write");
    /* Linking someone else's Google is the quietest way to keep an account (khipu-private#327). */
    assertRecentSignIn(ctx, input.signIn);
    const now = input.now ?? Math.floor(Date.now() / 1000);
    const secret = randomBytes(32).toString("base64url");
    await ctx.scope.shared.identities.startLink(ctx.scope.userId, hashOf(secret), now + LINK_INTENT_SECONDS, now);
    await recordAccountChange(ctx, { change: "google-link-started" });
    return { secret, expiresInSeconds: LINK_INTENT_SECONDS };
  },
  { operationName: "startGoogleLink", ...META },
);

export type LinkOutcome =
  | { linked: true }
  | { linked: false; why: "not-google" | "no-intent" | "held-by-another" };

/**
 * Google has sent the browser back: attach its subject to the user who started the link.
 * Once it is redeemed the secret is spent whatever happens next, so a refusal cannot be
 * retried with it.
 *
 * THE SESSION IS CHECKED BEFORE THE INTENT IS REDEEMED (X-edc7a27576). The return route is a
 * GET and carries the SameSite=Lax cookies from another site, so a page the victim opens
 * mid-link could send them here with their own session, which is not Google's. Redeeming
 * first spent the intent and signed them out, and the real return then found nothing. A
 * session that is not Google's is not Auth0's answer to this link: it is refused with the
 * intent untouched. Auth0's own return cannot be told from an attacker's by `Sec-Fetch-Site`,
 * since it is cross-site too, which is why the check is on what the session IS.
 */
export const completeGoogleLink = Object.assign(
  async (
    actor: Actor, input: { secret: string | null; sub: string; email?: string | null; emailVerified?: boolean; now?: number },
  ): Promise<LinkOutcome> => {
    sessionOnly(actor, "completeGoogleLink");
    if (!input.secret) return { linked: false, why: "no-intent" };
    if (providerOf(input.sub) !== GOOGLE_CONNECTION) return { linked: false, why: "not-google" };
    const now = input.now ?? Math.floor(Date.now() / 1000);
    /* scope-audit: reaches the client directly because the session at this
       point is the GOOGLE one and names no user yet; the intent names the user. */
    const { shared } = globalScope();
    const userId = await shared.identities.redeemLink(hashOf(input.secret), now);
    if (userId === undefined) return { linked: false, why: "no-intent" };

    const owner = await shared.identities.bySub(input.sub);
    if (owner) return owner.id === userId ? { linked: true } : { linked: false, why: "held-by-another" };

    await shared.identities.attach(userId, {
      sub: input.sub, email: input.email?.trim() || null, emailVerified: input.emailVerified === true,
    });
    await recordAccountChange(sessionContext(scopeFor(userId)), { change: "sign-in-method-added" });
    return { linked: true };
  },
  { operationName: "completeGoogleLink", ...META },
);
