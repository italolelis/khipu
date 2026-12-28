/* ---------------------------------------------------------------------------
   PERSONAL ACCESS TOKENS, AS A SERVICE. ADR-0010; the table is
   `personal_access_tokens` and the port is `src/domain/tokens.ts`.

   EVERY OPERATION HERE IS `sessionOnly`, listing included. ADR-0010 withholds
   them from every token so a stolen one cannot mint a successor, list what else
   exists, or revoke the owner's own. The wrapper enforces it, so nothing that
   forgets cannot be called by a token, and `tokens.test.ts` forges the Actors
   that do not exist yet to prove it. Their Permission is `khipu.profile.*`
   because an Operation must name one, and it decides nothing: no token reaches
   it.

   THE SECRET IS MADE HERE, SHOWN ONCE, AND NEVER STORED. `khipu_pat_` — the
   prefix lets a secret scanner recognise a leak — then 32 random bytes as
   base64url (43 characters, no padding, nothing a header needs to escape). Only
   its SHA-256 is written; `prefix` keeps the first few characters so the owner
   can tell tokens apart. SHA-256 and not a password hash on purpose: the input
   is 256 bits of randomness, so there is nothing to brute-force and a slow hash
   would only charge every API request for it.

   THE EXPIRY IS A NUMBER OF DAYS, 1 TO 365, DEFAULT 90. "Never" is not
   expressible: the schema column is NOT NULL and this refuses anything that is
   not a finite whole number in range, so `Infinity` and `NaN` cannot slip past a
   comparison that is false for both.

   `hashToken` IS EXPORTED FOR khipu-private#240, which hashes the presented secret the same
   way and calls `globalScope().shared.tokenAuth.byHash`. One function means the
   two ends cannot disagree about the encoding.
--------------------------------------------------------------------------- */
import { createHash, randomBytes } from "node:crypto";
import type { AuditEntry } from "@/domain/audit";
import type { StoredToken } from "@/domain/tokens";
import {
  defineOperation, OperationRefused, PERMISSION_RESOURCES, type Ctx, type Permission,
} from "./operation";
import type { SignInProof } from "@/lib/auth/recent-sign-in";
import { assertRecentSignIn } from "./recent-sign-in";

export const TOKEN_PREFIX = "khipu_pat_";
export const DEFAULT_EXPIRY_DAYS = 90;
export const MAX_EXPIRY_DAYS = 365;
/** Characters of the secret kept for display: the prefix plus a few of the random part. */
const DISPLAY_CHARS = TOKEN_PREFIX.length + 4;
const SECRET_BYTES = 32;
const NAME_MAX = 80;
const DAY = 86_400;

/** Every Permission a token may carry, in the order a form lists them. */
export const ALL_PERMISSIONS: readonly Permission[] = [
  "khipu.read",
  ...PERMISSION_RESOURCES.flatMap((r) => [`khipu.${r}.read`, `khipu.${r}.write`] as const),
];

/** SHA-256 of a secret, lowercase hex: what is stored and what a lookup is keyed on. */
export const hashToken = (secret: string): string =>
  createHash("sha256").update(secret).digest("hex");

export type TokenSummary = StoredToken;

type CreateInput = {
  name: string; permissions: Permission[]; expiresInDays?: number;
  /** A token outlives the session that made it, so minting one asks for a recent sign-in (khipu-private#327). */
  signIn: SignInProof;
};

export const createToken = defineOperation({
  name: "createToken",
  permission: "khipu.profile.write",
  kind: "write",
  sessionOnly: true,
  target: (_in: CreateInput, out: { id: string }) => `token:${out.id}`,
  run: async (ctx: Ctx, input: CreateInput) => {
    assertRecentSignIn(ctx, input.signIn);
    const name = input.name.trim();
    if (!name) throw new OperationRefused("Give the token a name.");
    if (name.length > NAME_MAX) throw new OperationRefused(`A name is at most ${NAME_MAX} characters.`);

    const days = input.expiresInDays ?? DEFAULT_EXPIRY_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
      throw new OperationRefused(
        `A token lasts between 1 and ${MAX_EXPIRY_DAYS} days. One that never expires is the one that leaks.`,
      );
    }

    const permissions = [...new Set(input.permissions)];
    if (!permissions.length) throw new OperationRefused("Choose at least one Permission.");
    const unknown = permissions.find((p) => !ALL_PERMISSIONS.includes(p));
    if (unknown) throw new OperationRefused(`${unknown} is not a Permission.`);

    const secret = TOKEN_PREFIX + randomBytes(SECRET_BYTES).toString("base64url");
    const createdAt = Math.floor(Date.now() / 1000);
    const row = await ctx.scope.store.tokens.create({
      name,
      permissions,
      prefix: secret.slice(0, DISPLAY_CHARS),
      tokenHash: hashToken(secret),
      createdAt,
      expiresAt: createdAt + days * DAY,
    });
    return { id: row.id, secret, prefix: row.prefix, expiresAt: row.expiresAt };
  },
});

/** The owner's tokens, newest first, revoked ones included. No hash, no secret. */
export const listTokens = defineOperation({
  name: "listTokens",
  permission: "khipu.profile.read",
  kind: "read",
  sessionOnly: true,
  run: async (ctx: Ctx, _input: void): Promise<TokenSummary[]> => ctx.scope.store.tokens.list(),
});

