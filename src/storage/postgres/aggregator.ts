/**
 * The Aggregator's repository on Postgres (#79). `../sqlite/aggregator.ts` and
 * `../../domain/aggregator.ts` carry the argument; this file is the dialect.
 *
 * NOTHING HERE CAN REACH SQLITE, and `adapter-boundaries.test.ts` walks the static
 * graph to prove it. The runner is passed in, as `./sources.ts` argues, so a Store
 * transaction's client reaches every write below.
 *
 * A UNIT OF SEVERAL STATEMENTS IS `tx.transaction(...)`, never a run of awaits, because
 * `onClient` hands over a client and not a transaction: outside a Store transaction two
 * awaits are two commits, and `replaceConsent` between them would leave a bank with no
 * Consent. Inside one, drizzle's nested `.transaction()` is a savepoint (#179).
 */
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { AGGREGATOR_ROUTE } from "@/domain/connections";
import * as schema from "@/db/schema.pg";
import {
  APPLICATION_ROUTE, APPLICATION_SOURCE_ID, CONSENT_STATE_TTL_SECONDS, type AggregatorStore, type ApplicationSummary,
  type ConsentReturns,
  type ApplicationWrites, type ConsentStatus, type NewConsent, type SpentConsentState, type StoredApplication,
  type StoredConsent, type RouteComparison,
} from "@/domain/aggregator";
import type { UserId } from "@/domain/store";
import type { Runner, Tx } from "./sources";

/** What a read needs: a client's builder or a transaction's, which differ only in what they add. */
type Reader = Pick<Tx, "select">;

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

