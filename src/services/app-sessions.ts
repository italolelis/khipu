/* ---------------------------------------------------------------------------
   APP SESSIONS, AS A SERVICE: a native app signed in through Khipu's own sign-in.
   ADR-0045; the tables are `app_sessions`, `app_session_codes` and
   `app_session_tokens`, and `src/domain/app-sessions.ts` draws a token pair's states.

   THREE CALLERS, ONE RULE. `/oauth/authorize` issues a code, `/oauth/token` exchanges a
   code or a refresh token, and `api/authenticate.ts` accepts an access token. Every one
   of them asks `appSessionLive`, on the read that found the row, so no door can forget
   the cutoff, the limits or the sign-in mode. Signed-in devices asks it too.

   A REFUSAL IS A RETURNED `null` HERE, AND NOT AN `OperationRefused`, for one reason:
   a reused token ends the App Session, and that write must COMMIT although the answer is
   a refusal. A throw would roll it back, and the thief's copy would go on working. It
   is also why nothing says WHY it refused: both endpoints answer one sentence for every
   dead credential, as `authenticate` does for a PAT.

   SECRETS ARE 32 RANDOM BYTES, HASHED WITH SHA-256, as a PAT's is and for the reason
   `tokens.ts` gives. The two prefixes differ so a secret scanner, and a reader of a
   leaked line, can tell a token good for 15 minutes from one good for 30 days.
--------------------------------------------------------------------------- */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { AppSessionCredential, NewTokenPair, StoredAppSession } from "@/domain/app-sessions";
import { isEnded } from "@/lib/auth/access";
import { cleanDeviceName } from "@/lib/auth/app-handoff";
import type { AuthConfig } from "@/lib/auth/config";
import type { SignInProof } from "@/lib/auth/recent-sign-in";
import { nowSeconds } from "@/lib/clock";
import { globalScope, scopeFor, systemScopeFor, transact, type Scope } from "@/lib/scope";
import {
  defineOperation, OperationNotFound, OperationRefused, PermissionDenied, systemContext, type Ctx,
} from "./operation";
import { assertRecentSignIn, SignInAgain } from "./recent-sign-in";
import { hashToken } from "./tokens";

export const APP_ACCESS_PREFIX = "khipu_app_";
export const APP_REFRESH_PREFIX = "khipu_apr_";

/** ADR-0045 § Limits, in seconds. */
export const APP_CODE_SECONDS = 60;
export const APP_ACCESS_SECONDS = 15 * 60;
export const APP_REFRESH_SECONDS = 30 * 86_400;
export const APP_SESSION_SECONDS = 90 * 86_400;

const SECRET_BYTES = 32;

/** The configured sign-in mode; an App Session counts only under the one it was made in. */
export type SignInMode = AuthConfig["mode"];

/**
 * Whether an App Session still counts. THE ONE RULE, for every door and for the list of
 * signed-in devices: not ended, within its limits (`expiresAt` never passes the 90 days), made by a web session the owner has
 * not since ended (ADR-0040), under the sign-in mode configured now.
 */
export function appSessionLive(
  session: StoredAppSession,
  { mode, sessionsValidAfter, now = nowSeconds() }:
    { mode: SignInMode; sessionsValidAfter: number | null; now?: number },
): boolean {
  return session.endedAt === null
    && now < session.expiresAt
    && session.signInMode === mode
    && !isEnded(sessionsValidAfter, session.signedInAt);
}

const secret = (prefix = "") => prefix + randomBytes(SECRET_BYTES).toString("base64url");
const targetOf = (id: string) => `app-session:${id}`;

/* ------------------------------- the handoff ------------------------------ */

type AuthorizeInput = {
  /** PKCE's S256 challenge. The route has checked its shape. */
  codeChallenge: string;
  deviceName: string;
  mode: SignInMode;
  /** An App Session outlives the web session that made it, so it asks for a recent sign-in, as a PAT does. */
  signIn: SignInProof;
  /** When that web session was created; null when it cannot say, which is no proof of anything. */
  sessionCreatedAt: number | null;
};

