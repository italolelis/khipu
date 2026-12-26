/* ---------------------------------------------------------------------------
   The map of the app, in one place.

   EIGHT TOP-LEVEL TABS PLUS A LOOSE LINK was already too many, and three of the
   eight were placeholders. Adding insurance and subscriptions would have made
   ten. A row of ten peers says everything is equally important, which is the
   same as saying nothing is.

   So: one destination and three groups, by the QUESTION each answers.

     Overview   what is going on
     Money      what happens month to month     — it moves, you sort it, you plan it
     Wealth     what you own and owe            — it accumulates
     Plan       what you are aiming at          — it is in the future

   Retirement is gone as a top-level idea, because it is a goal with a date on
   it and nothing else. Keeping it separate implied the app treats it as a
   different KIND of thing, which it does not and should not.

   NOT-YET-BUILT SECTIONS STAY IN THE MENU and stay clickable. Hiding them
   would make the app look smaller than it is and give a reader no way to find
   out what is coming; greying them out invites clicking something that does
   nothing. They open a page that says what the section will do and what it
   will read from — which is also the honest answer to "does this app do
   insurance?": not yet, and here is the shape of it.

   One list, consumed by the nav and by the dashboard's content switch, so a
   section cannot exist in the menu without a panel or the other way round.
--------------------------------------------------------------------------- */

import {
  Activity, ArrowLeftRight, Award, Bitcoin, Briefcase, Building2, CalendarDays, ChartPie,
  ClipboardList, Coins, Cog, FileText, FileUp, FolderOpen, HandCoins, KeyRound, Landmark, LayoutDashboard, Lightbulb, LineChart,
  Plug, Receipt, Repeat, Ruler, Scale, ScrollText, SlidersHorizontal, Table2,
  Tags, Target, Umbrella, UserRound, Wallet, ListChecks,
  type LucideIcon,
} from "lucide-react";
/* The three groups' own marks (#110), on their own line so a neighbouring edit to the list above does not meet this one. */
import { Banknote, Compass, TrendingUp } from "lucide-react";
/* Account's Wrapped tab (#172), on its own line for the same reason. */
import { Gift } from "lucide-react";

export type NavStatus = "ready" | "soon";

/* --- MOVED ROUTES (#114): paths that left for another section. The list and the
   argument for where it redirects live in `moved-routes.ts`; re-exported so this
   stays the one map of the app. --- */
export { MOVED_ROUTES, type MovedRoute } from "./moved-routes";
/* --- end MOVED ROUTES --- */

export type NavItem = {
  /** The nav key, and the last segment of the route. */
  key: string;
  label: string;
  /**
   * The mark that stands for this section when the rail carries no labels.
   *
   * ON THE ITEM, not in a lookup keyed on `key`, because a second list can
   * silently disagree with this one — a section added here would render a blank
   * square and nothing would say so. The type makes it impossible to add a section
   * without deciding its mark.
   *
   * DISTINCT FROM ITS READINGS' MARKS, which is a real constraint now that both
   * levels are in one rail: Portfolio is a `Briefcase` and its Holdings reading is
   * a `ChartPie`, because the first pass gave the section and its own first reading
   * two versions of the same pie and they read as one item drawn twice.
   */
  icon: LucideIcon;
  /**
   * Its route. EVERY SECTION HAS ONE NOW.
   *
   * They used to be tabs behind a `#hash`, which meant a section had no address
   * the server could see — so one page component loaded every section's data on
   * every visit. Measured on a real database that was 839ms and 461 kB per load,
   * two thirds of it for sections the reader was not looking at. A route only
   * loads its own.
   */
  href: string;
  status: NavStatus;
  /** One line, shown in the menu. What the section answers, not what it is. */
  blurb: string;
};

export type NavGroup = {
  key: string;
  label: string;
  /**
   * The group's own mark, for the phone's bottom bar (#110), where a group is a button
   * and needs one. On the group rather than borrowed from its first section for the
   * reason `NavItem.icon` is on the item: a second list keyed on `key` can disagree.
   */
  icon: LucideIcon;
  items: NavItem[];
};

export const OVERVIEW: NavItem = {
  key: "overview",
  label: "Overview",
  href: "/",
  status: "ready",
  icon: LayoutDashboard,
  blurb: "Where things stand, and what is worth doing next.",
};

/**
 * What is worth doing, ranked by what it is worth.
 *
 * BESIDE OVERVIEW AND OUTSIDE THE GROUPS, because it belongs to none of them.
 * A finding about idle cash, a concentrated position and an unused allowance is
 * one ranked list that spans Money and Wealth, and filing it under either would
 * make the reader look in the wrong place for half of it.
 *
 * NOT `Sparkles`, WHICH IS THE ASSIST MARK. This route is deterministic first —
 * `lib/signals.ts` computes every figure on it and a model only orders and
 * explains them. An icon that says "AI tab" would describe the one part of the
 * page that is optional and degrade-able, and would put the app's most
 * checkable numbers behind a mark meaning "generated".
 *
 * AND NO COUNT BADGE ON THE ROW. `docs/concepts/design.md` § Patterns to refuse names a
 * persistent badge that means nothing, with the review quote attached: "I have
 * to launch and close the app several times for the annoying red number to
 * disappear". The figure lives on the page, where it can be checked. The rail
 * now DOES carry counts on other rows (`RAIL_COUNT_ROWS`), which is why the
 * refusal is asserted rather than assumed: `rail-counts.test.ts` fails the day
 * this key appears in that table.
 */
export const INSIGHTS: NavItem = {
  key: "insights",
  label: "Insights",
  href: "/insights",
  status: "ready",
  icon: Lightbulb,
  blurb: "What is worth doing, ranked by what it is worth a year.",
};

/* --- SOURCES (#103, ADR-0038). One delimited block, because other tickets edit this
   file at the same time. -------------------------------------------------------

   WHERE DATA GETS IN, AND HOW FRESH IT IS, at the head of the rail where Import was.
   It answers "is my data current?" on one page: each Source, its accounts, each
   account's Route and its latest day. It replaced TWO rows: Accounts, which sat last
   in Money although everything it reports is a stock and its two columns that appear
   nowhere else (how an account arrives, and its newest day) are exactly this
   question, and Import, whose upload and history are Sources' second tab now
   (`SOURCES_NAV`, #116). `/accounts` and `/import` redirect here (`MOVED_ROUTES`).

   THE ONLY ROW THAT CARRIES THE `stale` COUNT (`RAIL_COUNT_ROWS`), read from
   `lib/source-freshness.ts` through the frame, the same function the page's hero
   reads, so the two cannot disagree. */
export const SOURCES: NavItem = {
  key: "sources",
  label: "Sources",
  href: "/sources",
  status: "ready",
  icon: Landmark,
  blurb: "Every account, how its data arrives and how fresh it is.",
};
/* --- end SOURCES --- */

