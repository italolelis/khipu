import type { RouteSpanRow } from "@/domain/reporting";
import type { RowRoute } from "@/domain/transactions";
import { mintedSourceCountry } from "@/lib/aggregators/identity";
import type { Scope } from "@/lib/scope";
import { getAdapter } from "./registry";
import { AGGREGATOR_ROUTE, DEFAULT_ROUTE } from "@/domain/connections";

/* ---------------------------------------------------------------------------
   WHICH ROUTE OWNS A DAY OF AN ACCOUNT (#84, ADR-0015, GLOSSARY § Route).

   One bank can now arrive by more than one Route: its own API, a Statement the
   reader uploads, an Aggregator. No row from one Route is ever compared with a
   row from another (no field beyond the amount is common to all of them), so
   two Routes must never both supply the same day of one account. The Route that
   arrived first keeps its days; a newcomer fills only the days outside them.

   DERIVED FROM THE ROWS, NOT STORED AS A SPAN RECORD. The alternative was a
   `route_spans` table the importer extended on every import. It would be a
   second source of truth beside the rows that already answer the question
   (ADR-0008: a stored result must be rebuildable from the grain and refreshed by
   every event that moves its inputs), and it would drift the first time a row
   was deleted or an account merged. So the grain carries the fact instead —
   `transactions.route`, which Route delivered the row — and a span is read off
   it: per account and Route, the first and last day delivered and when the
   Route's first row arrived (`Reporting.routeSpans`). Nothing to refresh, and
   nothing to rebuild.

   WHAT THE ROWS CANNOT SAY, AND WHERE IT COMES FROM INSTEAD:

     · Whether a Route is still delivering. A Statement is a file: its days end
       at its last row. An API or Aggregator Route with a Connection is LIVE: its
       span runs open from its first row, so an old Statement imported after a
       bank was connected fills only the days before the Connection's first row,
       never the gap after its last sync. Read from the Connection rows, which
       exist exactly while a Route is set up; disconnecting closes the span at
       its last row, and the rows stay.
     · A boundary the reader sets (#86's switch). The switch day ends one Route
       and the other begins the day after; that is a decision, not a fact the
       rows hold, so it is the one thing that must be stored: `connections.last_day`
       on the retired Route's row, read in `routeSpans` below. It enters here as
       `RouteState.lastDay`: a Route with a last day is RETIRED (GLOSSARY), its
       span closed there, and the switch Operation (`services/bank-switch.ts`)
       is what sets it. The newcomer needs no stored first
       day: once the incumbent's span ends, the days after it belong to no one
       earlier, so the newcomer's rows are kept from the day after.

   A DAY BOTH CLAIM goes to the Route whose first row arrived first. Spans are
   first-to-last day, so a newcomer that filled days on both sides of a
   Statement now spans across it; the Statement arrived first and keeps its
   days, which is what lets the same file be imported again and refresh its own
   rows rather than being refused by the span around it.

   A WHOLE DAY IS THE BOUNDARY (ADR-0015). A Statement exported mid-day owns
   that whole day, and a row booked later that day by another Route is not
   imported. That is the price of never comparing rows across Routes.

   A ROW FROM BEFORE THE COLUMN has `route` NULL and reads as the Source
   adapter's own Route: one Source had exactly one adapter then, so an API
   adapter's rows are `api` and a file adapter's `statement`. A minted
   Aggregator Source has no adapter and its rows are `aggregator`. Manual rows
   came by no Route and are not read at all.
--------------------------------------------------------------------------- */

/** One Route's days on one account. `to` null = still delivering (live). */
export type RouteSpan = {
  route: RowRoute;
  from: string;
  to: string | null;
  /** Epoch seconds: when this Route's first row on the account was imported. */
  arrived: number;
  rows: number;
};

/**
 * What the Connections say about a Route: it exists (so it is live), and, once
 * #86 retires it, the last day it owns. A Statement never has one.
 */
export type RouteState = { sourceId: string; route: RowRoute; lastDay?: string | null };