export const revokeToken = defineOperation({
  name: "revokeToken",
  permission: "khipu.profile.write",
  kind: "write",
  sessionOnly: true,
  target: (i: { id: string }) => `token:${i.id}`,
  /* Revoking a token that is already revoked changes nothing, so it is not logged as a write. */
  changed: (out: { changed: boolean }) => out.changed,
  run: async (ctx: Ctx, input: { id: string }) => {
    const token = await ctx.scope.store.tokens.find(input.id);
    if (!token) throw new OperationRefused("No such token.");
    if (token.revokedAt !== null) return { changed: false, message: `${token.name} was already revoked.` };
    await ctx.scope.store.tokens.revoke(input.id, Math.floor(Date.now() / 1000));
    return { changed: true, message: `Revoked ${token.name}. It stops working now.` };
  },
});

/**
 * Revoke every token the user holds (ADR-0040). Run by every account-security change,
 * inside its transaction (`recordAccountChange`), because a token is a way in that a
 * sign-in change does not touch: removing the Google login an intruder used left the
 * token they minted with it working for up to a year. Its own audit row, so the log
 * says the tokens went and not only that the sign-in changed; none when there were none.
 */
export const revokeAllTokens = defineOperation({
  name: "revokeAllTokens",
  permission: "khipu.profile.write",
  kind: "write",
  sessionOnly: true,
  target: (_i: { at: number }, out: { revoked: number }) => `tokens:${out.revoked}`,
  changed: (out: { revoked: number }) => out.revoked > 0,
  run: async (ctx: Ctx, input: { at: number }) => ({ revoked: await ctx.scope.store.tokens.revokeAll(input.at) }),
});

export type CallerDescription = {
  kind: "PAT" | "AUTH0_TOKEN" | "APP_SESSION";
  /** A PAT's name or an App Session's device; null for an Auth0 token, which has none. */
  name: string | null;
  permissions: readonly Permission[];
  /** Unix seconds. */
  expiresAt: number;
};

/**
 * THE CALLING TOKEN, DESCRIBED TO ITSELF (khipu-private#270). A plain Service function and not a
 * `defineOperation`, on purpose: an Operation must name a Permission and the wrapper
 * refuses an Actor that lacks it, so any Permission chosen here would 403 a token
 * that holds only a narrower one, and "what may I do?" is exactly what a narrow token
 * needs to ask. Authentication is the whole gate, and it has already happened.
 *
 * WHAT STAYS SAFE WITHOUT A PERMISSION: it returns only the caller's own Actor
 * (Permissions, expiry) and, for a PAT, the name of the row the Actor's id names,
 * found through the caller's own scope, so another user's token cannot be reached.
 * It returns no secret, hash, prefix or any other token. A session or system Actor is
 * no token and has nothing to describe: that is refused, not invented.
 * Read-only, so there is nothing to audit.
 */
export async function describeCaller(ctx: Ctx): Promise<CallerDescription> {
  const actor = ctx.actor;
  if (actor.kind === "AUTH0_TOKEN") {
    if (actor.expiresAt === undefined) throw new OperationRefused("This access token carries no expiry to report.");
    return { kind: "AUTH0_TOKEN", name: null, permissions: actor.permissions, expiresAt: actor.expiresAt };
  }
  if (actor.kind === "PAT") {
    const row = await ctx.scope.store.tokens.find(actor.id);
    if (!row) throw new OperationRefused("No such token.");
    return {
      kind: "PAT", name: row.name, permissions: actor.permissions as readonly Permission[], expiresAt: row.expiresAt,
    };
  }
  if (actor.kind === "APP_SESSION") {
    const row = await ctx.scope.store.appSessions.find(actor.id);
    if (!row) throw new OperationRefused("No such App Session.");
    return {
      kind: "APP_SESSION", name: row.deviceName, permissions: ALL_PERMISSIONS, expiresAt: actor.expiresAt ?? row.expiresAt,
    };
  }
  throw new OperationRefused("Only a token can be described; this caller is not one.");
}

/** How many of a token's most recent changes `/account` shows each. The log is kept for ever. */
export const TOKEN_CHANGES_SHOWN = 20;

/**
 * What each of the owner's tokens changed, by token id, newest first: the answer
 * to "which token did this" that the audit log is kept to give (ADR-0010).
 *
 * A READ OF THE LOG THROUGH AN OPERATION, so `/account` does not reach the store.
 * One query per token, and tokens are bounded by human effort. A token that did
 * nothing is present with an empty list, so the screen can say "none".
 */
export const listTokenChanges = defineOperation({
  name: "listTokenChanges",
  permission: "khipu.profile.read",
  kind: "read",
  sessionOnly: true,
  run: async (ctx: Ctx, _input: void): Promise<Record<string, AuditEntry[]>> => {
    const out: Record<string, AuditEntry[]> = {};
    for (const t of await ctx.scope.store.tokens.list()) {
      out[t.id] = await ctx.scope.store.audit.listByActor(t.id, TOKEN_CHANGES_SHOWN);
    }
    return out;
  },
});
