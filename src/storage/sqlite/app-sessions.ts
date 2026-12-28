/**
 * App Sessions on SQLite. `../../domain/app-sessions.ts` carries the argument; the
 * Postgres half is `../postgres/app-sessions.ts`.
 *
 * `lock` AND `lockCode` ARE PLAIN READS HERE: the outermost transaction is exclusive
 * (khipu-private#175), so a second request cannot be inside one at the same time.
 */
import { and, desc, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import * as schema from "@/db/schema";
import { db } from "./client";
import type {
  AppSessionAuth, AppSessionCode, AppSessionCredential, AppSessionWrites, NewTokenPair, StoredAppSession, TokenPairState,
} from "@/domain/app-sessions";
import type { UserId } from "@/domain/store";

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

export function appSessionRepository(userId: UserId): AppSessionWrites {
  const mine = (id: string) => and(eq(schema.appSessions.userId, userId), eq(schema.appSessions.id, id));
  const myPairs = (appSessionId: string) =>
    and(eq(schema.appSessionTokens.userId, userId), eq(schema.appSessionTokens.appSessionId, appSessionId));

  return {
    async list(): Promise<StoredAppSession[]> {
      return db.select(SESSION).from(schema.appSessions).where(eq(schema.appSessions.userId, userId))
        .orderBy(desc(schema.appSessions.signedInAt), desc(schema.appSessions.id)).all();
    },
    async find(id: string): Promise<StoredAppSession | undefined> {
      return db.select(SESSION).from(schema.appSessions).where(mine(id)).get();
    },
    async lock(id: string): Promise<StoredAppSession | undefined> {
      return db.select(SESSION).from(schema.appSessions).where(mine(id)).get();
    },
    async create(session: Omit<StoredAppSession, "endedAt">): Promise<void> {
      db.insert(schema.appSessions).values({ ...session, userId }).run();
    },
    async extend(id: string, lastUsedAt: number, expiresAt: number): Promise<void> {
      db.update(schema.appSessions).set({ lastUsedAt, expiresAt }).where(mine(id)).run();
    },
    async end(id: string, at: number): Promise<boolean> {
      return db.update(schema.appSessions).set({ endedAt: at })
        .where(and(mine(id), isNull(schema.appSessions.endedAt))).run().changes > 0;
    },

    async createCode(code: Omit<AppSessionCode, "usedAt">): Promise<void> {
      db.insert(schema.appSessionCodes).values({ ...code, userId }).run();
    },
    async lockCode(codeHash: string): Promise<AppSessionCode | undefined> {
      return db.select(CODE).from(schema.appSessionCodes)
        .where(and(eq(schema.appSessionCodes.userId, userId), eq(schema.appSessionCodes.codeHash, codeHash))).get();
    },
    async markCodeUsed(codeHash: string, at: number): Promise<void> {
      db.update(schema.appSessionCodes).set({ usedAt: at })
        .where(and(eq(schema.appSessionCodes.userId, userId), eq(schema.appSessionCodes.codeHash, codeHash))).run();
    },

    async issuePair(appSessionId: string, pair: NewTokenPair): Promise<void> {
      db.transaction((unit) => {
        unit.update(schema.appSessionTokens).set({ state: "replaced" })
          .where(and(myPairs(appSessionId), eq(schema.appSessionTokens.state, "unused"))).run();
        unit.insert(schema.appSessionTokens).values({ ...pair, appSessionId, userId, state: "unused" }).run();
      });
    },
    async pairState(pairId: string): Promise<TokenPairState | undefined> {
      const row = db.select({ state: schema.appSessionTokens.state }).from(schema.appSessionTokens)
        .where(and(eq(schema.appSessionTokens.userId, userId), eq(schema.appSessionTokens.id, pairId))).get();
      return row?.state as TokenPairState | undefined;
    },
    async usePair(appSessionId: string, pairId: string): Promise<void> {
      db.transaction((unit) => {
        unit.update(schema.appSessionTokens).set({ state: "spent" })
          .where(and(myPairs(appSessionId), eq(schema.appSessionTokens.state, "current"))).run();
        unit.update(schema.appSessionTokens).set({ state: "current" })
          .where(and(myPairs(appSessionId), eq(schema.appSessionTokens.id, pairId))).run();
      });
    },

    async prune(now: number, signedInBefore: number): Promise<void> {
      db.transaction((unit) => {
        unit.delete(schema.appSessionCodes).where(and(eq(schema.appSessionCodes.userId, userId), or(
          and(isNull(schema.appSessionCodes.usedAt), lte(schema.appSessionCodes.expiresAt, now)),
          lte(schema.appSessionCodes.signedInAt, signedInBefore),
        ))).run();
        unit.delete(schema.appSessionTokens).where(and(eq(schema.appSessionTokens.userId, userId),
          inArray(schema.appSessionTokens.appSessionId, unit.select({ id: schema.appSessions.id }).from(schema.appSessions)
            .where(and(eq(schema.appSessions.userId, userId),
              or(isNotNull(schema.appSessions.endedAt), lte(schema.appSessions.expiresAt, now))))))).run();
      });
    },
  };
}

/** Found by hash, before any user is known: the join carries all that decides on it. */
export function appSessionAuthRepository(): AppSessionAuth {
  const by = async (column: typeof schema.appSessionTokens.accessHash | typeof schema.appSessionTokens.refreshHash, hash: string)
  : Promise<AppSessionCredential | undefined> => {
    const row = db.select({
      pairId: schema.appSessionTokens.id, userId: schema.appSessionTokens.userId, state: schema.appSessionTokens.state,
      accessExpiresAt: schema.appSessionTokens.accessExpiresAt, refreshExpiresAt: schema.appSessionTokens.refreshExpiresAt,
      session: SESSION, sessionsValidAfter: schema.users.sessionsValidAfter,
    }).from(schema.appSessionTokens)
      .innerJoin(schema.appSessions, eq(schema.appSessions.id, schema.appSessionTokens.appSessionId))
      .innerJoin(schema.users, eq(schema.users.id, schema.appSessionTokens.userId))
      .where(eq(column, hash)).get();
    return row && { ...row, state: row.state as TokenPairState };
  };

  return {
    byAccessHash: (hash) => by(schema.appSessionTokens.accessHash, hash),
    byRefreshHash: (hash) => by(schema.appSessionTokens.refreshHash, hash),
    async codeOwner(codeHash) {
      return db.select({ userId: schema.appSessionCodes.userId, sessionsValidAfter: schema.users.sessionsValidAfter })
        .from(schema.appSessionCodes).innerJoin(schema.users, eq(schema.users.id, schema.appSessionCodes.userId))
        .where(eq(schema.appSessionCodes.codeHash, codeHash)).get();
    },
    async touch(id, at) {
      db.update(schema.appSessions).set({ lastUsedAt: at }).where(eq(schema.appSessions.id, id)).run();
    },
  };
}
