/**
 * The Aggregator's repository on SQLite (#79). `../../domain/aggregator.ts` carries
 * the argument for every method; this file is the dialect.
 *
 * A FILE OF ITS OWN FOR THE REASON `./sources.ts` GIVES: `./index.ts` is the adapter's
 * front door and every batch edits it, so the repository is one line there.
 *
 * EVERY `where` CARRIES `userId`, ON A DELETE AND AN UPDATE TOO. The application is
 * addressed by a constant (`aggregator`, `application`) and a consent state by a hash,
 * which are the same for every reader, so the owner in the predicate is the only thing
 * that makes them one reader's. `isolation.test.ts` and `aggregator-store.test.ts` fail
 * on the one that forgot.
 *
 * THE DRIVER IS SYNCHRONOUS, so a transaction here is a plain callback that either
 * returns or throws; the Postgres half spells the same unit with `await`.
 */
import { db } from "./client";
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { AGGREGATOR_ROUTE } from "@/domain/connections";
import * as schema from "@/db/schema";
import {
  APPLICATION_ROUTE, APPLICATION_SOURCE_ID, CONSENT_STATE_TTL_SECONDS, type AggregatorStore, type ApplicationSummary,
  type ConsentReturns,
  type ApplicationWrites, type ConsentStatus, type NewConsent, type SpentConsentState, type StoredApplication,
  type StoredConsent, type RouteComparison,
} from "@/domain/aggregator";
import type { UserId } from "@/domain/store";

/** `undefined` leaves a column alone and `null` clears it, as `./sources.ts`'s `supplied` has it. */
function supplied<T extends object>(writes: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(writes).filter(([, value]) => value !== undefined));
}

/** The browser-safe columns of the application row. NO `secret`: it is not in the type either. */
const applicationColumns = {
  appId: schema.connections.appId,
  keyAlgorithm: schema.connections.keyAlgorithm,
  keyType: schema.connections.keyType,
  keyCreatedAt: schema.connections.keyCreatedAt,
  status: schema.connections.status,
  statusDetail: schema.connections.statusDetail,
  lastTestedAt: schema.connections.lastTestedAt,
};

/** `accounts` is stored as a JSON array of strings. A value that is not one reads as none, never as a throw. */
function parseAccounts(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((a): a is string => typeof a === "string") : [];
  } catch {
    return [];
  }
}

function storedConsent(row: typeof schema.consents.$inferSelect, sourceId: string): StoredConsent {
  return {
    id: row.id,
    sourceId,
    sessionId: row.sessionId,
    validUntil: row.validUntil,
    accounts: parseAccounts(row.accounts),
    status: row.status as ConsentStatus,
    createdAt: row.createdAt,
  };
}

