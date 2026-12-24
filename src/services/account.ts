/* ---------------------------------------------------------------------------
   THE ACCOUNT, AS A SERVICE (khipu-private#257, ADR-0009, ADR-0010): the sign-in details and
   the security of them. EVERY OPERATION HERE IS `sessionOnly` AND NONE IS IN THE
   SPEC. `operation-parity.test.ts` names each with its reason.

   WHY EVEN THE READ. `accountOverview` is a read, but what it reads is the
   inventory a thief would choose from: which second factors are enrolled, which
   identities sign in, when. `listTokens` is withheld for the same reason and this
   follows it. It also needs the signed-in session's Auth0 subject, which a token
   does not have, so over HTTP there is no honest answer to give.

   TWO STORES HOLD A NAME AND AN EMAIL (see the action this replaces). Auth0 is
   the identity; Khipu keeps a local copy so a page can say "signed in as" without
   a round trip. EVERY WRITE GOES TO AUTH0 FIRST AND MIRRORS LOCALLY ONLY ON
   SUCCESS: the reverse leaves the app showing an address you cannot sign in with,
   with no error anywhere. Under OIDC (ADR-0018) there is no Auth0 subject, so only
   the name is written, and only locally: the email is the provider's to change.

   THE TOKEN IS REFUSED BEFORE AUTH0 IS CONTACTED, the way `connectSource` refuses
   before the bank is. These are callable wrappers rather than `defineOperation`
   writes for the same reason it is: a Management API call inside the write's
   transaction would hold the database's one writer for as long as Auth0 takes, so
   the call comes first and `recordAccountChange` (a real sessionOnly write) puts
   the local mirror and the audit row in a transaction of their own. A refusal by
   Auth0 therefore leaves neither.

   THE SUBJECT IS AN INPUT. The adapter holds the session and passes
   `currentAuth0Sub()`; a Service that read a request for itself would work, in a
   test, for whichever session happened to be on the thread.

   THE MANAGEMENT API IS A SEAM, `management`, exported so a test replaces it: no
   test of this repository reaches Auth0, and the real module reads its tenant
   from the environment at import.

   A RECENT SIGN-IN IS ASKED FIRST (khipu-private#327) by the three that could keep the account
   for someone holding a borrowed session: the email, and setting up or removing a
   second step. The name and the reset link are not asked; `recent-sign-in.ts`
   says why.

   REMOVING A SECOND FACTOR REFUSES THE LAST ONE. With two-factor required at the
   tenant, deleting the only real factor leaves an account nobody can sign in to,
   and the point of this design is that an operator cannot impersonate the owner
   to fix it. Recovery codes do not count: they are the escape hatch, not a way in.
--------------------------------------------------------------------------- */
import { authEnabled } from "@/lib/auth0";
import { nowSeconds } from "@/lib/clock";
import { managementEnabled, ManagementError } from "@/lib/auth/management-core";
import type { Auth0User, AuthMethod } from "@/lib/auth/management";
import {
  assertMay, defineOperation, OperationRefused, PermissionDenied, isFirstParty, type Ctx,
} from "./operation";
import type { SignInProof } from "@/lib/auth/recent-sign-in";
import { assertRecentSignIn } from "./recent-sign-in";
import { inTurn } from "./in-turn";
import { applyTransferNetting } from "./transactions";
import { revokeAllTokens } from "./tokens";

/* LOADED ON FIRST USE, because `management.ts` is `server-only` and a module that
   cannot be imported by a test cannot be a static dependency of one: a test that
   replaces every member below never loads it. */
const api = () => import("@/lib/auth/management");

/** The outbound calls and nothing else. A test replaces members of this object. */
export const management = {
  authEnabled: (): boolean => authEnabled,
  enabled: (): boolean => managementEnabled,
  getUser: async (sub: string): Promise<Auth0User> => (await api()).getAuth0User(sub),
  updateName: async (sub: string, name: string): Promise<unknown> => (await api()).updateAuth0Name(sub, name),
  updateEmail: async (sub: string, email: string): Promise<unknown> => (await api()).updateAuth0Email(sub, email),
  sendPasswordReset: async (email: string): Promise<void> => (await api()).sendPasswordReset(email),
  listAuthMethods: async (sub: string): Promise<AuthMethod[]> => (await api()).listAuthMethods(sub),
  deleteAuthMethod: async (sub: string, id: string): Promise<void> => (await api()).deleteAuthMethod(sub, id),
  createEnrollmentTicket: async (sub: string): Promise<{ ticket_id: string; ticket_url: string }> =>
    (await api()).createEnrollmentTicket(sub),
};

/**
 * A SECOND STEP, as opposed to a way in (F-0b956b3f3e). Auth0 lists both from one endpoint;
 * a passkey and the password are sign-in methods (khipu-private#310), removed through
 * `removeSignInMethod` and its guards, and never counted or deleted as a second step.
 */