/**
 * Whether this sign-in may let a device in, asked before the reader is shown the question and
 * again when they answer it. Throws `SignInAgain` when it is not recent, or has no known age.
 */
export function assertMayAuthorizeApp(
  ctx: Ctx, proof: Pick<AuthorizeInput, "signIn" | "sessionCreatedAt">,
): asserts proof is { signIn: SignInProof; sessionCreatedAt: number } {
  assertRecentSignIn(ctx, proof.signIn);
  if (proof.sessionCreatedAt === null) throw new SignInAgain();
}

/**
 * Let one device in: a code the app exchanges within a minute. Audited as SESSION,
 * because the reader does it in the browser, and naming the App Session's id, which is
 * chosen here so the log ties the reader's act to the device that came of it.
 */
export const authorizeAppSession = defineOperation({
  name: "authorizeAppSession",
  permission: "khipu.profile.write",
  kind: "write",
  sessionOnly: true,
  target: (_in: AuthorizeInput, out: { id: string }) => targetOf(out.id),
  run: async (ctx: Ctx, input: AuthorizeInput): Promise<{ id: string; code: string }> => {
    assertMayAuthorizeApp(ctx, input);
    const deviceName = cleanDeviceName(input.deviceName);
    if (!deviceName) throw new OperationRefused("The device needs a name.");

    const now = nowSeconds();
    const { appSessions } = ctx.scope.store;
    /* Here because it is the one rare write: a refresh runs every few minutes. */
    await appSessions.prune(now, now - APP_SESSION_SECONDS);

    const id = randomUUID();
    const code = secret();
    await appSessions.createCode({
      codeHash: hashToken(code), appSessionId: id, codeChallenge: input.codeChallenge, deviceName,
      signInMode: input.mode, signedInAt: input.sessionCreatedAt, expiresAt: now + APP_CODE_SECONDS,
    });
    return { id, code };
  },
});

export type IssuedTokens = { accessToken: string; refreshToken: string; expiresIn: number };

/** A pair of secrets, and the row that stands for them. Neither outlives the App Session's 90 days. */
function mintPair(signedInAt: number, now: number): { tokens: IssuedTokens; pair: NewTokenPair } {
  const end = signedInAt + APP_SESSION_SECONDS;
  const accessToken = secret(APP_ACCESS_PREFIX);
  const refreshToken = secret(APP_REFRESH_PREFIX);
  const accessExpiresAt = Math.min(now + APP_ACCESS_SECONDS, end);
  return {
    tokens: { accessToken, refreshToken, expiresIn: accessExpiresAt - now },
    pair: {
      accessHash: hashToken(accessToken), refreshHash: hashToken(refreshToken),
      accessExpiresAt, refreshExpiresAt: Math.min(now + APP_REFRESH_SECONDS, end),
    },
  };
}

/**
 * End an App Session because a code or refresh token of its was presented twice. Two
 * holders of one token cannot both go on, and Khipu cannot tell the thief from the
 * owner. An Operation of its own so the log says what happened, and SYSTEM's, because
 * nobody asked for it.
 */
export const endReusedAppSession = defineOperation({
  name: "endReusedAppSession",
  permission: "khipu.profile.write",
  kind: "write",
  sessionOnly: true,
  target: (i: { id: string }) => targetOf(i.id),
  changed: (out: { ended: boolean }) => out.ended,
  run: async (ctx: Ctx, input: { id: string }) =>
    ({ ended: await ctx.scope.store.appSessions.end(input.id, nowSeconds()) }),
});

/** PKCE S256 (RFC 7636 § 4.6): does this verifier hash to the challenge the code was issued for? */
function verifies(verifier: string, challenge: string): boolean {
  const made = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const asked = Buffer.from(challenge);
  return made.length === asked.length && timingSafeEqual(made, asked);
}

type ExchangeInput = { codeHash: string; verifier: string; mode: SignInMode; sessionsValidAfter: number | null };

/**
 * The write half of `exchangeAppCode`. A wrong verifier spends nothing: whoever only saw
 * the code must not be able to burn it for the app that holds the verifier.
 */