export function aggregatorRepository(userId: UserId, onClient: Runner): AggregatorStore {
  const ownApplication = and(
    eq(schema.connections.userId, userId),
    eq(schema.connections.sourceId, APPLICATION_SOURCE_ID),
    eq(schema.connections.route, APPLICATION_ROUTE),
  );

  /** The ids of this reader's Aggregator Connection for a Source: a subquery, so the owner stays in the predicate. */
  const aggregatorConnectionIds = (tx: Reader, sourceId: string) =>
    tx.select({ id: schema.connections.id }).from(schema.connections).where(and(
      eq(schema.connections.userId, userId),
      eq(schema.connections.sourceId, sourceId),
      eq(schema.connections.route, AGGREGATOR_ROUTE),
    ));

  const readConsent = (tx: Reader, sourceId: string) =>
    tx.select({ c: schema.consents }).from(schema.consents)
      .innerJoin(schema.connections, eq(schema.connections.id, schema.consents.connectionId))
      .where(and(
        eq(schema.consents.userId, userId),
        eq(schema.connections.userId, userId),
        eq(schema.connections.sourceId, sourceId),
        eq(schema.connections.route, AGGREGATOR_ROUTE),
      )).limit(1).then(([row]) => (row ? storedConsent(row.c, sourceId) : undefined));

  return {
    async application(): Promise<StoredApplication | undefined> {
      return onClient(async (tx) => {
        const [row] = await tx.select({ ...applicationColumns, secret: schema.connections.secret })
          .from(schema.connections).where(ownApplication).limit(1);
        return row;
      });
    },

    async applicationSummary(): Promise<ApplicationSummary | undefined> {
      return onClient(async (tx) => {
        const [row] = await tx.select(applicationColumns).from(schema.connections).where(ownApplication).limit(1);
        return row;
      });
    },

    async saveApplication(writes: ApplicationWrites): Promise<void> {
      const changes = supplied(writes);
      await onClient(async (tx) => {
        await tx.insert(schema.connections)
          .values({ ...changes, userId, sourceId: APPLICATION_SOURCE_ID, route: APPLICATION_ROUTE })
          .onConflictDoUpdate({
            target: [schema.connections.userId, schema.connections.sourceId, schema.connections.route],
            /* `set: {}` is a syntax error in the builder; the no-op is re-setting the route. */
            set: Object.keys(changes).length ? changes : { route: APPLICATION_ROUTE },
          });
      });
    },

    async removeApplication(): Promise<void> {
      await onClient(async (tx) => { await tx.delete(schema.connections).where(ownApplication); });
    },

    async consent(sourceId: string): Promise<StoredConsent | undefined> {
      return onClient((tx) => readConsent(tx, sourceId));
    },

    async consents(): Promise<StoredConsent[]> {
      return onClient(async (tx) => {
        const rows = await tx.select({ c: schema.consents, sourceId: schema.connections.sourceId }).from(schema.consents)
          .innerJoin(schema.connections, eq(schema.connections.id, schema.consents.connectionId))
          .where(and(eq(schema.consents.userId, userId), eq(schema.connections.userId, userId)))
          .orderBy(asc(schema.connections.sourceId));
        return rows.map((r) => storedConsent(r.c, r.sourceId));
      });
    },

    async replaceConsent(sourceId: string, consent: NewConsent): Promise<StoredConsent> {
      return onClient((tx) => tx.transaction(async (unit) => {
        const [connection] = await unit.select({ id: schema.connections.id }).from(schema.connections).where(and(
          eq(schema.connections.userId, userId),
          eq(schema.connections.sourceId, sourceId),
          eq(schema.connections.route, AGGREGATOR_ROUTE),
        )).limit(1);
        /* A Consent is a fact about a Connection; with none there is nothing to hang it on. */
        if (!connection) throw new Error(`There is no aggregator connection for ${sourceId} to attach a consent to.`);
        /* Replaced, never edited: the vendor issues a new session each time. */
        await unit.delete(schema.consents).where(and(
          eq(schema.consents.userId, userId), eq(schema.consents.connectionId, connection.id),
        ));
        await unit.insert(schema.consents).values({
          userId, connectionId: connection.id, sessionId: consent.sessionId, validUntil: consent.validUntil,
          accounts: JSON.stringify(consent.accounts), status: consent.status ?? "active",
        });
        return (await readConsent(unit, sourceId))!;
      }));
    },

    async setConsentStatus(sourceId: string, status: ConsentStatus): Promise<void> {
      await onClient(async (tx) => {
        await tx.update(schema.consents).set({ status }).where(and(
          eq(schema.consents.userId, userId),
          inArray(schema.consents.connectionId, aggregatorConnectionIds(tx, sourceId)),
        ));
      });
    },

    async removeConsent(sourceId: string): Promise<void> {
      await onClient(async (tx) => {
        await tx.delete(schema.consents).where(and(
          eq(schema.consents.userId, userId),
          inArray(schema.consents.connectionId, aggregatorConnectionIds(tx, sourceId)),
        ));
      });
    },

    async issueConsentState(stateHash: string, sourceId: string, now: number, startedByApp = false): Promise<{ expiresAt: number }> {
      const expiresAt = now + CONSENT_STATE_TTL_SECONDS;
      await onClient((tx) => tx.transaction(async (unit) => {
        /* This reader's abandoned attempts; a state at its expiry second is expired (`consume` agrees). */
        await unit.delete(schema.consentStates).where(and(
          eq(schema.consentStates.userId, userId), lte(schema.consentStates.expiresAt, now),
        ));
        await unit.insert(schema.consentStates).values({ stateHash, userId, sourceId, expiresAt, startedByApp });
      }));
      return { expiresAt };
    },

    async consumeConsentState(stateHash: string, now: number): Promise<SpentConsentState | undefined> {
      /* DELETE ... RETURNING: reading and spending are one statement, and the row goes whether or
         not it is still good, so an expired state is spent by the attempt and a replay is a stranger. */
      const [row] = await onClient((tx) => tx.delete(schema.consentStates).where(and(
        eq(schema.consentStates.stateHash, stateHash), eq(schema.consentStates.userId, userId),
      )).returning({ sourceId: schema.consentStates.sourceId, expiresAt: schema.consentStates.expiresAt }));
      return row && row.expiresAt > now ? { sourceId: row.sourceId } : undefined;
    },

    async recordComparisons(sourceId: string, lines: RouteComparison[], comparedAt: number): Promise<void> {
      if (!lines.length) return;
      await onClient((tx) => tx.transaction(async (unit) => {
        /* THE ACCOUNT IS THIS READER'S, CHECKED HERE: the foreign key only says an account exists. */
        const owned = await unit.select({ id: schema.accounts.id }).from(schema.accounts)
          .where(and(eq(schema.accounts.userId, userId), inArray(schema.accounts.id, [...new Set(lines.map((l) => l.accountId))])));
        const mine = new Set(owned.map((r) => r.id));
        for (const l of lines) {
          if (!mine.has(l.accountId)) throw new Error("A comparison names an account that is not this reader's.");
          const figures = {
            comparedAt, apiRows: l.apiRows, apiSum: l.apiSum, aggregatorRows: l.aggregatorRows,
            aggregatorSum: l.aggregatorSum, apiBalance: l.apiBalance, aggregatorBalance: l.aggregatorBalance,
            apiInternal: l.apiInternal ?? null, aggregatorInternal: l.aggregatorInternal ?? null,
          };
          await unit.insert(schema.routeComparisons).values({
            userId, sourceId, accountId: l.accountId, day: l.day, comparedOn: l.comparedOn, ...figures,
          }).onConflictDoUpdate({
            target: [schema.routeComparisons.userId, schema.routeComparisons.accountId, schema.routeComparisons.day, schema.routeComparisons.comparedOn],
            set: figures,
          });
        }
      }));
    },

    async comparisons(sourceId: string): Promise<RouteComparison[]> {
      return onClient(async (tx) => {
        const rows = await tx.select().from(schema.routeComparisons).where(and(
          eq(schema.routeComparisons.userId, userId), eq(schema.routeComparisons.sourceId, sourceId),
        )).orderBy(asc(schema.routeComparisons.comparedOn), asc(schema.routeComparisons.accountId), asc(schema.routeComparisons.day));
        return rows.map(({ accountId, day, comparedOn, apiRows, apiSum, aggregatorRows, aggregatorSum, apiBalance, aggregatorBalance, apiInternal, aggregatorInternal }) =>
          ({ accountId, day, comparedOn, apiRows, apiSum, aggregatorRows, aggregatorSum, apiBalance, aggregatorBalance, apiInternal, aggregatorInternal }));
      });
    },
  };
}

/** Found by hash, before any user is known: one column, never whose it is. */
export function consentReturnsRepository(onClient: Runner): ConsentReturns {
  return {
    async startedByApp(stateHash) {
      const [row] = await onClient((tx) => tx.select({ startedByApp: schema.consentStates.startedByApp })
        .from(schema.consentStates).where(eq(schema.consentStates.stateHash, stateHash)));
      return row?.startedByApp ?? false;
    },
  };
}
