import {
  AVATAR_MENU, NAV_ITEMS, SUB_NAVS, subHref, type NavItem, type SubNav,
} from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   The command palette's entries and how a query picks among them (#112).

   PURE, AND IN `lib/` RATHER THAN IN THE COMPONENT, so the two claims worth testing
   are tested without a browser: that every place the reader can reach is in the
   list, and that a query ranks a place above an account above a Source. The
   component draws what this returns and nothing else.

   EVERY PLACE COMES FROM THE NAVIGATION TABLE (ADR-0030), never a list of its own.
   A second list of destinations is how the palette would come to offer a route the
   rail had dropped, or miss the tab added last week. Rail rows, the avatar's two
   doors, and every tab of a static section, each at the address the tab strip links
   to (`subHref`). A record's readings (`/property/12/costs`, a tax year's) are left
   out: they need a record to be about, and the palette has none to name.

   ACCOUNTS GO TO THE ALL TAB FILTERED TO THEM, and a Source goes to Sources. The
   account filter is the one Transactions already reads (`?account=`), so "jump to my
   Wise EUR" lands on its rows with no new Operation. A Source has no page of its
   own; Sources is where its accounts are listed.

   SEARCHING TRANSACTIONS IS A LINK, NOT A QUERY. The last entry for any text is
   `/transactions?q=…`, the filter the All tab's server query reads. The palette does
   not fetch rows itself: that would be a second search with its own ranking, and the
   page's search is paginated by the database (AGENTS.md § A paginated table…).
--------------------------------------------------------------------------- */

/** What the frame hands the palette: the reader's accounts and Sources, by name. */
export type PaletteDirectory = {
  accounts: { id: string; label: string }[];
  sources: { key: string; label: string }[];
};

export type PaletteGroup = "Go to" | "Accounts" | "Sources" | "Search";

export type PaletteEntry = {
  /** Unique within one list; the component keys rows and `aria-activedescendant` on it. */
  id: string;
  group: PaletteGroup;
  label: string;
  /** Where it sits, shown dimmed after the label: "Portfolio" for its Returns tab. */
  context?: string;
  href: string;
};

const GROUP_ORDER: PaletteGroup[] = ["Go to", "Accounts", "Sources", "Search"];

/** No more than this many rows per group, so a long account list cannot push the places off screen. */
export const PER_GROUP = 8;

function sectionEntries(item: NavItem, nav: SubNav | undefined): PaletteEntry[] {
  const own: PaletteEntry = { id: `place:${item.href}`, group: "Go to", label: item.label, href: item.href };
  if (!nav || nav.dynamic) return [own];
  /* THE FIRST TAB IS THE SECTION ITSELF (`subHref` gives it the bare route), so it is
     not listed twice: "Portfolio" is the Allocation tab already. */
  return [own, ...nav.items.slice(1).map((tab): PaletteEntry => {
    const href = subHref(nav, tab.key);
    return { id: `place:${href}`, group: "Go to", label: tab.label, context: item.label, href };
  })];
}

/** Every place the reader can go, in the rail's order and then the avatar's. */
export function placeEntries(): PaletteEntry[] {
  return [...NAV_ITEMS, ...AVATAR_MENU]
    .filter((item) => item.status === "ready")
    .flatMap((item) => sectionEntries(item, SUB_NAVS.find((n) => n.path === item.href)));
}

export function directoryEntries(directory: PaletteDirectory): PaletteEntry[] {
  return [
    ...directory.accounts.map((a): PaletteEntry => ({
      id: `account:${a.id}`, group: "Accounts", label: a.label, context: "Transactions",
      href: `/transactions?${new URLSearchParams({ account: a.id })}`,
    })),
    ...directory.sources.map((s): PaletteEntry => ({
      id: `source:${s.key}`, group: "Sources", label: s.label, href: "/sources",
    })),
  ];
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * How well an entry answers a query, or null when it does not.
 *
 * EVERY WORD OF THE QUERY MUST START A WORD OF THE ENTRY, its label or its context:
 * "port ret" finds Portfolio's Returns and "rules" finds Categories & rules. A plain
 * substring match would put "Positions" under "it" and "Sources" under "our", and a
 * fuzzy one ranks by an arithmetic the reader cannot predict. A match on the label
 * ranks above one that needed the context, and a label that starts with the query
 * above both.
 */
function score(entry: PaletteEntry, query: string[]): number | null {
  const label = words(entry.label);
  const all = [...label, ...words(entry.context ?? "")];
  if (!query.every((q) => all.some((w) => w.startsWith(q)))) return null;
  if (label[0]?.startsWith(query[0]!)) return 0;
  return query.every((q) => label.some((w) => w.startsWith(q))) ? 1 : 2;
}

/**
 * The rows to show for a query, grouped and ordered.
 *
 * An empty query lists the places only: the palette opened with nothing typed is a
 * map of the app, and every account in it would bury that. Any text adds the search
 * entry last, so Enter on a query nothing else matched still does something useful.
 */
export function paletteResults(entries: PaletteEntry[], raw: string): PaletteEntry[] {
  const text = raw.trim();
  if (!text) return entries.filter((e) => e.group === "Go to");
  const q = words(text);
  const matched = entries
    .map((entry, i) => ({ entry, i, s: q.length ? score(entry, q) : null }))
    .filter((m): m is { entry: PaletteEntry; i: number; s: number } => m.s !== null)
    .sort((a, b) =>
      GROUP_ORDER.indexOf(a.entry.group) - GROUP_ORDER.indexOf(b.entry.group) || a.s - b.s || a.i - b.i);
  const capped = GROUP_ORDER.flatMap((g) => matched.filter((m) => m.entry.group === g).slice(0, PER_GROUP));
  return [
    ...capped.map((m) => m.entry),
    {
      id: "search", group: "Search", label: `Search transactions for “${text}”`,
      href: `/transactions?${new URLSearchParams({ q: text })}`,
    },
  ];
}