export const createAppSession = defineOperation({
  name: "createAppSession",
  permission: "khipu.profile.write",
  kind: "write",
  sessionOnly: true,
  target: (_in: ExchangeInput, out: { id: string } | null) => out && targetOf(out.id),
  changed: (out: { id: string } | null) => out !== null,
  run: async (ctx: Ctx, input: ExchangeInput): Promise<{ id: string; tokens: IssuedTokens } | null> => {
    const { appSessions } = ctx.scope.store;
    const code = await appSessions.lockCode(input.codeHash);
    if (!code || !verifies(input.verifier, code.codeChallenge)) return null;
    if (code.usedAt !== null) {
      await endReusedAppSession(ctx, { id: code.appSessionId });
      return null;
    }
    const now = nowSeconds();
    if (code.expiresAt <= now) return null;

    const { tokens, pair } = mintPair(code.signedInAt, now);
    const session = {
      id: code.appSessionId, deviceName: code.deviceName, signInMode: code.signInMode,
      signedInAt: code.signedInAt, lastUsedAt: now, expiresAt: pair.refreshExpiresAt,
    };
    if (!appSessionLive({ ...session, endedAt: null }, { ...input, now })) return null;

    await appSessions.markCodeUsed(input.codeHash, now);
    await appSessions.create(session);
    await appSessions.issuePair(session.id, pair);
    return { id: session.id, tokens };
  },
});

/** The first tokens for a code, or null for a code that is not good, whatever the reason. */
export async function exchangeAppCode(
  input: { code: string; verifier: string; mode: SignInMode },
): Promise<IssuedTokens | null> {
  const codeHash = hashToken(input.code);
  /* scope-audit: reaches the client directly because the code is how the user is found;
     a read by indexed hash equality, as `authenticate`'s is (ADR-0045). */
  const owner = await globalScope().shared.appSessionAuth.codeOwner(codeHash);
  if (!owner) return null;
  const made = await createAppSession(systemContext(systemScopeFor(owner.userId)), {
    codeHash, verifier: input.verifier, mode: input.mode, sessionsValidAfter: owner.sessionsValidAfter,
  });
  return made && made.tokens;
}

/* ----------------------------- signed-in devices -------------------------- */

export type SignedInDevice = { id: string; deviceName: string; signedInAt: number; lastUsedAt: number };

/** The devices signed in now, newest sign-in first: the ones `appSessionLive` would let in. */
export const listAppSessions = defineOperation({
  name: "listAppSessions",
  permission: "khipu.profile.read",
  kind: "read",
  sessionOnly: true,
  run: async (ctx: Ctx, input: { mode: SignInMode }): Promise<SignedInDevice[]> => {
    const sessionsValidAfter = (await ctx.scope.store.users.current())?.sessionsValidAfter ?? null;
    return (await ctx.scope.store.appSessions.list())
      .filter((s) => appSessionLive(s, { mode: input.mode, sessionsValidAfter }))
      .map(({ id, deviceName, signedInAt, lastUsedAt }) => ({ id, deviceName, signedInAt, lastUsedAt }));
  },
});

/** Sign one device out. Web only: a stolen phone must not be able to sign the others out. */
export const endAppSession = defineOperation({
  name: "endAppSession",
  permission: "khipu.profile.write",
  kind: "write",
  sessionOnly: true,
  target: (i: { id: string }) => targetOf(i.id),
  changed: (out: { ended: boolean }) => out.ended,
  run: async (ctx: Ctx, input: { id: string }) => {
    const { appSessions } = ctx.scope.store;
    if (!(await appSessions.find(input.id))) throw new OperationNotFound("No such device.");
    return { ended: await appSessions.end(input.id, nowSeconds()) };
  },
});

/**
 * Signing out on the phone. THE ONE OPERATION THAT IS AN APP SESSION'S ALONE (ADR-0045),
 * so it checks the Actor here and is not `sessionOnly`: the id is the Actor's own, and
 * the caller names none, so it can reach no other device.
 */