export const NAV_GROUPS: NavGroup[] = [
  {
    key: "money",
    icon: Banknote,
    label: "Money",
    items: [
      { key: "cashflow", href: "/cashflow", label: "Cashflow", status: "ready", icon: ArrowLeftRight,
        blurb: "Where each month's money came from and went." },
      { key: "budget", href: "/budget", label: "Budget", status: "ready", icon: Wallet,
        blurb: "What you planned to spend, against what a month actually costs." },
      { key: "transactions", label: "Transactions", href: "/transactions", status: "ready", icon: Receipt,
        blurb: "Every row, searchable — sort them, split them, write rules." },
      /* SUBSCRIPTIONS, MEMBERSHIPS AND POLICIES — NOT EVERY RECURRING OUTFLOW.
         This was briefly renamed "Commitments" and broadened, which was the
         wrong correction to the right complaint. A list holding rent, childcare
         and electricity alongside two streaming services is confusing, but the
         fix is to narrow what belongs here, not to widen the word.

         Rent and the electricity bill are CASHFLOW: they recur, they are already
         reported, and there is no decision to make about them. What belongs here
         is what you chose to sign up to and could choose to stop — which is also
         exactly the set where a notice period is worth knowing. */
      { key: "subscriptions", href: "/subscriptions", label: "Subscriptions", status: "ready", icon: Repeat,
        blurb: "Subscriptions, memberships and policies — what they cost a year, and the last day you can stop each one." },
    ],
  },
  {
    key: "wealth",
    icon: TrendingUp,
    label: "Wealth",
    items: [
      { key: "networth", href: "/networth", label: "Net worth", status: "ready", icon: Scale,
        blurb: "Everything you own, less everything you owe." },
      { key: "portfolio", href: "/portfolio", label: "Portfolio", status: "ready", icon: Briefcase,
        blurb: "Holdings, returns, and what the market did versus what you paid in." },
      /* The blurb describes what it does TODAY, not the roadmap. Cashflow, equity
         build and return to an exit year are still ahead; promising them in a
         menu the reader can click is the same overclaim as a figure the app
         cannot defend. */
      /* The wording is the glossary's. GLOSSARY.md lists "worth" under Valuation's
         _Avoid_ and "debt" under Loan's, precisely because both blur a claim into
         a fact — which is the distinction this whole feature turns on. */
      { key: "property", href: "/property", label: "Property", status: "ready", icon: Building2,
        blurb: "Each purchase, what it cost, what is borrowed against it, and any valuation on file." },
      /* IN WEALTH, AND NOT IN NET WORTH. Those two sit oddly together on purpose:
         employer equity is unmistakably part of what a reader owns, and it has no
         defensible price — no market, no quote, no feed — so it can be reported
         beside the figure this app promises and never inside it. Filing it
         anywhere else would imply the app had another reason for keeping it out.

         The blurb says what the section does TODAY. Vesting, a Scenario value and
         the document prefill are ahead of it; promising them in a menu the reader
         can click is the same overclaim as a figure the app cannot defend. */
      { key: "equity", href: "/equity", label: "Equity", status: "ready", icon: Award,
        blurb: "Grants an employer gave you, and how many units they come to. Never part of net worth." },
      /* TAX (#46), LAST IN WEALTH: a Tax pack is what the reader owns and earned, read
         back as the lines of the official forms. The blurb says what it never does,
         because "tax" in a finance app invites the one figure this section refuses
         to state (ADR-0036). */
      { key: "tax", href: "/tax", label: "Tax", status: "ready", icon: FileText,
        blurb: "Each year's official forms, line by line, with the figure to type in. Never the tax owed." },
    ],
  },
  {
    key: "plan",
    icon: Compass,
    label: "Plan",
    items: [
      /* NO LONGER "SOON", and the blurb's promise of retirement is kept by the
         section's second reading (`GOALS_NAV`): a Goal with a longer date on it
         and a different kind of funding. */
      { key: "goals", href: "/goals", label: "Goals", status: "ready", icon: Target,
        blurb: "Goals with dates — retirement included — and whether you are on pace." },
      /* A LENS OVER COMMITMENTS, NOT A SECOND STORE. A policy already lives in
         Commitments: it has a premium, a cycle, a notice period, a minimum term
         and a rollover, and every one of those is the same machinery a phone
         contract needs. What Insurance adds is the half a bank feed can never
         show — what the money BUYS. Building it as its own table would mean two
         renewal dates for one policy, and the one that is wrong would be
         whichever the reader did not open. */
      { key: "insurance", href: "/insurance", label: "Insurance", status: "soon", icon: Umbrella,
        blurb: "What your policies actually cover, read alongside the premiums already in Commitments." },
    ],
  },
];

/** Every navigable section, flattened. */
/**
 * Settings, behind the avatar at the rail's foot (#102, ADR-0038).
 *
 * IT WAS A ROW AT THE FOOT OF THE RAIL, AND IS NOT ONE NOW. The rail lists only
 * places that show money; Settings configures the app that shows it, so it is one
 * of the two doors in `AVATAR_MENU` and no longer in `NAV_ITEMS`. The reason it
 * was a row in the first place — a route with no row has nowhere to list its own
 * nine panels — is answered by its tab strip (`SETTINGS_NAV`), which is drawn
 * under the page title and never needed the rail to hold it. `NAMED_ROUTES` still
 * names it, so the app bar does not go blank on `/settings`.
 */
export const SETTINGS_SECTION: NavItem = {
  key: "settings",
  label: "Settings",
  href: "/settings",
  status: "ready",
  icon: Cog,
  /* IT SAID "Sources, categories, rules and the data behind every figure", and
     three of those four had stopped being true: Sources is Connections, "the data
     behind every figure" was Accounts and Activity, and both have left. A blurb
     that describes the page as it was is worse than none — it is the menu
     promising a destination that no longer exists. IT THEN SAID "Connections,
     categories and rules, provider keys, ...", which was the second such version:
     Connections left for Sources (#116) and rules for Transactions (ADR-0038), so
     it names what is here, its three tabs (`SETTINGS_PANELS`). */
  blurb: "Provider keys, your situation, and how the app behaves.",
};

/** Every row the rail draws: places that show money, and Sources. Not Settings or Account (`AVATAR_MENU`), and no Import or Connections row: they are Sources' tabs (`SOURCES_NAV`). */
export const NAV_ITEMS: NavItem[] = [
  OVERVIEW, INSIGHTS, SOURCES, ...NAV_GROUPS.flatMap((g) => g.items),
];