export const isSecondFactor = (m: { type: string }): boolean => m.type !== "passkey" && m.type !== "password";

export type Factor = {
  id: string; type: string; name: string | null; createdAt: string | null; lastUsedAt: string | null;
};

export type AccountOverview = {
  factors: Factor[];
  factorsReadable: boolean;
  email: string | null;
  name: string | null;
  emailVerified: boolean | null;
  lastLogin: string | null;
  /** AUTH0 ONLY, like `lib/auth0.ts`'s `authEnabled`: false under OIDC, whose account page is `ManagedProfile`. */
  authEnabled: boolean;
  canEdit: boolean;
  /** Whether a reset email can set a password: only a database sign-in has one to set. */
  canSetPassword: boolean;
  problem: string | null;
};

/**
 * WHETHER A PASSWORD CAN BE SET FOR THIS PERSON AT ALL (khipu-private#303 review).
 *
 * A reset email works on Auth0's DATABASE connection (`auth0|…`) and does nothing for a
 * Khipu that only ever signed in with emailed codes (`email|…`) or Google: there is no
 * database user for the link to act on, and Auth0 says nothing either way. Offering the
 * button anyway sends a person to wait for an email that never comes. A passkey is held
 * by a database user, so a passkey person CAN set one.
 */
export async function canSetPassword(ctx: Ctx): Promise<boolean> {
  const signIns = await ctx.scope.shared.identities.signInsOf(ctx.scope.userId);
  return signIns.some((i) => i.sub.startsWith("auth0|"));
}

/** What Auth0 said, as a refusal a reader can act on; anything else says nothing was changed. */
function refusal(e: unknown): OperationRefused {
  return new OperationRefused(
    e instanceof ManagementError ? e.message : "Something went wrong. Nothing was changed.",
  );
}

/** The Actor check on its own, FIRST: a token must not cause an outbound call. */
function sessionOnly(ctx: Ctx, name: string): void {
  if (!isFirstParty(ctx.actor)) {
    throw new PermissionDenied(`${name} can only be done from a signed-in session.`);
  }
}

/* --------------------------------- the read -------------------------------- */

export const accountOverview = defineOperation({
  name: "accountOverview",
  permission: "khipu.profile.read",
  kind: "read",
  sessionOnly: true,
  run: async (ctx: Ctx, input: { sub: string | null }): Promise<AccountOverview> => {
    const local = await ctx.scope.store.users.current();
    const id = input.sub;
    const reachable = management.enabled();

    /* The local row is enough to render the screen. The Auth0 read adds
       verification state and the identity list, and is allowed to fail: an
       expired M2M grant should grey out the controls, not blank the page. */
    let remote: Awaited<ReturnType<typeof management.getUser>> | null = null;
    let problem: string | null = null;
    if (id && reachable) {
      try { remote = await management.getUser(id); }
      catch (e) { problem = e instanceof ManagementError ? e.message : "Your sign-in settings could not be reached just now."; }
    }

    /* A separate read, so it can be missing while the rest works: an unauthorised
       read here must grey out the 2FA panel, not blank the account screen. */
    let factors: AuthMethod[] | null = null;
    if (id && reachable) {
      try { factors = await management.listAuthMethods(id); } catch { factors = null; }
    }

    return {
      /* PASSKEYS AND THE PASSWORD ARE SIGN-IN METHODS (khipu-private#310), shown in their own section. */
      factors: (factors ?? []).filter(isSecondFactor).map((f) => ({
        id: f.id, type: f.type, name: f.name ?? null,
        createdAt: f.created_at ?? null, lastUsedAt: f.last_auth_at ?? null,
      })),
      factorsReadable: factors !== null,
      email: remote?.email ?? local?.email ?? null,
      name: remote?.name ?? local?.name ?? null,
      emailVerified: remote?.email_verified ?? null,
      lastLogin: remote?.last_login ?? null,
      authEnabled: management.authEnabled(),
      canEdit: Boolean(id && reachable),
      canSetPassword: await canSetPassword(ctx),
      problem,
    };
  },
});

/* ------------------------------ the local record --------------------------- */

export type AccountChange =
  | { change: "name"; name: string }
  | { change: "email"; email: string }
  | {
    change: "password-reset" | "two-factor-enrolment" | "two-factor-removal"
      /* khipu-private#310, written by `sign-in-methods.ts`. */
      | "sign-in-method-added" | "sign-in-method-removed" | "google-link-started"
      /* ADR-0040. */
      | "signed-out-everywhere";
  };

