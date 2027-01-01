/* ---------------------------------------------------------------------------
   Routes that moved to a different section, and where they went.

   THE LEGACY `?view=` / `#hash` REDIRECT CANNOT EXPRESS THIS. `legacyTabTarget`
   answers "this reading is now a tab of the SAME section", and it is called by
   the section's own page, so it only ever runs on a path that still exists. A
   page that left for another section (ADR-0038: `/accounts` to `/sources`, and
   so on) has no page left to call anything, and a bookmark or a link from an
   email, the README or an agent's memory would meet a 404 on a path the reader
   was entitled to keep.

   ONE LIST, AND IT IS DATA. A move is a line in `MOVED_ROUTES`; nothing else in
   the app changes. `next.config.ts` turns the list into Next `redirects()`
   entries, which answer with a 308 BEFORE the proxy and before any page renders,
   and which pass the request's query string through to the destination
   (`redirects.md`: "any query values provided in the request will be passed
   through"), so a bookmarked filter survives the move. 308 and not 307 so the
   reader's bookmark and any cache are rewritten.

   REJECTED: a page-level `permanentRedirect()` per moved route, the way
   `redirectLegacyTab` does for a tab. It needs a page file kept alive at the old
   path for ever, each one hand-writing its own redirect (the thing this list
   exists to stop: "no page hand-writes a redirect for a moved route"), and it
   runs after the proxy's login redirect, so a signed-out bookmark would bounce
   through sign-in to a path that then redirects again. REJECTED TOO: a branch in
   `proxy.ts`. That file says it is not the authorisation boundary and must not
   widen; a path map does not belong in it, and a config redirect needs no
   matcher entry to stay in step with.

   THIS FILE IS PURE, with no icons and no imports, because `next.config.ts`
   loads it at build time and `lib/navigation.ts` (which re-exports it, so the
   table stays the one map of the app) pulls in a whole icon set.

   EXACT PATHS BY DEFAULT. A `from` is matched whole: `/settings/rules` moving does
   not move `/settings/rules/12`, and a prefix match would swallow a route that did
   not move. A move that carries children says so with `subtree: true` (#172), which
   is needed the day the children are dynamic (`/insights/wrapped/2026/share`) and so
   cannot be listed: it is refused while any page is still left below its source. `moved-routes.test.ts`
   refuses a `from` that still has a page (the redirect would shadow it), a `to`
   with no page, a chain (a `to` that is itself a `from`) and any character Next
   would read as a pattern.
--------------------------------------------------------------------------- */

export interface MovedRoute {
  /** The path that no longer has a page. Exact, starts with `/`, no pattern syntax. */
  from: string;
  /** The route that answers for it now. A page that exists. */
  to: string;
  /**
   * A QUERY PARAMETER THE REQUEST MUST CARRY for the move to apply, which is how a path that
   * STILL HAS A PAGE can also send some requests elsewhere (#116): `/settings` is Providers, and
   * `/settings?bank=connected` is the old home of the bank-consent result. Absent, the move is
   * unconditional and `from` may have no page.
   */
  whenQuery?: string;
  /**
   * THE PATH AND EVERY PATH BELOW IT MOVE (#172), each to the same place under `to`:
   * `/insights/wrapped/2026/share` lands on `/account/wrapped/2026/share`. One Next entry
   * with `:path*`, which matches zero or more segments, so the bare path moves too.
   */
  subtree?: true;
  /**
   * THE PATH AND EVERY PATH BELOW IT LAND ON `to` ITSELF (#177), for a removed section
   * whose dynamic children have no new home each: `/tax/2025/investments` lands on `/`,
   * where a `subtree` move would carry the rest along to a 404 at `/2025/investments`.
   */
  collapse?: true;
}

/* The moves the redesign makes are added by the tickets that move them
   (`/accounts`, `/import`, Settings' Connections). A route is listed in the commit
   that deletes its page, never before: the test below refuses a `from` that still
   has one. */