/**
 * Sign-in details, which is a route with no row in the rail.
 *
 * BEHIND THE AVATAR WITH SETTINGS (`AVATAR_MENU`), and that is the point rather
 * than an omission: docs/concepts/design.md § 4 files account surfaces behind one
 * avatar, and a rail row would put the two doors back.
 *
 * IT STILL HAS TO BE NAMEABLE, WHICH IS WHY IT IS DECLARED AT ALL. The app bar's
 * `SectionName` reads the label for "where you are" out of `NAMED_ROUTES` by longest
 * prefix, so a route absent from every list renders an empty heading in the
 * chrome — silently, on the one route this change moved out of Settings, where it
 * had previously read "Settings". Not caught by any test, because nothing asserted
 * that every route the reader can reach has a name.
 */
export const ACCOUNT_SECTION: NavItem = {
  key: "account",
  label: "Account",
  href: "/account",
  status: "ready",
  icon: UserRound,
  blurb: "Your name and email, how you sign in, and the access tokens you have given out.",
};

/**
 * Every route the chrome can name, which is a longer list than the rail draws.
 *
 * SEPARATE FROM `NAV_ITEMS` IN BOTH DIRECTIONS. The rail must not draw Settings or
 * Account — they are behind the avatar — and the app bar must not go blank on them.
 * Two lists with one purpose each, rather than one list doing neither job properly.
 */
export const NAMED_ROUTES: NavItem[] = [...NAV_ITEMS, SETTINGS_SECTION, ACCOUNT_SECTION];

/* --- THE FRAME (#102): the avatar menu's destinations and the rail's counts. One
   delimited block, because other tickets edit this file at the same time. ---------

   THE AVATAR MENU'S TWO DESTINATIONS, in the order the menu lists them: who you are,
   then how the app behaves. Sign out is an action, not a route, so it is not here.
   Data rather than markup so a test can say what is behind the avatar and what is
   not, and so the menu cannot grow a third door without a diff in this list. */
export const AVATAR_MENU: NavItem[] = [ACCOUNT_SECTION, SETTINGS_SECTION];

/**
 * What the frame's own data can say is waiting, per kind of count.
 *
 * `review` is Transactions' Review queue: uncategorised rows plus the model's Rules
 * not yet acted on, the SAME figure the Transactions tab and heroes show
 * (`services/review.ts`). `stale` is how many Sources are stale
 * (`lib/source-freshness.ts`, #103), the figure the Sources hero names. It is
 * optional so the frame can be drawn without it.
 */
export type RailCounts = { review: number; stale?: number };
export type RailCountSlot = keyof RailCounts;

/** The tone a rail text is set in: a count reads as a quantity, a staleness as a warning. */
export type RailTextTone = "muted" | "warn";
/** What the rail, the sheet and the top bar print beside a row: its words and the tone they take. */
export type RailText = { text: string; tone: RailTextTone };

/**
 * How each slot reads. A count says how many; a staleness says it in a word, in
 * the warning tone, because "1" beside Sources would be a number with no meaning.
 * Tone names come from `components/ui/tone.ts`; the colour is chosen there.
 */
export const RAIL_COUNT_SLOTS: Record<RailCountSlot, { tone: RailTextTone; text: (n: number) => string }> = {
  review: { tone: "muted", text: (n) => String(n) },
  stale: { tone: "warn", text: (n) => `${n} stale` },
};

/**
 * WHICH ROWS MAY CARRY A COUNT, by nav key — and the absence of a row here is the rule.
 *
 * INSIGHTS IS DELIBERATELY NOT IN IT AND WILL NOT BE. The figure on that route lives
 * on the page, where it can be checked; a persistent badge that means nothing is
 * the one pattern the reviews are specific about ("I have to launch and close the
 * app several times for the annoying red number to disappear" — design.md §
 * Patterns to refuse). `rail-counts.test.ts` holds the refusal.
 */
export const RAIL_COUNT_ROWS: Readonly<Record<string, RailCountSlot>> = {
  transactions: "review",
  sources: "stale",
};

/**
 * The count to draw beside a row, or null when there is none to draw.
 *
 * NULL AT ZERO, not "0": a count that is always there stops being read, and the
 * Review queue's emptiness is the good news the rail should be quiet about. NULL
 * too for a row with no slot, and for a slot the frame did not load, so "not loaded" never renders as "none".
 *
 * `rows` is a parameter only so a test can hand it a table of its own.
 */
export function railCount(
  key: string, counts: RailCounts, rows: Readonly<Record<string, RailCountSlot>> = RAIL_COUNT_ROWS,
): RailText | null {
  const slot = rows[key];
  if (!slot) return null;
  const n = counts[slot];
  if (!n || n <= 0) return null;
  const { tone, text } = RAIL_COUNT_SLOTS[slot];
  return { text: text(n), tone };
}
/* --- end THE FRAME --- */

/* --- THE PHONE'S BOTTOM BAR (#110, ADR-0038). One delimited block, because other
   tickets edit this file at the same time. ---------------------------------------

   WHAT THE BAR HOLDS, AS DATA OFF THE TABLE THE SIDEBAR READS. Overview, then one
   entry per `NAV_GROUPS` group, then Insights: the two rows the rail keeps above
   and beside the groups, with the groups between them in the rail's own order. A
   group is not a destination; it opens a sheet listing `group.items`, so a
   section added to a group appears in the sidebar and in the sheet from the same
   edit, and there is no second list to forget. Sources is not here, and not an
   omission: it is the top bar's status link (`sourcesStatus`), and Settings and
   Account are behind the avatar (`AVATAR_MENU`).

   FIVE AT MOST, which is a test (`bottom-bar.test.ts`) rather than a hope: a bar
   of six is a bar whose labels truncate at 412px, and the answer to a sixth group
   is a decision about the groups, not a smaller font. */
export type BarEntry =
  | { kind: "link"; item: NavItem }
  | { kind: "group"; group: NavGroup };

export const BOTTOM_BAR: readonly BarEntry[] = [
  { kind: "link", item: OVERVIEW },
  ...NAV_GROUPS.map((group): BarEntry => ({ kind: "group", group })),
  { kind: "link", item: INSIGHTS },
];

/** The most entries the bar may hold. */
export const BOTTOM_BAR_MAX = 5;

/**
 * Whether the reader is inside a destination, by the same prefix test as the rail:
 * `/property/12` is inside Property, and `/` is Overview only when it is exact.
 */
export const inItem = (item: NavItem, pathname: string) =>
  item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);

/**
 * What the top bar's Sources link says, from the count the frame already loaded.
 *
 * NOT A SECOND FRESHNESS COMPUTATION: `counts.stale` is `staleSourceFreshness`'s
 * answer, the figure the Sources hero and the sidebar's count read, so the three
 * cannot disagree. A count the frame did not load says only "Sources": "not
 * loaded" must never render as "current", the same rule `railCount` holds.
 */
export function sourcesStatus(counts: RailCounts): RailText {
  if (counts.stale === undefined) return { text: SOURCES.label, tone: "muted" };
  /* THE STALE BRANCH IS `railCount`'S, for the row that carries it: its words and its tone are
     the sidebar's, from the one table, and zero (which it returns as nothing) is "current". */
  return railCount(SOURCES.key, counts) ?? { text: "Data current", tone: "muted" };
}
/* --- end THE PHONE'S BOTTOM BAR --- */