/**
 * THE CHANGES THAT END ACCESS (ADR-0040): each is what an owner does to throw someone
 * out, so each ends every credential issued before it, this device's session included,
 * and revokes every token. Adding a way in (an enrolment, a passkey, a Google link) is
 * not here: it ends nobody, and signing the owner out for it would only teach them to
 * dread the button.
 */
const ENDS_ACCESS: ReadonlySet<AccountChange["change"]> = new Set([
  "email", "password-reset", "two-factor-removal", "sign-in-method-removed", "signed-out-everywhere",
]);

/**
 * Mirror a change Auth0 has accepted, and say so in the audit log.
 *
 * `users.ensure` is the mirror and not a raw UPDATE (khipu-private#147): it already writes
 * only the field supplied without blanking the rest, which is the rule a second
 * login with fewer claims than the first must obey. The target names the KIND of
 * change and never the new value: an address does not belong in a log that is
 * shown and exported.
 */
export const recordAccountChange = defineOperation({
  name: "recordAccountChange",
  permission: "khipu.profile.write",
  kind: "write",
  sessionOnly: true,
  target: (i: AccountChange) => `account:${i.change}`,
  run: async (ctx: Ctx, input: AccountChange): Promise<{ change: AccountChange["change"] }> => {
    if (input.change === "name") await ctx.scope.store.users.ensure({ name: input.name });
    if (input.change === "email") await ctx.scope.store.users.ensure({ email: input.email });
    /* ONE TRANSACTION WITH THE AUDIT ROW, so the log never says "removed" for a change
       whose credentials were not ended, and a failed end leaves no row claiming it. */
    if (ENDS_ACCESS.has(input.change)) {
      const at = nowSeconds();
      await ctx.scope.store.users.endSessions(at);
      await revokeAllTokens(ctx, { at });
    }
    return { change: input.change };
  },
});

type Done = { message: string };

/* --------------------------------- the writes ------------------------------ */

export const changeName = Object.assign(
  async (ctx: Ctx, input: { sub: string | null; name: string }): Promise<Done> => {
    sessionOnly(ctx, "changeName");
    assertMay(ctx, "changeName", "khipu.profile.write");
    const trimmed = input.name.trim();
    if (!trimmed) throw new OperationRefused("A name cannot be empty.");
    if (trimmed.length > 100) throw new OperationRefused("That name is too long.");
    try {
      if (input.sub && management.enabled()) await management.updateName(input.sub, trimmed);
    } catch (e) { throw refusal(e); }
    await recordAccountChange(ctx, { change: "name", name: trimmed });
    /* THE NAME IS AN INPUT TO NETTING (ADR-0008), AND THIS IS THE EVENT THAT
       CHANGES IT. `findTransfers` corroborates a pair when both legs name the
       owner, and a broker-to-broker pair inside one institution needs it outright;
       with no owner name on file neither can hold, so every pair that waited for a
       name stays un-netted until some later import happens to re-run the pass.
       Rebuilt, not additive (ADR-0029): a name that no longer matches un-flags the
       own-name legs and un-nets the pairs it alone corroborated. */
    await applyTransferNetting(ctx, undefined);
    return { message: "Name updated." };
  },
  { operationName: "changeName", permission: "khipu.profile.write" as const, kind: "write" as const, sessionOnly: true },
);

export const changeEmail = Object.assign(
  async (ctx: Ctx, input: { sub: string | null; email: string; signIn: SignInProof }): Promise<Done> => {
    sessionOnly(ctx, "changeEmail");
    assertMay(ctx, "changeEmail", "khipu.profile.write");
    /* The address is how recovery works: a borrowed session must not move it (khipu-private#327). */
    assertRecentSignIn(ctx, input.signIn);
    const trimmed = input.email.trim().toLowerCase();
    /* Deliberately loose. Anything stricter rejects addresses that are legal and
       in use; the verification mail is what actually proves the address works. */
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) {
      throw new OperationRefused("That does not look like an email address.");
    }
    if (!input.sub || !management.enabled()) {
      throw new OperationRefused("Changing your email is not available on this Khipu.");
    }
    try { await management.updateEmail(input.sub, trimmed); } catch (e) { throw refusal(e); }
    await recordAccountChange(ctx, { change: "email", email: trimmed });
    return {
      message: `A confirmation was sent to ${trimmed}. Until you click it, keep signing in with your old address.`,
    };
  },
  { operationName: "changeEmail", permission: "khipu.profile.write" as const, kind: "write" as const, sessionOnly: true },
);

