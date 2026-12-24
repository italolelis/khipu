import { AGGREGATOR_ROUTE } from "@/domain/connections";
import type { Scope } from "@/lib/scope";
import { parseFeed, type FeedReport } from "./feed-report";

/**
 * THE BANKS READ THROUGH THE AGGREGATOR, by Source: the name each was stored under on connecting, and what its last
 * fetch said about each account's balance. One read for the two callers that explain a missing balance (the Accounts
 * read and the net-worth read model, `noBalanceReason`), so they cannot be built from different rows.
 */
export type AggregatorBank = { label: string | null; feed: FeedReport | null };

export async function aggregatorBanks(scope: Scope): Promise<Map<string, AggregatorBank>> {
  const banks = new Map<string, AggregatorBank>();
  for (const c of await scope.store.connections.listAll()) {
    if (c.route === AGGREGATOR_ROUTE) banks.set(c.sourceId, { label: c.label, feed: parseFeed(c.feed) });
  }
  return banks;
}