export const endOwnAppSession = defineOperation({
  name: "endOwnAppSession",
  permission: "khipu.profile.write",
  kind: "write",
  target: (_in: void, out: { id: string }) => targetOf(out.id),
  run: async (ctx: Ctx): Promise<{ id: string }> => {
    if (ctx.actor.kind !== "APP_SESSION") {
      throw new PermissionDenied("endOwnAppSession can only be done by the Khipu app, for itself.");
    }
    await ctx.scope.store.appSessions.end(ctx.actor.id, nowSeconds());
    return { id: ctx.actor.id };
  },
});

/* -------------------------------- the tokens ------------------------------ */

/**
 * A new pair for a refresh token, or null when it is not good. ADR-0045 § Rotation.
 *
 * NOT A `defineOperation`: going on being signed in changes nothing a reader would look
 * for in the log, and at every fifteen minutes it would bury what they would. The one
 * outcome that is news, a reused token, is `endReusedAppSession`, which is.
 *
 * THE ROW IS LOCKED FIRST and the pair's state read after, or two refreshes at once would
 * each see a good token.
 */
export async function refreshAppSession(
  input: { refreshToken: string; mode: SignInMode },
): Promise<IssuedTokens | null> {
  /* scope-audit: reaches the client directly because the token is how the user is found. */
  const found = await globalScope().shared.appSessionAuth.byRefreshHash(hashToken(input.refreshToken));
  if (!found) return null;

  return transact(systemScopeFor(found.userId), async (scope) => {
    const { appSessions } = scope.store;
    const now = nowSeconds();
    const session = await appSessions.lock(found.session.id);
    if (!session || !appSessionLive(session, { mode: input.mode, sessionsValidAfter: found.sessionsValidAfter, now })) {
      return null;
    }
    const state = await appSessions.pairState(found.pairId);
    /* BEFORE THE EXPIRY: a copy is a copy however old the token is. */
    if (state !== "current" && state !== "unused") {
      await endReusedAppSession(systemContext(scope), { id: session.id });
      return null;
    }
    if (found.refreshExpiresAt <= now) return null;

    if (state === "unused") await appSessions.usePair(session.id, found.pairId);
    const { tokens, pair } = mintPair(session.signedInAt, now);
    await appSessions.issuePair(session.id, pair);
    await appSessions.extend(session.id, now, pair.refreshExpiresAt);
    return tokens;
  });
}

/**
 * The App Session behind an access token, or null when it is not good.
 *
 * THE FIRST USE OF A PAIR SPENDS THE ONE BEFORE IT, and that commits before this returns:
 * a request served on a new pair whose predecessor was still good would leave a copy of
 * the old refresh token working. It is one transaction per pair; every later request is
 * the single read.
 */
export async function findAppSession(
  accessToken: string, mode: SignInMode,
): Promise<{ scope: Scope; id: string; expiresAt: number } | null> {
  /* scope-audit: reaches the client directly because the token is how the user is found;
     one read by indexed hash equality carries all that decides on it. */
  const found = await globalScope().shared.appSessionAuth.byAccessHash(hashToken(accessToken));
  if (!found) return null;
  const { sessionsValidAfter } = found;
  if (!appSessionLive(found.session, { mode, sessionsValidAfter })) return null;
  if (found.accessExpiresAt <= nowSeconds() || found.state === "replaced") return null;
  if (found.state === "unused" && !(await firstUse(found, mode))) return null;
  return { scope: scopeFor(found.userId), id: found.session.id, expiresAt: found.accessExpiresAt };
}

/** Make an `unused` pair current, unless a request that got here first replaced it or ended the App Session. */
function firstUse(found: AppSessionCredential, mode: SignInMode): Promise<boolean> {
  return transact(scopeFor(found.userId), async (scope) => {
    const { appSessions } = scope.store;
    const session = await appSessions.lock(found.session.id);
    if (!session || !appSessionLive(session, { mode, sessionsValidAfter: found.sessionsValidAfter })) return false;
    const state = await appSessions.pairState(found.pairId);
    if (state === "unused") await appSessions.usePair(session.id, found.pairId);
    return state !== undefined && state !== "replaced";
  });
}