export const requestPasswordReset = Object.assign(
  async (ctx: Ctx, input: { sub: string | null }): Promise<Done> => {
    sessionOnly(ctx, "requestPasswordReset");
    assertMay(ctx, "requestPasswordReset", "khipu.profile.write");
    if (management.authEnabled() && !(await canSetPassword(ctx))) {
      throw new OperationRefused(
        "A password cannot be set for a Khipu that signs in only with emailed codes or Google. Keep using those, or add a passkey.",
      );
    }
    const local = await ctx.scope.store.users.current();
    const fromAuth0 = input.sub && management.enabled()
      ? (await management.getUser(input.sub).catch(() => null))?.email : null;
    const address = fromAuth0 ?? local?.email;
    if (!address) throw new OperationRefused("No email address is on file for this account.");
    if (!management.authEnabled()) throw new OperationRefused("Resetting a password is not available on this Khipu.");
    try { await management.sendPasswordReset(address); } catch (e) { throw refusal(e); }
    await recordAccountChange(ctx, { change: "password-reset" });
    return { message: `Reset link sent to ${address}. It expires shortly.` };
  },
  { operationName: "requestPasswordReset", permission: "khipu.profile.write" as const, kind: "write" as const, sessionOnly: true },
);

/**
 * SIGN OUT EVERYWHERE (ADR-0040): every session, this one too, and every token. What an
 * owner reaches for when they think someone else is in and do not know how; also run,
 * through `recordAccountChange`, by each change that throws someone out.
 *
 * NO RECENT SIGN-IN IS ASKED, unlike the changes that add or remove a way in: this
 * removes nothing but live credentials, and making the person who fears an intruder
 * sign in first is asking them to wait while the intruder does not. A borrowed
 * session pressing it signs the owner out, which signing in again undoes.
 */
export const signOutEverywhere = Object.assign(
  async (ctx: Ctx): Promise<Done> => {
    sessionOnly(ctx, "signOutEverywhere");
    assertMay(ctx, "signOutEverywhere", "khipu.profile.write");
    await recordAccountChange(ctx, { change: "signed-out-everywhere" });
    return { message: "Signed out everywhere, and every token revoked." };
  },
  { operationName: "signOutEverywhere", permission: "khipu.profile.write" as const, kind: "write" as const, sessionOnly: true },
);

/**
 * Start enrolling a factor and return the one-time Auth0 URL to go to. Auth0 hosts
 * the enrolment screens (QR codes, WebAuthn, the recovery code); reimplementing any
 * of that against a moving spec would be a poor trade for a rounder border radius.
 */
export const startTwoFactorEnrolment = Object.assign(
  async (ctx: Ctx, input: { sub: string | null; signIn: SignInProof }): Promise<{ url: string }> => {
    sessionOnly(ctx, "startTwoFactorEnrolment");
    assertMay(ctx, "startTwoFactorEnrolment", "khipu.profile.write");
    assertRecentSignIn(ctx, input.signIn);
    if (!input.sub || !management.enabled()) {
      throw new OperationRefused("Setting up a second step is not available on this Khipu.");
    }
    let url: string;
    try { url = (await management.createEnrollmentTicket(input.sub)).ticket_url; } catch (e) { throw refusal(e); }
    await recordAccountChange(ctx, { change: "two-factor-enrolment" });
    return { url };
  },
  { operationName: "startTwoFactorEnrolment", permission: "khipu.profile.write" as const, kind: "write" as const, sessionOnly: true },
);

export const removeTwoFactor = Object.assign(
  (ctx: Ctx, input: { sub: string | null; methodId: string; signIn: SignInProof }): Promise<Done> =>
    inTurn(ctx.scope.userId, () => removeFactor(ctx, input)),
  { operationName: "removeTwoFactor", permission: "khipu.profile.write" as const, kind: "write" as const, sessionOnly: true },
);

async function removeFactor(ctx: Ctx, input: { sub: string | null; methodId: string; signIn: SignInProof }): Promise<Done> {
    sessionOnly(ctx, "removeTwoFactor");
    assertMay(ctx, "removeTwoFactor", "khipu.profile.write");
    assertRecentSignIn(ctx, input.signIn);
    if (!input.sub || !management.enabled()) throw new OperationRefused("Removing a second step is not available on this Khipu.");
    try {
      const methods = (await management.listAuthMethods(input.sub)).filter(isSecondFactor);
      /* Only a second step is a target: a passkey or the password id is "not here". */
      const target = methods.find((m) => m.id === input.methodId);
      if (!target) throw new OperationRefused("That second step is not on your Khipu.");
      const real = methods.filter((m) => m.type !== "recovery-code");
      if (target.type !== "recovery-code" && real.length <= 1) {
        throw new OperationRefused(
          "This is your only second step, and signing in with your password needs one. "
          + "Add another first, because removing it now could lock you out.",
        );
      }
      await management.deleteAuthMethod(input.sub, input.methodId);
    } catch (e) {
      if (e instanceof OperationRefused) throw e;
      throw refusal(e);
    }
    await recordAccountChange(ctx, { change: "two-factor-removal" });
    return { message: "Second step removed." };
}
