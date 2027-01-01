/**
 * App Sessions on Postgres. `../sqlite/app-sessions.ts` and `../../domain/app-sessions.ts`
 * carry the argument; this file is the dialect.
 *
 * `lock` AND `lockCode` ARE `FOR UPDATE`. Under read committed, two refreshes (or two
 * exchanges of one code) would each read the pair before the other wrote, and both would
 * succeed: the second waits here instead and then reads what the first committed. The
 * runner is passed in, as `./sources.ts` argues, so a transaction's client reaches every
 * statement.
 */
import { and, desc, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import * as schema from "@/db/schema.pg";
import type {
  AppSessionAuth, AppSessionCode, AppSessionCredential, AppSessionWrites, NewTokenPair, StoredAppSession, TokenPairState,
} from "@/domain/app-sessions";
import type { UserId } from "@/domain/store";
import type { Runner } from "./sources";

const SESSION = {
  id: schema.appSessions.id, deviceName: schema.appSessions.deviceName, signInMode: schema.appSessions.signInMode,
  signedInAt: schema.appSessions.signedInAt, lastUsedAt: schema.appSessions.lastUsedAt,
  expiresAt: schema.appSessions.expiresAt, endedAt: schema.appSessions.endedAt,
};
const CODE = {
  codeHash: schema.appSessionCodes.codeHash, appSessionId: schema.appSessionCodes.appSessionId,
  codeChallenge: schema.appSessionCodes.codeChallenge, deviceName: schema.appSessionCodes.deviceName,
  signInMode: schema.appSessionCodes.signInMode, signedInAt: schema.appSessionCodes.signedInAt,
  expiresAt: schema.appSessionCodes.expiresAt, usedAt: schema.appSessionCodes.usedAt,
};

export function appSessionRepository(userId: UserId, onClient: Runner): AppSessionWrites {
  const mine = (id: string) => and(eq(schema.appSessions.userId, userId), eq(schema.appSessions.id, id));
  const myPairs = (appSessionId: string) =>
    and(eq(schema.appSessionTokens.userId, userId), eq(schema.appSessionTokens.appSessionId, appSessionId));

  return {
    async list(): Promise<StoredAppSession[]> {
      return onClient((tx) => tx.select(SESSION).from(schema.appSessions).where(eq(schema.appSessions.userId, userId))
        .orderBy(desc(schema.appSessions.signedInAt), desc(schema.appSessions.id)));
    },
    async find(id: string): Promise<StoredAppSession | undefined> {
      const [row] = await onClient((tx) => tx.select(SESSION).from(schema.appSessions).where(mine(id)));
      return row;
    },
    async lock(id: string): Promise<StoredAppSession | undefined> {
      const [row] = await onClient((tx) => tx.select(SESSION).from(schema.appSessions).where(mine(id)).for("update"));
      return row;
    },
    async create(session: Omit<StoredAppSession, "endedAt">): Promise<void> {
      await onClient((tx) => tx.insert(schema.appSessions).values({ ...session, userId }));
    },
    async extend(id: string, lastUsedAt: number, expiresAt: number): Promise<void> {
      await onClient((tx) => tx.update(schema.appSessions).set({ lastUsedAt, expiresAt }).where(mine(id)));
    },
    async end(id: string, at: number): Promise<boolean> {
      const rows = await onClient((tx) => tx.update(schema.appSessions).set({ endedAt: at })
        .where(and(mine(id), isNull(schema.appSessions.endedAt))).returning({ id: schema.appSessions.id }));
      return rows.length > 0;
    },

    async createCode(code: Omit<AppSessionCode, "usedAt">): Promise<void> {
      await onClient((tx) => tx.insert(schema.appSessionCodes).values({ ...code, userId }));
    },
    async lockCode(codeHash: string): Promise<AppSessionCode | undefined> {
      const [row] = await onClient((tx) => tx.select(CODE).from(schema.appSessionCodes)
        .where(and(eq(schema.appSessionCodes.userId, userId), eq(schema.appSessionCodes.codeHash, codeHash))).for("update"));
      return row;
    },
    async markCodeUsed(codeHash: string, at: number): Promise<void> {
      await onClient((tx) => tx.update(schema.appSessionCodes).set({ usedAt: at })
        .where(and(eq(schema.appSessionCodes.userId, userId), eq(schema.appSessionCodes.codeHash, codeHash))));
    },

    async issuePair(appSessionId: string, pair: NewTokenPair): Promise<void> {
      await onClient((tx) => tx.transaction(async (unit) => {
        await unit.update(schema.appSessionTokens).set({ state: "replaced" })
          .where(and(myPairs(appSessionId), eq(schema.appSessionTokens.state, "unused")));
        await unit.insert(schema.appSessionTokens).values({ ...pair, appSessionId, userId, state: "unused" });
      }));
    },
    async pairState(pairId: string): Promise<TokenPairState | undefined> {
      const [row] = await onClient((tx) => tx.select({ state: schema.appSessionTokens.state }).from(schema.appSessionTokens)
        .where(and(eq(schema.appSessionTokens.userId, userId), eq(schema.appSessionTokens.id, pairId))));
      return row?.state as TokenPairState | undefined;
    },
    async usePair(appSessionId: string, pairId: string): Promise<void> {
      await onClient((tx) => tx.transaction(async (unit) => {
        await unit.update(schema.appSessionTokens).set({ state: "spent" })
          .where(and(myPairs(appSessionId), eq(schema.appSessionTokens.state, "current")));
        await unit.update(schema.appSessionTokens).set({ state: "current" })
          .where(and(myPairs(appSessionId), eq(schema.appSessionTokens.id, pairId)));
      }));
    },

    async prune(now: number, signedInBefore: number): Promise<void> {
      await onClient((tx) => tx.transaction(async (unit) => {
        await unit.delete(schema.appSessionCodes).where(and(eq(schema.appSessionCodes.userId, userId), or(
          and(isNull(schema.appSessionCodes.usedAt), lte(schema.appSessionCodes.expiresAt, now)),
          lte(schema.appSessionCodes.signedInAt, signedInBefore),
        )));
        await unit.delete(schema.appSessionTokens).where(and(eq(schema.appSessionTokens.userId, userId),
          inArray(schema.appSessionTokens.appSessionId, unit.select({ id: schema.appSessions.id }).from(schema.appSessions)
            .where(and(eq(schema.appSessions.userId, userId),
              or(isNotNull(schema.appSessions.endedAt), lte(schema.appSessions.expiresAt, now)))))));
      }));
    },
  };
}

/** Found by hash, before any user is known: the join carries all that decides on it. */
export function appSessionAuthRepository(onClient: Runner): AppSessionAuth {
  const by = async (column: typeof schema.appSessionTokens.accessHash | typeof schema.appSessionTokens.refreshHash, hash: string)
  : Promise<AppSessionCredential | undefined> => {
    const [row] = await onClient((tx) => tx.select({
      pairId: schema.appSessionTokens.id, userId: schema.appSessionTokens.userId, state: schema.appSessionTokens.state,
      accessExpiresAt: schema.appSessionTokens.accessExpiresAt, refreshExpiresAt: schema.appSessionTokens.refreshExpiresAt,
      session: SESSION, sessionsValidAfter: schema.users.sessionsValidAfter,
    }).from(schema.appSessionTokens)
      .innerJoin(schema.appSessions, eq(schema.appSessions.id, schema.appSessionTokens.appSessionId))
      .innerJoin(schema.users, eq(schema.users.id, schema.appSessionTokens.userId))
      .where(eq(column, hash)));
    return row && { ...row, state: row.state as TokenPairState };
  };

  return {
    byAccessHash: (hash) => by(schema.appSessionTokens.accessHash, hash),
    byRefreshHash: (hash) => by(schema.appSessionTokens.refreshHash, hash),
    async codeOwner(codeHash) {
      const [row] = await onClient((tx) => tx.select({ userId: schema.appSessionCodes.userId, sessionsValidAfter: schema.users.sessionsValidAfter })
        .from(schema.appSessionCodes).innerJoin(schema.users, eq(schema.users.id, schema.appSessionCodes.userId))
        .where(eq(schema.appSessionCodes.codeHash, codeHash)));
      return row;
    },
    async touch(id, at) {
      await onClient((tx) => tx.update(schema.appSessions).set({ lastUsedAt: at }).where(eq(schema.appSessions.id, id)));
    },
  };
}