/** Which group a section sits in, for marking the open one in the menu. */
export function groupOf(key: string): NavGroup | undefined {
  return NAV_GROUPS.find((g) => g.items.some((i) => i.key === key));
}

export const navItem = (key: string) => NAV_ITEMS.find((i) => i.key === key);

/* ---------------------------------------------------------------------------
   WITHIN A SECTION: THE READINGS, AS TABS AT ROUTES (ADR-0030).

   The rail lists sections and nothing else. A section's readings are a tab strip
   under its title, each tab its own route: `/portfolio`, `/portfolio/returns`.
   The first tab is the bare route. Filters that mean the same on every tab
   (`carry`) ride in the query; a reading is never a `?view=` or a `#hash`.

   WHY NOT THE TWO CARRIERS THIS REPLACED. A `?view=` written with `pushState` and
   a `#hash` written by an anchor were chosen to avoid recomputing a page the
   browser already held (Portfolio's analysis is 331ms). They cost an address the
   server could not see, so the page loaded every reading's data to show one, a
   hash could not be redirected, and back stepped out of the section. A route
   loads only its own reading, which is the cost the carriers were avoiding paid
   back by splitting the reads per tab.

   WHAT EARNS A TAB, and it is not "this page is long". A reading earns its own
   address when a reader would arrive wanting it and nothing else. Net worth's
   emergency fund and idle cash are two facts about one figure; Cashflow's Sankey,
   ranked bars and table are three drawings of one month and stay inside their
   card (docs/agents/navigation.md records the audit).
--------------------------------------------------------------------------- */

export type SubSection = {
  /** The value carried in the URL, and the rail's identity for it. */
  key: string;
  label: string;
  /**
   * The mark that stands for this reading when the rail carries no labels.
   *
   * A COMPONENT HERE, WHICH IS ONLY SAFE BECAUSE NOTHING PASSES ONE AS A PROP.
   * `SettingsShell` used to take an icon NAME and map it locally, and the comment
   * explaining why is worth keeping: a React component is a function, functions
   * cannot cross the server/client boundary, and passing one from a server page
   * produced "Functions cannot be passed directly to Client Components" — accurate
   * and unhelpful. Reading it out of this module inside a client component is a
   * different thing entirely, because it never crosses the boundary. If a server
   * component ever needs to hand one of these downward, it hands the KEY.
   */
  icon: LucideIcon;
  /** One line, shown on the page beside the reading it names. */
  blurb: string;
  /**
   * Sits behind the strip's "More" menu instead of being a tab of its own (ADR-0038).
   *
   * A PROPERTY OF THE TABLE, NOT OF THE COMPONENT, so which readings a phone has
   * room for is decided where the readings are named and asserted on that data
   * (`splitTabs`). The route is untouched: an overflow reading keeps its address,
   * its legacy `?view=` link and its place in the page-contract loop. The first
   * reading is the bare route and may not be overflow.
   */
  overflow?: boolean;
};

export type SubNav = {
  /**
   * True when the readings belong to a RECORD rather than to a route.
   *
   * `/property/12` has readings; `/property` is a list of records and has none. So
   * this nav matches one segment past its path, and — unlike the others — cannot be
   * expanded from anywhere else in the rail: "Property → Costs" has no answer until
   * a reader has said WHICH property, and a submenu that needs an argument the rail
   * does not have is a submenu that would guess.
   */
  dynamic?: boolean;
  /**
   * The `NavItem.key` this belongs under.
   *
   * Settings has no `NavItem` — it lives behind the avatar rather than in the
   * section menu — which is why `label` below is a field and not a lookup. The
   * first version derived it from `NAV_ITEMS` and the settings rail announced
   * itself as "Section readings".
   */
  section: string;
  /** What the rail is a rail OF. Shown at its head, and in its accessible name. */
  label: string;
  /** The route every reading shares. */
  path: string;
  /**
   * The query parameters that survive a change of tab: the filters
   * (a date range, an account, a search) that mean the same thing on every tab.
   * Named per section rather than carried wholesale, because a parameter one tab
   * reads and another ignores is a filter that silently does nothing there.
   */
  carry?: string[];
  items: SubSection[];
};

/**
 * Portfolio's eight readings.
 *
 * SEVEN BECAUSE FIVE WAS STILL THE LONGEST ROUTE IN THE APP, measured at 1440×900
 * against the real database after the rail shipped:
 *
 *     Realised   3.8 screens    Holdings   2.8 screens    Returns  2.8 screens
 *
 * against the 2.5-screen budget docs/concepts/design.md sets and only the overview is tested
 * against. Two of those three were one reading answering several questions, which
 * is the same defect the route itself had before it was split into five — a split
 * fixes the level it is applied at and says nothing about the level below.
 *
 * WHAT CAME APART, AND WHAT DELIBERATELY DID NOT:
 *
 *   Holdings → Allocation + Positions. "Where is the money" and "what are the
 *   twenty-four rows" are different questions, and the second was 1,461px of the
 *   view's 2,498. The original argued allocation belonged above the table, and it
 *   was right about ORDER — a reader met their portfolio as a list of complaints
 *   about it before that fix. Order is not co-location: the allocation bar answers
 *   at a glance and the table is what you open when the glance was not enough.
 *
 *   Returns → Returns + By month. The matrix is the densest thing in the app and
 *   its most detailed reading of one index — fifteen columns, and the widest table
 *   in the app, which is the table the frame's whole breakpoint was derived from.
 *   It earns its own address more than anything else on this route.
 *
 *   Risk stays INSIDE Returns, against the pattern. Drawdown and volatility are
 *   properties of the line they sit under — "beside the shape they describe" is the
 *   reason they were put in that card — and a Risk reading would be three tiles
 *   describing a curve on a different screen.
 *
 *   AND THE KEYS CHANGED, so `?view=holdings` is a link nobody can honour any more.
 *   `subActive` lands it on the first reading rather than on a page with a hero and
 *   no body, which is the documented fallback and the right one — but it is a silent
 *   redirect, so it is recorded here rather than left for someone to discover. The
 *   two halves of the old Holdings are `allocation` and `positions`; nothing outside
 *   this repo had the old link.
 *
 *   Realised stays one reading, and it is still the longest. Its length was a page
 *   of table — fifty rows at 55px — and not several questions, so the honest fix
 *   was the page size rather than a split: `DEFAULT_PAGE_SIZE` is 25 now and the
 *   view measures 2.8 screens. Splitting a record of sales into two records of
 *   sales would have been inventing a question to match a measurement.
 */