export const MOVED_ROUTES: readonly MovedRoute[] = [
  /* A Rule lives beside the queue it empties (ADR-0038). The page is the third
     Transactions tab now, and a bookmark to the old Settings tab, with its query,
     lands on it. */
  { from: "/settings/rules", to: "/transactions/rules" },
  /* WHERE DATA GETS IN IS ONE PLACE (#103, ADR-0038). Accounts' columns that appear
     nowhere else (how an account arrives, its newest day) are what Sources opens on.
     `app/accounts/` keeps its server actions and is not a route, so this exact path
     is the whole of the move. */
  { from: "/accounts", to: "/sources" },
  /* GETTING DATA IN IS ONE SECTION (#116, ADR-0038). Upload and its history are
     Sources' second tab. The bank-consent callback is NOT here: its redirect URI,
     the one the reader whitelists at the vendor, is `/banks/callback`, which did not
     move; only where it sends the reader afterwards did (`bankConsentReturnUrl`). */
  { from: "/import", to: "/sources/import" },
  /* PROVIDERS TOOK `/settings` when Connections left (#116): the first tab left is the
     bare route (`subHref`). `/settings` itself is not listed: it still has a page. */
  { from: "/settings/providers", to: "/settings" },
  /* THE TAB WAS RENAMED, NOT MOVED: "Financial profile" read as a second Profile beside
     Account's, so it is Your situation, at the route its name gives (`SETTINGS_PANELS`). */
  { from: "/settings/financial-profile", to: "/settings/situation" },
  /* AN OLD CONNECTIONS BOOKMARK IS THE BARE `/settings`, CARRYING THE CONSENT RESULT (#116). Before
     Connections left, the bank callback landed on `/settings?bank=...&reason=...&source=...`, and a
     reader may have kept it. Only the request with the result parameter moves: the bare path is
     Providers now and stays so. Next passes the rest of the query through. */
  { from: "/settings", to: "/sources/connections", whenQuery: "bank" },
  /* WRAPPED OUTLIVES INSIGHTS AS ACCOUNT'S FOURTH TAB (#172, spec #170). Its list is
     `/account/wrapped`, and a year's story and its share image keep their shape under the
     new prefix, so a link from the Overview's notice, a shared preview or an agent's
     memory lands on the same year. A subtree, because the years are dynamic. */
  { from: "/insights/wrapped", to: "/account/wrapped", subtree: true },
  /* GOALS, RETIREMENT AND THE INSURANCE PLACEHOLDER LEFT CORE (#173, ADR-0044). They
     have no new home, so a bookmark lands on the Overview rather than on a 404. */
  { from: "/goals", to: "/" },
  { from: "/goals/retirement", to: "/" },
  { from: "/insurance", to: "/" },
  /* INSIGHTS LEFT CORE (#174, spec #170). The page and the advice on it are gone; the
     findings it ranked are still computed (`lib/signals.ts`, `GET /signals`) and the
     Overview's banner still shows the ones worth a card, so a bookmark lands there. */
  { from: "/insights", to: "/" },
  /* THE TAX PACK LEFT CORE (#177, ADR-0044): its years, their readings, the print sheet
     and the export all land on the Overview. Collapsed, because a Tax year has no home
     to carry its path to. */
  { from: "/tax", to: "/", collapse: true },
  /* ALLOCATION AND POSITIONS ARE ONE TAB AGAIN, Holdings (ADR-0048), at the section's bare
     route. They were split because the pair measured 2.8 screens, 1,461px of it the table;
     with a ranked list for the shape and a page of 25 rows it is one question. */
  { from: "/portfolio/positions", to: "/portfolio" },
];

/** One Next `redirects()` entry per move: permanent, query string carried by Next. */
export function movedRedirects(
  moves: readonly MovedRoute[] = MOVED_ROUTES,
): {
  source: string; destination: string; permanent: true; has?: { type: "query"; key: string }[];
}[] {
  return moves.map((m) => ({
    source: m.subtree || m.collapse ? `${m.from}/:path*` : m.from,
    destination: m.subtree ? `${m.to}/:path*` : m.to,
    permanent: true,
    ...(m.whenQuery ? { has: [{ type: "query" as const, key: m.whenQuery }] } : {}),
  }));
}

/** What Next would read as a pattern in a `source`, which a literal path must not contain. */
const PATTERN_SYNTAX = /[:*()?{}[\]+\\]/;

/**
 * The problems with a list of moves, as sentences; empty when it is sound.
 * `routeExists` is the caller's answer to "is there a page at this path" and
 * `routeBelow` to "is there a page anywhere under it", so the check is the same over
 * the real list and over a list a test supplies.
 */
export function movedRouteProblems(
  moves: readonly MovedRoute[], routeExists: (path: string) => boolean,
  routeBelow: (path: string) => boolean = () => false,
): string[] {
  const problems: string[] = [];
  const froms = new Set<string>();
  for (const { from, to, whenQuery, subtree, collapse } of moves) {
    if (!from.startsWith("/") || !to.startsWith("/")) problems.push(`${from} -> ${to}: paths start with "/"`);
    if (PATTERN_SYNTAX.test(from)) problems.push(`${from}: a source with pattern syntax is not an exact path`);
    if (whenQuery !== undefined && PATTERN_SYNTAX.test(whenQuery)) {
      problems.push(`${from}: a query key with pattern syntax is not a literal name`);
    }
    if (from === to) problems.push(`${from}: moves onto itself`);
    /* A CONDITIONAL MOVE MAY SHARE ITS SOURCE WITH A PAGE, and with another condition: it is the
       (path, parameter) pair that must be listed once. */
    const id = `${from}?${whenQuery ?? ""}`;
    if (froms.has(id)) problems.push(`${from}: listed twice`);
    froms.add(id);
    if (whenQuery === undefined && routeExists(from)) problems.push(`${from}: still has a page, so the redirect would shadow it`);
    /* A SUBTREE SHADOWS EVERYTHING UNDER IT, so a page left down there is the same fault. And
       it carries no condition: `has` would have to hold for every child, which is a second
       kind of move nobody has asked for. */
    if ((subtree || collapse) && routeBelow(from)) problems.push(`${from}: still has a page below it, so the subtree redirect would shadow it`);
    if ((subtree || collapse) && whenQuery !== undefined) problems.push(`${from}: a subtree move cannot be conditional on a query`);
    if (subtree && collapse) problems.push(`${from}: a move either carries its subtree or collapses it, not both`);
    if (!routeExists(to)) problems.push(`${from} -> ${to}: ${to} is not a route`);
  }
  for (const { from, to } of moves) {
    if (froms.has(`${to}?`)) problems.push(`${from} -> ${to}: ${to} is itself moved, so list the final home`);
  }
  return problems;
}
