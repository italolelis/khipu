import type { Scope } from "@/lib/scope";
import { consentInForce } from "@/domain/aggregator";
import { AGGREGATOR_ROUTE, isRetired, type ConnectionState } from "@/domain/connections";
import { verdict, type ComparisonVerdict } from "@/lib/aggregators/comparison";
import { parseFeed } from "@/lib/aggregators/feed-report";
import { switchConditions, type SwitchCondition } from "@/lib/aggregators/switch-conditions";
import { institutionLabel } from "@/lib/sources/registry";
import { legacyRoute } from "@/lib/sources/spans";

/* ---------------------------------------------------------------------------
   WHERE A SOURCE STANDS ON THE SWITCH (#86, ADR-0016). Reads, and writes nothing:
   the Operations in `services/bank-switch.ts` and the bank rows both ask this, so the
   screen and the refusal cannot disagree about whether the switch may happen.

   THREE PHASES, DERIVED FROM THE TWO CONNECTION ROWS, NEVER STORED AS A FLAG:

     none      the Source lacks an `api` or an `aggregator` Connection: nothing to
               switch from or to (every bank but bunq, which holds both while it is
               compared).
     trial     both rows, the API Route not retired: comparing, with the five
               conditions beside the switch.
     retired   the `api` row holds a last day. Its rows and its row stay; it never
               fetches again. Whether the reminder to revoke the key still stands is
               `keyRevokedAt` on that row.

   Retired is therefore a fact of the API row's span (`last_day`), not a fifth
   Connection state (spec #73), and the reminder is DERIVED from it: retired and not
   marked done. It survives for as long as the row does, which is why the retired Route
   cannot be disconnected (`services/sources.ts`): disconnecting deleted the row and
   with it the reminder, leaving a key that can make payments alive at the bank.
--------------------------------------------------------------------------- */

export type SwitchView = {
  phase: "trial" | "retired";
  /** The five conditions, in ADR-0016's order. Empty once retired. */
  conditions: SwitchCondition[];
  /** Every condition holds and the API Route is not yet retired. Computed here, never taken from the client. */
  canSwitch: boolean;
  /** Retired: the last day the API Route owns, `YYYY-MM-DD`. */
  lastDay: string | null;
  /** Retired: the reader marked the key revoked at the bank. */
  keyRevoked: boolean;
};

export type SwitchState = {
  view: SwitchView;
  verdict: ComparisonVerdict;
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The Source's phase and, in the trial, its five conditions. `null` when the Source holds no API Connection beside its bank connection. */
export async function readSwitch(scope: Scope, sourceId: string, now = nowSeconds()): Promise<SwitchState | null> {
  const api = await scope.store.connections.find(sourceId, "api");
  const bank = await scope.store.connections.find(sourceId, AGGREGATOR_ROUTE);
  if (!api || !bank) return null;
  const names = new Map((await scope.store.accounts.list()).map((a) => [a.id, a.name]));
  const lines = await scope.store.aggregator.comparisons(sourceId);
  const v = verdict(lines, names, institutionLabel(sourceId));

  if (isRetired(api)) {
    return {
      verdict: v,
      view: { phase: "retired", conditions: [], canSwitch: false, lastDay: api.lastDay, keyRevoked: api.keyRevokedAt !== null },
    };
  }

  const consent = await scope.store.aggregator.consent(sourceId);
  /* A Consent past its date is over whether or not a sync has found out, as `listBankConnections` reads it. */
  const consentActive = consentInForce(consent, now);
  const state: ConnectionState = consentActive ? (bank.status === "connected" ? "connected" : "error") : "expired";
  const conditions = switchConditions({
    connect: {
      state, consentActive, lastSyncedAt: bank.lastSyncedAt, reported: parseFeed(bank.feed) !== null,
      accounts: consent?.accounts.length ?? 0,
    },
    verdict: v, lines, rateLimitedAt: bank.rateLimitedAt, now,
  });
  return {
    verdict: v,
    view: { phase: "trial", conditions, canSwitch: conditions.every((c) => c.met), lastDay: null, keyRevoked: false },
  };
}

/**
 * The last day any row the API Route delivered to this Source's accounts falls on, or null when it delivered
 * none. Read from the grain, not from a span: a LIVE span reports no end (`to: null`), and the switch day may
 * not be earlier than this, or the API's later rows would sit on a day the Aggregator is then allowed to fill.
 */
export async function lastApiDay(scope: Scope, sourceId: string): Promise<string | null> {
  const mine = (await scope.store.accounts.list()).filter((a) => a.institution === sourceId).map((a) => a.id);
  if (!mine.length) return null;
  let last: string | null = null;
  for (const r of await scope.store.reports.routeSpans(mine)) {
    if ((r.route ?? legacyRoute(r.institution)) !== "api") continue;
    if (last === null || r.last > last) last = r.last;
  }
  return last;
}