export const PORTFOLIO_VIEWS: SubSection[] = [
  { key: "allocation", label: "Allocation", icon: ChartPie,
    blurb: "How the money is spread — by asset class, region or broker." },
  { key: "positions", label: "Positions", icon: Table2,
    blurb: "Every holding, what it cost, what it is worth, and its weight in the whole." },
  /* THE SESSION IN PROGRESS, and not the first reading because it polls a
     throttled feed once a minute — opening Portfolio should not start that.
     Its own address because "how is it doing today" is a question a reader
     arrives with and nothing else here answers: every other reading is built
     from closes. Coins are not in it; they stream on Crypto. */
  { key: "today", label: "Today", overflow: true, icon: Activity,
    blurb: "Your securities through today's session, at prices that say when they traded." },
  { key: "returns", label: "Returns", icon: LineChart,
    blurb: "What the investments did, time-weighted, against money paid in and a benchmark." },
  { key: "months", label: "By month", overflow: true, icon: CalendarDays,
    blurb: "Every month since inception, and what each year did — the same index the curve is drawn from, decomposed." },
  { key: "income", label: "Income", icon: Coins,
    blurb: "Dividends received, and what the held positions are expected to pay." },
  /* A READING, NOT A PLACE. Crypto is already inside every figure on the hero —
     the total, the allocation bar, the concentration pair — so a sibling page
     would need a second hero quoting a number that overlaps the first. What it
     adds is a quantity in coin units under a heading that does not say "Shares". */
  { key: "crypto", label: "Crypto", overflow: true, icon: Bitcoin,
    blurb: "Coins held, in coin units, with what they cost and what they are worth now." },
  { key: "realised", label: "Realised", overflow: true, icon: HandCoins,
    blurb: "Sales, what each one made against the lots it consumed, and the net." },
];

/**
 * Settings' three configuration readings, ORDERED BY HOW OFTEN THEY ARE TOUCHED.
 *
 * Providers is visited when a key changes; the profile is set once and forgotten.
 * Putting the once-only thing first is the arrangement an architecture diagram
 * suggests and a reader never wants.
 *
 * THREE, AND IT WAS NINE. Four of the nine were not configuration, and a rail of
 * nine mixed readings earns itself in a way a rail of five does not have to:
 *
 *   Accounts    a table you read, so it is Sources' own page now (#103)
 *   Activity    the record of an Import, so it sits with the Import that made it
 *   Account     an identity with almost nothing to change, so it is behind the
 *               avatar, where docs/concepts/design.md § 4 had already filed it
 *   Market data + AI analysis    the same shape of thing twice — a provider
 *               credential and a choice of model — so two destinations for
 *               "paste an API key" are one Providers reading
 *
 * CONNECTIONS LEFT FOR SOURCES (#116, ADR-0038), and took its name with it: the
 * reading manages stored credentials, a Connection, while a Source is the institution
 * (calling it Sources is how a headline count of "3 sources" came to appear above a
 * section reading "2 live"). See `SOURCES_VIEWS` and GLOSSARY.md § How data gets in.
 *
 * THE LABELS AND BLURBS LIVE HERE RATHER THAN ON THE PAGE, which is the drift
 * this move closes: the page declared them beside each panel's content, the rail
 * needs them without the content, and two lists keyed on the same id is how a
 * renamed panel ends up with two names. The page now supplies an id and a body,
 * and the id is typed against this list.
 */
export const SETTINGS_PANELS: SubSection[] = [
  /* CONNECTIONS LEFT FOR SOURCES (#116, ADR-0038): stored credentials are how data
     gets in, so the reading sits beside the Import and the accounts it feeds, and
     "is my data current" is answered on one page. Providers is the first tab left and
     so the bare `/settings`; `/settings/providers` redirects there (`MOVED_ROUTES`). */
  /* ONE READING, BECAUSE THEY WERE THE SAME SHAPE TWICE. Market data was a price
     feed and a symbol match; AI analysis was a model key and a choice of model.
     Both are "paste a key from somebody else's service and say what to do with
     it", and having two destinations for that meant a reader looking for where
     their keys live had to already know which one they wanted. */
  { key: "providers", label: "Providers", icon: KeyRound,
    blurb: "Keys for the services Khipu borrows: share prices for your investments, and the optional model that turns findings into a written plan. It never does the arithmetic." },
  /* The second sentence — "this is what makes the figures yours rather than
     generic" — was a pitch for the reading to somebody already inside it. */
  /* "YOUR SITUATION", NOT "FINANCIAL PROFILE". Account has a Profile tab (a name and an
     email), and two tabs called Profile read as one thing in two places; the question
     was asked of exactly that. This tab is not about who the reader is but about the
     facts and targets every figure is measured against, which is why it stays in
     Settings and Account stays identity. The blurb names the three cards in their own
     words. `/settings/financial-profile` redirects (`MOVED_ROUTES`). */
  { key: "situation", label: "Your situation", icon: UserRound,
    blurb: "Where you pay tax, what you take home, what you're aiming for, and when to flag something." },
  { key: "preferences", label: "Preferences", icon: SlidersHorizontal,
    blurb: "How the app behaves. Nothing here changes a number." },
];

/* NAMED, so the two pages that read their own reading back do not have to look
   themselves up by string and assert the result is there. `subNavOf("portfolio")!`
   appeared at three call sites before this, and the `!` was the tell. */
export const PORTFOLIO_NAV: SubNav = {
  section: "portfolio", label: "Portfolio", path: "/portfolio",
  /* ON THE PATH CARRIER (ADR-0030, khipu-private#410). The argument for `query` was that the
     readings were one dataset drawn eight ways, so a route per reading would pay
     the 331ms performance walk to change a `div`. They are not one dataset: each
     reading reads only what it draws (see `getPortfolioPage`), and Allocation and
     Positions need no analysis beyond the holdings. The only filter, `?year=` and
     `?page=` on Realised, belongs to that tab alone, so nothing is carried. */
  carry: [], items: PORTFOLIO_VIEWS,
};

export const SETTINGS_NAV: SubNav = {
  section: "settings", label: "Settings", path: "/settings",
  /* TABS AT ROUTES (ADR-0030, khipu-private#413). A hash never reaches the server, so the page
     awaited every panel's data before the browser said which one it wanted, and the
     only defence was route handlers for the two costly reads. A route per panel
     reads exactly what it draws. (`/settings#rules` and the `/settings/rules` route
     left with the Categories and rules panel, ADR-0038: the route redirects through
     `MOVED_ROUTES`, and a fragment names no panel here any more, so it stays put.) */
  carry: [], items: SETTINGS_PANELS,
};

/**
 * Account's four readings, in the order every comparable uses: who you are, how
 * you get in, what you have handed out, and then your wrapped years.
 *
 * THE KEYS ARE THE ROUTES. Security exists only where Khipu holds the credentials
 * (Auth0 with sign-in on): under OIDC or with no sign-in its route sends the reader
 * to Profile rather than drawing an empty tab, and the page is the one that knows.
 */