export function aggregatorRepository(userId: UserId): AggregatorStore {
  const ownApplication = and(
    eq(schema.connections.userId, userId),
    eq(schema.connections.sourceId, APPLICATION_SOURCE_ID),
    eq(schema.connections.route, APPLICATION_ROUTE),
  );

  /** The ids of this reader's Aggregator Connection for a Source: a subquery, so the owner stays in the predicate. */
  const aggregatorConnectionIds = (sourceId: string) => db.select({ id: schema.connections.id })
    .from(schema.connections).where(and(
      eq(schema.connections.userId, userId),
      eq(schema.connections.sourceId, sourceId),
      eq(schema.connections.route, AGGREGATOR_ROUTE),
    ));

  const readConsent = (sourceId: string): StoredConsent | undefined => {
    const row = db.select({ c: schema.consents }).from(schema.consents)
      .innerJoin(schema.connections, eq(schema.connections.id, schema.consents.connectionId))
      .where(and(
        eq(schema.consents.userId, userId),
        eq(schema.connections.userId, userId),
        eq(schema.connections.sourceId, sourceId),
        eq(schema.connections.route, AGGREGATOR_ROUTE),
      )).get();
    return row ? storedConsent(row.c, sourceId) : undefined;
  };

  return {
    async application(): Promise<StoredApplication | undefined> {
      return db.select({ ...applicationColumns, secret: schema.connections.secret })
        .from(schema.connections).where(ownApplication).get();
    },

    async applicationSummary(): Promise<ApplicationSummary | undefined> {
      return db.select(applicationColumns).from(schema.connections).where(ownApplication).get();
    },

    async saveApplication(writes: ApplicationWrites): Promise<void> {
      const changes = supplied(writes);
      db.insert(schema.connections)
        .values({ ...changes, userId, sourceId: APPLICATION_SOURCE_ID, route: APPLICATION_ROUTE })
        .onConflictDoUpdate({
          target: [schema.connections.userId, schema.connections.sourceId, schema.connections.route],
          /* `set: {}` is a syntax error in the builder; the no-op is re-setting the route. */
          set: Object.keys(changes).length ? changes : { route: APPLICATION_ROUTE },
        }).run();
    },

    async removeApplication(): Promise<void> {
      db.delete(schema.connections).where(ownApplication).run();
    },

    async consent(sourceId: string): Promise<StoredConsent | undefined> {
      return readConsent(sourceId);
    },

    async consents(): Promise<StoredConsent[]> {
      return db.select({ c: schema.consents, sourceId: schema.connections.sourceId }).from(schema.consents)
        .innerJoin(schema.connections, eq(schema.connections.id, schema.consents.connectionId))
        .where(and(eq(schema.consents.userId, userId), eq(schema.connections.userId, userId)))
        .orderBy(asc(schema.connections.sourceId)).all()
        .map((r) => storedConsent(r.c, r.sourceId));
    },

    async replaceConsent(sourceId: string, consent: NewConsent): Promise<StoredConsent> {
      db.transaction((tx) => {
        const connection = tx.select({ id: schema.connections.id }).from(schema.connections).where(and(
          eq(schema.connections.userId, userId),
          eq(schema.connections.sourceId, sourceId),
          eq(schema.connections.route, AGGREGATOR_ROUTE),
        )).get();
        /* A Consent is a fact about a Connection; with none there is nothing to hang it on. */
        if (!connection) throw new Error(`There is no aggregator connection for ${sourceId} to attach a consent to.`);
        /* Replaced, never edited: the vendor issues a new session each time. */
        tx.delete(schema.consents).where(and(
          eq(schema.consents.userId, userId), eq(schema.consents.connectionId, connection.id),
        )).run();
        tx.insert(schema.consents).values({
          userId, connectionId: connection.id, sessionId: consent.sessionId, validUntil: consent.validUntil,
          accounts: JSON.stringify(consent.accounts), status: consent.status ?? "active",
        }).run();
      });
      return readConsent(sourceId)!;
    },

    async setConsentStatus(sourceId: string, status: ConsentStatus): Promise<void> {
      db.update(schema.consents).set({ status }).where(and(
        eq(schema.consents.userId, userId),
        inArray(schema.consents.connectionId, aggregatorConnectionIds(sourceId)),
      )).run();
    },

    async removeConsent(sourceId: string): Promise<void> {
      db.delete(schema.consents).where(and(
        eq(schema.consents.userId, userId),
        inArray(schema.consents.connectionId, aggregatorConnectionIds(sourceId)),
      )).run();
    },

    async issueConsentState(stateHash: string, sourceId: string, now: number, startedByApp = false): Promise<{ expiresAt: number }> {
      const expiresAt = now + CONSENT_STATE_TTL_SECONDS;
      db.transaction((tx) => {
        /* This reader's abandoned attempts; a state at its expiry second is expired (`consume` agrees). */
        tx.delete(schema.consentStates).where(and(
          eq(schema.consentStates.userId, userId), lte(schema.consentStates.expiresAt, now),
        )).run();
        tx.insert(schema.consentStates).values({ stateHash, userId, sourceId, expiresAt, startedByApp }).run();
      });
      return { expiresAt };
    },

    async consumeConsentState(stateHash: string, now: number): Promise<SpentConsentState | undefined> {
      /* DELETE ... RETURNING: reading and spending are one statement, and the row goes whether or
         not it is still good, so an expired state is spent by the attempt and a replay is a stranger. */
      const [row] = db.delete(schema.consentStates).where(and(
        eq(schema.consentStates.stateHash, stateHash), eq(schema.consentStates.userId, userId),
      )).returning({ sourceId: schema.consentStates.sourceId, expiresAt: schema.consentStates.expiresAt }).all();
      return row && row.expiresAt > now ? { sourceId: row.sourceId } : undefined;
    },

    async recordComparisons(sourceId: string, lines: RouteComparison[], comparedAt: number): Promise<void> {
      if (!lines.length) return;
      db.transaction((tx) => {
        /* THE ACCOUNT IS THIS READER'S, CHECKED HERE: the foreign key only says an account exists. */
        const mine = new Set(tx.select({ id: schema.accounts.id }).from(schema.accounts)
          .where(and(eq(schema.accounts.userId, userId), inArray(schema.accounts.id, [...new Set(lines.map((l) => l.accountId))])))
          .all().map((r) => r.id));
        for (const l of lines) {
          if (!mine.has(l.accountId)) throw new Error("A comparison names an account that is not this reader's.");
          const figures = {
            comparedAt, apiRows: l.apiRows, apiSum: l.apiSum, aggregatorRows: l.aggregatorRows,
            aggregatorSum: l.aggregatorSum, apiBalance: l.apiBalance, aggregatorBalance: l.aggregatorBalance,
            apiInternal: l.apiInternal ?? null, aggregatorInternal: l.aggregatorInternal ?? null,
          };
          tx.insert(schema.routeComparisons).values({
            userId, sourceId, accountId: l.accountId, day: l.day, comparedOn: l.comparedOn, ...figures,
          }).onConflictDoUpdate({
            target: [schema.routeComparisons.userId, schema.routeComparisons.accountId, schema.routeComparisons.day, schema.routeComparisons.comparedOn],
            set: figures,
          }).run();
        }
      });
    },

    async comparisons(sourceId: string): Promise<RouteComparison[]> {
      return db.select().from(schema.routeComparisons).where(and(
        eq(schema.routeComparisons.userId, userId), eq(schema.routeComparisons.sourceId, sourceId),
      )).orderBy(asc(schema.routeComparisons.comparedOn), asc(schema.routeComparisons.accountId), asc(schema.routeComparisons.day))
        .all().map(({ accountId, day, comparedOn, apiRows, apiSum, aggregatorRows, aggregatorSum, apiBalance, aggregatorBalance, apiInternal, aggregatorInternal }) =>
          ({ accountId, day, comparedOn, apiRows, apiSum, aggregatorRows, aggregatorSum, apiBalance, aggregatorBalance, apiInternal, aggregatorInternal }));
    },
  };
}

/** Found by hash, before any user is known: one column, never whose it is. */
export function consentReturnsRepository(): ConsentReturns {
  return {
    async startedByApp(stateHash) {
      return db.select({ startedByApp: schema.consentStates.startedByApp }).from(schema.consentStates)
        .where(eq(schema.consentStates.stateHash, stateHash)).get()?.startedByApp ?? false;
    },
  };
}