/** The Route a row from before `transactions.route` came by. See the header. */
export function legacyRoute(institution: string | null): RowRoute {
  if (institution && mintedSourceCountry(institution) !== null) return "aggregator";
  const adapter = institution ? getAdapter(institution) : undefined;
  return adapter?.kind === "api" ? "api" : "statement";
}

/** Fixed order for a tie on `arrived`, so the answer never depends on row order. */
const TIE = { statement: 0, api: 1, aggregator: 2 } satisfies Record<RowRoute, number>;

/**
 * Fold the stored rows into spans per account. Pure: the Connection states are
 * handed in, so a test can state them.
 */
export function spansFrom(rows: RouteSpanRow[], states: RouteState[]): Map<string, RouteSpan[]> {
  const stateOf = new Map(states.map((s) => [`${s.sourceId}\n${s.route}`, s]));
  /* Merge first: a NULL group and an explicit group can name the same Route. */
  const merged = new Map<string, { institution: string | null; span: RouteSpan }>();
  for (const r of rows) {
    const route = r.route ?? legacyRoute(r.institution);
    const key = `${r.accountId}\n${route}`;
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, {
        institution: r.institution,
        span: { route, from: r.first, to: r.last, arrived: Number(r.arrived), rows: Number(r.rows) },
      });
      continue;
    }
    prev.span.from = r.first < prev.span.from ? r.first : prev.span.from;
    prev.span.to = r.last > prev.span.to! ? r.last : prev.span.to;
    prev.span.arrived = Math.min(prev.span.arrived, Number(r.arrived));
    prev.span.rows += Number(r.rows);
  }

  const out = new Map<string, RouteSpan[]>();
  for (const [key, { institution, span }] of merged) {
    const accountId = key.slice(0, key.indexOf("\n"));
    const state = institution ? stateOf.get(`${institution}\n${span.route}`) : undefined;
    if (state?.lastDay) span.to = state.lastDay;   // retired: closed at the boundary (#86)
    else if (state && span.route !== "statement") span.to = null;   // live: open
    const list = out.get(accountId) ?? [];
    list.push(span);
    out.set(accountId, list);
  }
  return out;
}

const covers = (s: RouteSpan, day: string) => s.from <= day && (s.to === null || day <= s.to);

/**
 * The Route that owns this day of an account, or `undefined` when no Route has
 * delivered it. The earliest arrival among the spans that cover it.
 */
export function ownerOf(spans: readonly RouteSpan[], day: string): RouteSpan | undefined {
  let best: RouteSpan | undefined;
  for (const s of spans) {
    if (!covers(s, day)) continue;
    if (!best || s.arrived < best.arrived || (s.arrived === best.arrived && TIE[s.route] < TIE[best.route])) {
      best = s;
    }
  }
  return best;
}

/** May `route` supply this day? Only when no other Route owns it. */
export function mayDeliver(spans: readonly RouteSpan[], route: RowRoute, day: string): boolean {
  const owner = ownerOf(spans, day);
  return !owner || owner.route === route;
}

/**
 * Every span on these accounts, read now. The Connections are read through
 * `listAll`, every route, because a second Route is exactly what this asks about.
 */
export async function routeSpans(scope: Scope, accountIds: string[]): Promise<Map<string, RouteSpan[]>> {
  if (!accountIds.length) return new Map();
  /* One after the other: inside a transaction both reads share one client. */
  const rows = await scope.store.reports.routeSpans(accountIds);
  const connections = await scope.store.connections.listAll();
  const states: RouteState[] = connections
    .filter((c) => c.route === DEFAULT_ROUTE || c.route === AGGREGATOR_ROUTE)
    .map((c) => ({ sourceId: c.sourceId, route: c.route as RowRoute, lastDay: c.lastDay }));
  return spansFrom(rows, states);
}

/** How the preview names the Route that already has a day. */
export function routeLabel(route: RowRoute): string {
  return route === "statement" ? "an earlier statement"
    : route === "api" ? "the bank's own connection"
    : "the bank connection";
}