export const ACCOUNT_VIEWS: SubSection[] = [
  { key: "profile", label: "Profile", icon: UserRound,
    blurb: "Your name and email, as Khipu has them on file." },
  { key: "security", label: "Sign-in & security", icon: KeyRound,
    blurb: "How you get in: passkeys, password, Google, and the second step." },
  { key: "tokens", label: "Access tokens", icon: Plug,
    blurb: "Tokens you have given to scripts and agents, and what each can do." },
  /* WRAPPED OUTLIVES INSIGHTS HERE (#172, spec #170). It is the reader's own year told back
     to them, which is theirs the way a profile is, and Insights is leaving core. Last,
     because it is the tab a reader visits once a year. A year's story stays frameless at
     `/account/wrapped/{year}`; `/insights/wrapped/**` redirects (`MOVED_ROUTES`). */
  { key: "wrapped", label: "Wrapped", icon: Gift,
    blurb: "Each year Khipu has wrapped for you, and the ones ready to wrap." },
];

export const ACCOUNT_NAV: SubNav = {
  section: "account", label: "Account", path: "/account",
  carry: [], items: ACCOUNT_VIEWS,
};

/**
 * One property's five readings.
 *
 * SIX SCREENS AND FIFTEEN COMPONENTS, which made this the longest surface in the app
 * by a distance — measured at 1440×900, 6.1 and 6.4 screens for the two properties on
 * the real database, against a 2.5-screen budget. Costs alone was 2,405px of it.
 *
 * A PURCHASE, THE MONEY SPENT ON IT, THE MONEY BORROWED AGAINST IT, THE PLAN, AND
 * WHAT IT IS WORTH. Five questions a reader arrives with one of, and the split is
 * along the lines the data already has — costs, loans, instalments and valuations are
 * four separate stores with four separate forms, and they were stacked in one column
 * because that is the order they were built in.
 *
 * `The purchase` KEEPS THE MILESTONE AND THE REMOVAL. The holding period is a fact
 * about the purchase date, and removal is the one destructive control on the route —
 * it belongs on the reading that is about the record itself rather than filed under
 * whichever list a reader happened to open.
 */
export const PROPERTY_VIEWS: SubSection[] = [
  { key: "purchase", label: "The purchase", icon: Building2,
    blurb: "What is on file about the property itself — price, place, dates, and the holding period they imply." },
  { key: "costs", label: "Costs", icon: Receipt,
    blurb: "Everything spent on it, what is still unpaid, and the charges your statements suggest belong here." },
  { key: "loans", label: "Loans", icon: Landmark,
    blurb: "What is borrowed against it, on what terms, and what is left to repay." },
  { key: "instalments", label: "Instalments", icon: CalendarDays,
    blurb: "The payment plan, what has been paid, and which payment each instalment claims." },
  { key: "valuations", label: "Valuations", icon: Ruler,
    blurb: "Every estimate on file, how it was reached, and which one the headline figure uses." },
];

export const PROPERTY_NAV: SubNav = {
  section: "property", label: "Property", path: "/property", dynamic: true,
  /* ON THE PATH CARRIER, BENEATH THE RECORD (ADR-0030, khipu-private#412). `/property/12` is the
     purchase and `/property/12/costs` the costs: a reading is never chosen before the
     property it is a reading of, and each tab's route reads only what it shows.
     Nothing is carried, because no filter is shared between readings. */
  carry: [], items: PROPERTY_VIEWS,
};

/**
 * Equity's readings. TWO, AND IT USED TO BE THREE OF THE SAME SIX ROWS.
 *
 * Grants, Vesting and Scenario each drew one row per grant with a different four
 * columns beside it, so comparing what had vested against what it was worth
 * meant navigating — and the identity column was written three times and drifted.
 * They are one table now with a toggle over the columns; see `GrantsTable`.
 *
 * EMPLOYERS TOOK THE FREED SLOT, which is where it belonged: it is a different
 * set of rows answering a different question, and it had been a card at the
 * bottom of a page about grants. It also keeps this list longer than one entry,
 * which `frame.test.ts` requires — a rail with a single item spends the content
 * column telling the reader where they already are.
 *

 * `path`, which supersedes the `query` this carried like Portfolio and Property
 * (ADR-0030). The argument for `query` was that the readings were one dataset
 * drawn two ways, so a route per reading would recompute the whole page. They are
 * not one dataset: Employers needs the employer list and no grant arithmetic, and
 * as a route it reads exactly that.
 */
export const EQUITY_VIEWS: SubSection[] = [
  /* THE BLURB SAYS "IF" BEFORE THE READER ARRIVES. Every euro on this reading is
     conditional on a price nobody can verify, and the rail is the first place
     that can say so. */
  { key: "grants", label: "Grants", icon: ScrollText,
    blurb: "Every grant on file: what was awarded, where it is in its schedule, and what it would come to IF a share were worth what you say." },
  { key: "employers", label: "Employers", icon: Building2,
    blurb: "Who granted it, and the share price you have on file for each — the figure every Scenario on the other reading rests on." },
];

export const EQUITY_NAV: SubNav = {
  section: "equity", label: "Equity", path: "/equity",
  /* THE FIRST SECTION ON THE PATH CARRIER (ADR-0030). `/equity` is Grants and
     `/equity/employers` is Employers, each its own server render computing only
     what it shows. `?employer=` filters Grants alone, so nothing is carried. */
  carry: [], items: EQUITY_VIEWS,
};

/**
 * Goals' readings. TWO, AND RETIREMENT IS A READING AND NOT A SECTION (khipu-private#55).
 *
 * A pension is a goal with a very long date and a different kind of funding, and
 * the reader's question on it, what provision do I have and is it already in
 * what I am worth, is a different question from "am I on pace for the roof".
 *
 * TABS AT ROUTES (ADR-0030): `/goals` and `/goals/retirement`, each its own server
 * render reading only what it shows. The first reading was labelled "Targets",
 * which the glossary lists as a word to avoid for Budget; it is "Goals", the
 * section's own noun. Its KEY stays `goals`, so an old `?view=goals` link resolves.
 *
 * TWO ENTRIES ALSO SATISFY `frame.test.ts`, which refuses a rail with one.
 */
export const GOALS_VIEWS: SubSection[] = [
  { key: "goals", label: "Goals", icon: Target,
    blurb: "What you are saving toward, how far along each is, and what it needs a month." },
  { key: "retirement", label: "Retirement", icon: Landmark,
    blurb: "The provision you have recorded and what each part is worth today, and where it already sits in net worth." },
];

export const GOALS_NAV: SubNav = {
  section: "goals", label: "Goals", path: "/goals",
  carry: [], items: GOALS_VIEWS,
};

