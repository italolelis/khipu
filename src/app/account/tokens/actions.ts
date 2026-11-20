"use server";
import { currentScope, currentSignInProof } from "@/lib/auth/current";
import {
  createToken, listTokenChanges, listTokens, revokeToken, type TokenSummary,
} from "@/services/tokens";
import {
  OperationRefused, PERMISSION_RESOURCES, sessionContext, type Permission,
} from "@/services/operation";
import { SignInAgain } from "@/services/recent-sign-in";

/* ---------------------------------------------------------------------------
   The Access tokens card's way in. A CALLER OF THE `tokens` SERVICE (ADR-0009):
   it resolves the session, calls an Operation as a SESSION Actor, and turns a
   refusal into the `{ ok, message }` the card reads. Validation, the expiry
   bounds and the audit row live in `src/services/tokens.ts`.

   `currentScope()` IS CALLED IN EACH BODY for `server-action-scope.test.ts`.
   With auth off it resolves the sole user, which is why a token can be minted
   from `/account` without a sign-in (ADR-0010).

   NO `revalidatePath`: the card refreshes through `useRefresh()`, because an
   action's reply carries the re-rendered page (AGENTS.md § Performance).

   DATES LEAVE AS ISO DAYS, computed here, so the browser formats them in the
   reader's chosen spelling through `Dt` and server and client cannot disagree
   about a time zone.
--------------------------------------------------------------------------- */

export type TokenRow = {
  id: string;
  name: string;
  prefix: string;
  permissions: string[];
  createdOn: string;
  expiresOn: string;
  lastUsedOn: string | null;
  revoked: boolean;
  expired: boolean;
  /** What the token changed, newest first: the operation, what it touched, and the day. */
  changes: { operation: string; target: string | null; on: string }[];
};

const day = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);

const rowOf = (
  t: TokenSummary, nowSeconds: number, changes: TokenRow["changes"],
): TokenRow => ({
  id: t.id, name: t.name, prefix: t.prefix, permissions: t.permissions,
  createdOn: day(t.createdAt), expiresOn: day(t.expiresAt),
  lastUsedOn: t.lastUsedAt === null ? null : day(t.lastUsedAt),
  revoked: t.revokedAt !== null, expired: t.expiresAt <= nowSeconds, changes,
});

function refused(e: unknown): { ok: false; message: string; reauth?: true } {
  /* A token outlives the session that made it, so minting one asks for a recent sign-in (khipu-private#327). */
  if (e instanceof SignInAgain) return { ok: false as const, message: e.message, reauth: true as const };
  if (e instanceof OperationRefused) return { ok: false as const, message: e.message };
  throw e;
}

/**
 * The owner's tokens, newest first, and the resource families a Permission can
 * name. The families come from here because the card is a client component and
 * the module that owns them reaches the store.
 */
export async function accessTokens(): Promise<{ tokens: TokenRow[]; resources: readonly string[] }> {
  const ctx = sessionContext(await currentScope());
  const now = Math.floor(Date.now() / 1000);
  const [tokens, changes] = await Promise.all([listTokens(ctx, undefined), listTokenChanges(ctx, undefined)]);
  return {
    tokens: tokens.map((t) => rowOf(t, now, (changes[t.id] ?? []).map((c) => ({
      operation: c.operation, target: c.target, on: day(c.recordedAt),
    })))),
    resources: PERMISSION_RESOURCES,
  };
}

/** Mint a token. The secret is in the reply once and is not kept anywhere. */
export async function createAccessToken(
  name: string, permissions: string[], expiresInDays: number,
) {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await createToken(ctx, {
      name, permissions: permissions as Permission[], expiresInDays, signIn: await currentSignInProof(),
    });
    return { ok: true as const, secret: out.secret };
  } catch (e) { return refused(e); }
}

/** Revoke a token. It stops working at once. */
export async function revokeAccessToken(id: string) {
  const ctx = sessionContext(await currentScope());
  try {
    const out = await revokeToken(ctx, { id });
    return { ok: true as const, message: out.message };
  } catch (e) { return refused(e); }
}
