"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import {
  NAV_GROUPS, OVERVIEW, SOURCES, inItem, railCount, sourcesStatus, type NavItem, type RailCounts,
} from "@/lib/navigation";
import { AccountMenu } from "@/components/chrome/account-menu";
import { PaletteTrigger } from "@/components/chrome/command-palette";
import { JobStatus } from "@/components/chrome/job-status";
import { TONE_TEXT } from "@/components/ui/tone";
import { Wordmark } from "@/components/ui/wordmark";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   ONE NAVIGATION, SECTIONS ONLY, ON EVERY ROUTE (ADR-0030).

   The rail is the only navigation and it is always present, and it lists
   SECTIONS: group headings over flat rows. A section's readings are a tab strip
   under the page title (`SectionTabs`), each tab its own route. The rail used to
   nest them as a submenu behind a chevron, which put a second level of
   navigation in the same column as the first and made "where am I" depend on
   which disclosure the reader had left open.

     khipu
     [Search        ⌘K]
     Overview
     Sources
     Money      Cashflow, Budget, Transactions, Subscriptions
     Wealth     Net worth, Portfolio, Property, Equity
     Data current
     Alex Mustermann      Account, Settings, how the app is drawn, Sign out (#102)

   THE WIDTHS AND THE BREAKPOINT ARE MEASURED. `FRAME` in `lib/navigation.ts` holds
   the numbers, `globals.css` § the frame applies them, docs/concepts/design.md § The frame records
   how they were taken — a rail is width taken off the widest table in the app.

   WORDS, WITHOUT ICONS (ADR-0048). Ten small pictures down a column are ten things to
   decode beside ten words that already say it, and a scale, a wallet and a briefcase
   do not tell net worth, budget and portfolio apart for anybody. The collapsed rail is
   icons because it has no room for the words, and that is the only place they are.

   A KNOT MARKS WHERE YOU ARE: one band of the brand colour tied beside the current
   row, the logo's own gesture, with the name in ink and semibold so the colour is not
   carrying it alone. It lists only places that show money. Account and Settings
   configure the app that shows it, so they are behind the name at the foot.

   COUNTS COME FROM THE FRAME'S OWN DATA, as a prop, so the rail reads nothing and
   polls nothing: a poll is a route handler, and a server action's reply re-renders
   the page (AGENTS.md § Performance). WHICH rows may carry one is a table
   (`RAIL_COUNT_ROWS` in `lib/navigation.ts`), not a condition in this file, and a
   row is absent from it unless its count means something (Insights was the row it
   was written to refuse, until #174 removed it). The second count is Sources' stale
   count (#103), fed through the same prop.

   THIS IS ALL THE CHROME THERE IS ON A WIDE SCREEN. A bar across every page held the
   section's name, search, sync, import, an eye, a sun and an avatar: seven controls
   above the figure on every page, most of them for one page or once a year. Search is
   at the head of this column, sync and import are on Sources, and the rest is in the
   account menu. docs/concepts/design.md § 4: nothing else lands here.
--------------------------------------------------------------------------- */

export function SectionRail({
  open, onToggle, counts = { review: 0 }, owner, signedIn = false,
}: {
  open: boolean;
  onToggle: () => void;
  /** What the frame loaded; a row with no slot, or a zero, draws no count. */
  counts?: RailCounts;
  owner?: string;
  signedIn?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const box = useRef<HTMLElement>(null);

  /* BRING THE CURRENT ROW INTO VIEW on a screen too short for the whole column.
     `block: "nearest"`, so it never scrolls the PAGE — the default would pull the hero
     out of view to centre a nav row. */
  useEffect(() => {
    const mark = box.current?.querySelector('[aria-current="page"]');
    mark?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname]);

  /* WHERE YOU ARE COMES FROM THE URL. The layout does not know which section it is
     showing and should not have to derive it to pass a prop the rail would derive
     anyway. A PREFIX test, not equality: `/property/12` is inside Property, and the
     detail route had no mark at all under the menu this replaced. */
  const current = (item: NavItem) => inItem(item, pathname);

  /* Warm a section before it is asked for. Every route is `force-dynamic`, so
     Portfolio is a third of a second of daily price history computed on request, and
     hovering usually finishes it before the click lands.

     EXPLICITLY ON HOVER rather than `<Link prefetch>`, whose trigger is entering the
     VIEWPORT — and all eleven of these are in the viewport on every page, which
     would fetch the entire app on every load. That is the cost moving to routes
     removed. `router.prefetch` is idempotent and cached, so re-hovering is free. */
  const warm = (href: string) => { if (href.startsWith("/")) router.prefetch(href); };

  const row = (item: NavItem) => (
    <Section key={item.key} item={item} current={current(item)} onHover={warm} count={railCount(item.key, counts)} />
  );

  return (
    <nav
      ref={box}
      aria-label="Sections"
      className={cn(
        /* A COLUMN FROM `sm` UP, AND NOTHING BELOW IT (#110): a phone has no width to give
           a column — measured, in globals.css § the phone — and its navigation is the
           bottom bar (`bottom-bar.tsx`), built from the same `NAV_GROUPS`. `max-sm:hidden`
           is `display: none`, so the phone has exactly one navigation in its
           accessibility tree rather than two. The column is lifted out of the flow to the
           left edge and takes its width from `--rail`, dropping the labels when that
           width is 56px. */
        "no-scrollbar fixed top-0 left-0 z-30 flex h-screen w-[var(--rail)] flex-col gap-6 overflow-y-auto",
        "bg-surface-2 px-4 pt-6 pb-4 max-sm:hidden",
        /* `motion-safe`, NOT `motion-reduce:transition-none`, and the difference is
           a test that failed. Tailwind emits `motion-reduce` before `sm`, so a
           `sm:transition-[width]` won the cascade and animated anyway — a width
           assertion read 240px one pixel below the breakpoint because it caught the
           rail mid-slide. Opting IN under `motion-safe` cannot lose that argument. */
        "motion-safe:transition-[width] motion-safe:duration-150",
      )}
    >
      <Link
        href="/" className="rail-head flex min-w-0 shrink-0 items-center overflow-hidden rounded-md px-3 text-xl"
        /* JUST "Khipu". It said "Khipu — overview" and that made two links in this
           rail whose accessible names both contain "Overview" — the mark and the
           row — which is ambiguous to a screen reader for the same reason it broke a
           test that asked for the Overview link and got two. The row below is the
           named destination; this is the product. */
        aria-label="Khipu"
      >
        <Wordmark wordClassName="rail-label" />
      </Link>

      <PaletteTrigger placement="rail" />

      <div className="flex flex-col">
        {row(OVERVIEW)}
        {/* ABOVE THE GROUPS AND OUTSIDE THEM. Sources is not one of the money
            readings, it is where money gets in for all four, and the only row here
            about the DATA rather than about the money: how fresh it is, and what to
            do when it is not (#103). It carries the second count. */}
        {row(SOURCES)}
      </div>

      {NAV_GROUPS.map((g) => (
        <div key={g.key} className="flex flex-col">
          {/* A HEADING, NOT A TOGGLE. These were buttons that opened panels; as
              headings they cost nothing to read and hide nothing. They go with the
              labels, and the gap above them is what carries the grouping when they
              do — not a divider rule, which turns a rail of ten rows into ten rows
              and three lines. */}
          <p className="rail-label px-3 pb-1 text-sm text-muted-foreground">{g.label}</p>
          {g.items.map(row)}
        </div>
      ))}

      <div className="mt-auto flex flex-col gap-1 pt-4">
        <JobStatus placement="rail" />
        {/* THE QUIET ANSWER TO "IS THIS UP TO DATE?", where a reader looks for it. Only
            when it is: a stale count is on the Sources row above, in the warning colour,
            and the same news twice in one column is once too many. From `sourcesStatus`,
            the one reading, so it cannot disagree with that row or with the page. */}
        {counts.stale === 0 && (
          <Link href={SOURCES.href} prefetch={false} data-slot="data-status" tabIndex={-1} aria-hidden
            className="rail-label rounded-lg px-3 py-1 text-sm text-muted-foreground hover:text-foreground">
            {sourcesStatus(counts).text}
          </Link>
        )}
        <div className="rail-foot flex items-center gap-1">
          <AccountMenu placement="rail" owner={owner} signedIn={signedIn} />
          {/* THE TOGGLE BELONGS TO THE RAIL, and it is at the foot because the head has
              two things in it that are used every day. */}
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={open ? "Collapse the sidebar to icons" : "Expand the sidebar"}
            title={open ? "Collapse to icons" : "Expand"}
            className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {open
              ? <PanelLeftClose className="size-4" aria-hidden />
              : <PanelLeftOpen className="size-4" aria-hidden />}
          </button>
        </div>
      </div>
    </nav>
  );
}

/** One section row: a link, with a knot beside it where the reader is. */
function Section({
  item, current, onHover, count,
}: {
  item: NavItem;
  current: boolean;
  onHover: (href: string) => void;
  count: ReturnType<typeof railCount>;
}) {
  const Icon = item.icon;
  return (
    <Link
        href={item.href}
        prefetch={false}
        onMouseEnter={() => onHover(item.href)}
        onFocus={() => onHover(item.href)}
        aria-current={current ? "page" : undefined}
        /* THE NAME IS ON THE LINK, NOT ONLY IN THE LABEL. The label is hidden with
           `display: none` when the rail is icons, which takes it out of the
           accessibility tree as well as off the screen, so a collapsed rail would
           otherwise be a column of links called nothing. `title` is the same string
           for a pointer, and the two agree because they come from one source. */
        aria-label={item.label}
        /* THE COUNT IS IN THE TITLE, NOT THE NAME. `aria-label` stays the bare label
           so a screen reader and a test still find "Transactions"; the title is what
           a pointer reads, and on an icon rail, where the count is not drawn, it is
           the only place the number is. */
        title={count ? `${item.label}, ${count.text}` : item.label}
        className={cn(
          "rail-row flex min-h-9 min-w-0 shrink-0 items-center gap-2 rounded-lg px-3 text-base hover:bg-accent",
          current && "font-semibold",
        )}
      >
        {/* THE KNOT KEEPS ITS PLACE WHEN IT IS NOT DRAWN, so no name moves when the mark
            does. It hangs a little into the margin, as a knot does on a cord. */}
        <span aria-hidden data-slot="rail-knot"
          className={cn("rail-label -ml-1 h-2 w-3 shrink-0 rounded-[3px]", current && "bg-brand")} />
        <Icon className={cn("rail-icon size-5 shrink-0", !current && "text-muted-foreground")} aria-hidden />
        <span className="rail-label flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate">{item.label}</span>
          {item.status === "soon" && (
            // Muted, not amber: this is a plan, not a warning. Listed and clickable
            // rather than greyed out: a dead label reads as a bug the first time
            // and as neglect afterwards.
            <span className="ml-auto shrink-0 text-sm font-normal text-muted-foreground">Soon</span>
          )}
          {count && (
            /* AT THE TRAILING EDGE, in the tone the slot names: a count reads as a
               quantity, a staleness as a warning. Absent, not zero, when there is
               nothing waiting: `railCount` returns null at zero. */
            <span
              data-slot="rail-count"
              className={cn("ml-auto shrink-0 text-sm font-normal tabular-nums", TONE_TEXT[count.tone])}
            >
              {count.short ?? count.text}
            </span>
          )}
        </span>
      </Link>
  );
}