/**
 * Transactions' readings: the ledger, the queue of what has no Category (khipu-private#414),
 * and the Categories and Rules that empty it.
 *
 * `all` IS THE BARE ROUTE, so every existing `/transactions?view=uncategorised`
 * bookmark is still the ledger with that filter on; the filters (`view`, `q`,
 * `category`, `account`, `from`, `to`, `direction`, `kind`, `page`, `size`) stay
 * the All tab's query string. Nothing is carried to Review, which has no filters:
 * it is the uncategorised set, grouped by merchant, and a carried `q` would
 * silently narrow a queue whose count is shown on the tab.
 */
export const TRANSACTIONS_VIEWS: SubSection[] = [
  { key: "all", label: "All", icon: Receipt,
    blurb: "Every row, searchable and filterable: sort them, split them, write rules." },
  { key: "review", label: "Review", icon: ListChecks,
    blurb: "What has no Category yet, a merchant at a time: file it by hand, or file it for good with a rule." },
  /* A RULE LIVES BESIDE THE QUEUE IT EMPTIES (ADR-0038). This was Settings' second
     panel; a Rule written from Review is now one tab from the rows it filed. THE
     BLURB IS THE OLD PANEL'S, pointer and all: "what each should cost is set under
     Budget" tells a reader where something they came looking for ISN'T. The tab has
     the least room in the app (36 category names sit above the fold), so its word
     count grows with the data and only these two sentences are anybody's to cut. */
  { key: "rules", label: "Categories & rules", icon: Tags,
    blurb: "Labels for your spending, and the rules that apply them. What each should cost is set under Budget." },
];

export const TRANSACTIONS_NAV: SubNav = {
  section: "transactions", label: "Transactions", path: "/transactions",
  carry: [], items: TRANSACTIONS_VIEWS,
};

/**
 * One Tax year's readings (#46): its Overview, a tab per reading of its forms, and
 * the documents it rests on.
 *
 * ON THE RECORD, LIKE PROPERTY. `/tax` lists the Tax years and has no strip; the
 * year is the record, so `/tax/2025` is its Overview and `/tax/2025/investments` its
 * investment forms. A form within a reading is `?form=`, a filter on that tab
 * alone, so nothing is carried.
 *
 * A TAB PER READING, NOT PER FORM. The forms are the pack's (Germany declares four,
 * another country a different number), while the readings are the kinds of
 * money a pack reads (investments, property, and what you bought for work). A tab per form would make this list a function of the
 * reader's residence; it is a constant, and a form is chosen inside its reading.
 */
export const TAX_VIEWS: SubSection[] = [
  { key: "overview", label: "Overview", icon: ClipboardList,
    blurb: "The year's forms, how many lines of each are entered, and what still needs you." },
  { key: "investments", label: "Investments", icon: LineChart,
    blurb: "The forms for capital income and disposals, a line at a time, with the figure to copy." },
  { key: "property", label: "Property", icon: Building2,
    blurb: "The forms for letting, a line at a time, with the figure to copy." },
  { key: "employment", label: "Employment", icon: Briefcase,
    blurb: "The things you bought for your job, and the work-item lines they fill, a line at a time." },
  { key: "documents", label: "Documents", icon: FolderOpen,
    blurb: "The statements and papers the year's lines rest on, to gather or hand to an advisor." },
];

export const TAX_NAV: SubNav = {
  section: "tax", label: "Tax", path: "/tax", dynamic: true,
  carry: [], items: TAX_VIEWS,
};

/* ---- Cashflow's readings (#106, ADR-0038): begin ---- */
/**
 * Cashflow's readings: a month, the months in a row, and what is already spoken for.
 *
 * `month` IS THE BARE ROUTE AND OPENS ON THE LAST CLOSED MONTH (`lib/cashflow-month.ts`),
 * so a link to `/cashflow` never lands on three days of spending. Its Flow / Ranked /
 * Figures switch stays a switch: one month's rollup drawn three ways. `?month=` is
 * Month's alone, so nothing is carried: Trend is a window of closed months and
 * Committed looks forward, and a month carried to either would be a filter that
 * silently does nothing there.
 */
export const CASHFLOW_VIEWS: SubSection[] = [
  { key: "month", label: "Month", icon: CalendarDays,
    blurb: "One closed month: what came in, where it went, and what is left over." },
  { key: "trend", label: "Trend", icon: LineChart,
    blurb: "The closed months in a row: income against what went out, month by month." },
  { key: "committed", label: "Committed", icon: Repeat,
    blurb: "What is already spoken for in the months ahead, from the contracts you have recorded." },
];

export const CASHFLOW_NAV: SubNav = {
  section: "cashflow", label: "Cashflow", path: "/cashflow",
  carry: [], items: CASHFLOW_VIEWS,
};
/* ---- Cashflow's readings: end ---- */

/* ---- Sources' readings (#116, ADR-0038): begin ---- */
/**
 * Sources' three readings: the accounts and how fresh each is, a Statement brought in
 * by hand, and the credentials Khipu fetches with on its own. Getting data in is one
 * section, and the three are the three ways it arrives.
 *
 * THE FIRST TAB IS CALLED ACCOUNTS, NOT SOURCES. A strip reading "Sources, Import,
 * Connections" under a heading that says Sources reads as the section naming itself;
 * the page is the table of every account with its Route and latest day.
 *
 * NOTHING IS CARRIED. The accounts table's paging and filters are its own, and a
 * parameter one tab reads and another ignores is a filter that silently does nothing.
 */
export const SOURCES_VIEWS: SubSection[] = [
  { key: "accounts", label: "Accounts", icon: Landmark,
    blurb: "Every account, how its data arrives and how fresh it is." },
  { key: "import", label: "Import", icon: FileUp,
    blurb: "Bring a statement in, and read what the last one did." },
  { key: "connections", label: "Connections", icon: Plug,
    blurb: "Banks and brokers Khipu can fetch from on its own, unattended." },
];

export const SOURCES_NAV: SubNav = {
  section: "sources", label: "Sources", path: "/sources",
  carry: [], items: SOURCES_VIEWS,
};
/* ---- Sources' readings: end ---- */

export const SUB_NAVS: SubNav[] = [
  SOURCES_NAV, CASHFLOW_NAV, PORTFOLIO_NAV, PROPERTY_NAV, EQUITY_NAV, GOALS_NAV, SETTINGS_NAV, ACCOUNT_NAV, TRANSACTIONS_NAV, TAX_NAV,
];

/**
 * Where a reading lives. `extra` carries the query parameters already set.
 *
 * `on` IS THE ROUTE THE READING BELONGS TO, and it defaults to the nav's own path
 * because for every static nav they are the same string. A record's readings are the
 * exception and the reason this parameter exists: `/property/12`'s Costs reading is
 * on `/property/12`, and building it from `nav.path` would send every property's
 * rail to `/property`.
 */
export function subHref(
  nav: SubNav, key: string, extra?: URLSearchParams, on: string = nav.path,
): string {
  /* THE FIRST TAB IS THE BARE ROUTE, so the address a sidebar row links to is
     the address of the section and never a redirect away from it. */
  const base = key === nav.items[0]!.key ? on : `${on}/${key}`;
  const kept = new URLSearchParams();
  for (const name of nav.carry ?? []) {
    for (const v of extra?.getAll(name) ?? []) kept.append(name, v);
  }
  return kept.size ? `${base}?${kept}` : base;
}

/**
 * A section's readings, split into the tabs drawn and the ones behind More, in table
 * order. `hide` removes readings from both halves: a reading whose route redirects
 * away is drawn nowhere, not even in the menu.
 */
export function splitTabs(
  nav: SubNav, hide: string[] = [],
): { primary: SubSection[]; overflow: SubSection[] } {
  const shown = nav.items.filter((i) => !hide.includes(i.key));
  return { primary: shown.filter((i) => !i.overflow), overflow: shown.filter((i) => i.overflow) };
}

/**
 * The tabbed section a pathname is a tab of, or nothing.
 *
 * The bare path and one segment past it, and only where that segment is a tab:
 * `/equity/12` is a grant, a record inside Equity rather than a reading of it.
 */
export function tabsFor(pathname: string): SubNav | undefined {
  return SUB_NAVS.find((s) => {
    if (s.dynamic) return recordTab(s, pathname) !== undefined;
    if (pathname === s.path) return true;
    const rest = pathname.startsWith(`${s.path}/`) ? pathname.slice(s.path.length + 1) : null;
    return rest !== null && s.items.some((i) => i.key === rest);
  });
}

/**
 * A DYNAMIC NAV'S PATHNAME, TAKEN APART: `/property/12/costs` is record `12`, tab
 * `costs`; `/property/12` is record `12` and no tab named, the first. Undefined for
 * anything else, so the list (`/property`), an unknown segment and anything deeper
 * are none of its readings.
 */
function recordTab(nav: SubNav, pathname: string): { record: string; tab: string | null } | undefined {
  if (!pathname.startsWith(`${nav.path}/`)) return undefined;
  const [record, tab, ...more] = pathname.slice(nav.path.length + 1).split("/");
  if (!record || more.length) return undefined;
  if (tab === undefined) return { record: `${nav.path}/${record}`, tab: null };
  return nav.items.some((i) => i.key === tab) ? { record: `${nav.path}/${record}`, tab } : undefined;
}

/**
 * The route a tabbed pathname's tabs are built on: the record for a dynamic nav, the
 * section's own path for a static one. This is the `on` argument of `subHref`.
 */
export function recordPath(nav: SubNav, pathname: string): string {
  return nav.dynamic ? (recordTab(nav, pathname)?.record ?? nav.path) : nav.path;
}

/** The tab a pathname selects on a tabbed section, falling back to the first. */
export function tabActive(nav: SubNav, pathname: string): string {
  if (nav.dynamic) return subActive(nav, recordTab(nav, pathname)?.tab);
  const rest = pathname.startsWith(`${nav.path}/`) ? pathname.slice(nav.path.length + 1) : null;
  return subActive(nav, rest);
}

/**
 * Where an old `?view=` or `#hash` link belongs now, or null when it is not one.
 *
 * Every OTHER parameter rides along, so a bookmark keeps its filter. The server
 * calls this with the query and the browser with the hash, because a fragment
 * never reaches the server — which is why the hash half exists at all.
 */
export function legacyTabTarget(
  nav: SubNav, params: URLSearchParams, hash?: string, on: string = nav.path,
): string | null {
  const wanted = params.get("view") ?? (hash ?? "").replace(/^#/, "");
  if (!nav.items.some((i) => i.key === wanted)) return null;
  const rest = new URLSearchParams(params);
  rest.delete("view");
  const base = wanted === nav.items[0]!.key ? on : `${on}/${wanted}`;
  return rest.size ? `${base}?${rest}` : base;
}

/** The reading a URL selects, falling back to the first — never to nothing. */
export function subActive(nav: SubNav, raw: string | null | undefined): string {
  const key = (raw ?? "").replace(/^[#?]/, "");
  return nav.items.some((i) => i.key === key) ? key : nav.items[0]!.key;
}

/* ---------------------------------------------------------------------------
   THE FRAME'S WIDTHS, AND THE BREAKPOINT IS DERIVED FROM A MEASUREMENT.

   A permanent rail is width taken off the widest table, so the question "at what
   viewport must the rail give the width back?" has an answer that can be
   measured rather than chosen. It was measured with Playwright against the real
   database, by squeezing each candidate into a viewport too narrow for it and
   reading what its scroll container had to hold:

     returns matrix   min-content 814px   fifteen columns, none of them droppable
     transactions     min-content 811px   five columns, two dropped below `sm`

   So the returns matrix is the widest thing in the app by three pixels, and it
   is the one that decides. Around it the content column costs a fixed 106px —
   56px of `main` padding at `sm` and above, and 50px of `Section` card padding —
   which is what makes the arithmetic below add up to a breakpoint rather than to
   a guess.

   THE NUMBERS ARE DUPLICATED IN `globals.css`, because a media query cannot read
   a TypeScript constant and cannot take a `var()`. That duplication is held by
   `frame.test.ts`, which greps the stylesheet for these exact values — the
   alternative was one source of truth that the CSS quietly disagreed with.
--------------------------------------------------------------------------- */
/** Min-content width of the widest table in the app — the returns matrix. */
const WIDEST_TABLE = 814;
/** `main`'s padding plus the card's, either side, in px. */
const CONTENT_CHROME = 106;
/** The rail with labels, in px. */
const RAIL_OPEN = 240;

export const FRAME = {
  railOpen: RAIL_OPEN,
  /** The rail as icons alone, in px. */
  railIcon: 56,
  widestTable: WIDEST_TABLE,
  contentChrome: CONTENT_CHROME,
  /**
   * Below this viewport width an untouched rail collapses to icons.
   *
   * DERIVED, not chosen beside the measurements. At exactly this width the matrix
   * fits beside an open rail with nothing to spare; one pixel narrower and it
   * starts losing columns to a horizontal scroll. Written as the sum rather than
   * as 1160 so that widening the rail moves it.
   */
  breakpoint: WIDEST_TABLE + CONTENT_CHROME + RAIL_OPEN,
  /**
   * At and below this the rail is a horizontal strip instead of a column.
   *
   * Tailwind's `sm`, and the one number here that is a stock breakpoint rather
   * than a measurement — because what it separates is not "how much width can the
   * table spare" but "does this device have horizontal width at all". The
   * measurement that put it here is in docs/concepts/design.md § The frame: a 56px column on a
   * 412px viewport clipped the section menu, wrapped a card to one word per line
   * and scrolled the document sideways.
   */
  phone: 639,
} as const;
