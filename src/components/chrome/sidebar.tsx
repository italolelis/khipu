"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import {
  INSIGHTS, NAV_GROUPS, OVERVIEW, SOURCES, inItem, railCount, type NavItem, type RailCounts,
} from "@/lib/navigation";
import { AccountMenu } from "@/components/chrome/account-menu";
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

     [cord mark] khipu
     Overview
     MONEY      Cashflow, Budget, Transactions, Subscriptions
     WEALTH     Net worth, Portfolio, Property, Equity
     PLAN       Goals, Insurance
     [avatar] name        Account, Settings and Sign out, behind it (#102)

   THE WIDTHS AND THE BREAKPOINT ARE MEASURED. `FRAME` in `lib/navigation.ts` holds
   the numbers, `globals.css` § the frame applies them, docs/concepts/design.md § The frame records
   how they were taken — a rail is width taken off the widest table in the app.

   THE RAIL TAKES REGISTER'S SHAPE (#102, ADR-0038). It sits on the paper's second
   step (`surface-2`), the current page is a RAISED ROW (the card surface and a
   rule, which replaced the brand-coloured accent bar: a raised row says "you are
   here" in the same vocabulary as every card on the page), and it lists only
   places that show money. Account and Settings configure the app that shows it,
   so they are behind the avatar at the foot rather than rows.

   COUNTS COME FROM THE FRAME'S OWN DATA, as a prop, so the rail reads nothing and
   polls nothing: a poll is a route handler, and a server action's reply re-renders
   the page (AGENTS.md § Performance). WHICH rows may carry one is a table
   (`RAIL_COUNT_ROWS` in `lib/navigation.ts`), not a condition in this file, and
   Insights is deliberately absent from it. The second count is Sources' stale
   count (#103), fed through the same prop.

   NOTHING WAS ADDED TO THE TRAILING CLUSTER. The collapse toggle belongs to the rail
   and sits in the rail's own head, beside the wordmark. docs/concepts/design.md §4 — Plum's
   trailing slot has rotted into three items and a growth pill, and the competitor
   whose sidebar prompted this carries a signup call-to-action, a badged notification
   count and a billing tier in its chrome. None of the three is here.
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

  /* BRING THE CURRENT ROW INTO VIEW, which only matters on the phone strip and
     matters a lot there: eleven sections scroll sideways, the strip starts at
     Overview, and a reader on Insurance opened a page whose navigation showed them
     four sections they were not in and none they were. Down a column every row is
     already visible, so this is a no-op there.

     `block: "nearest"` and `inline: "center"`, so it never scrolls the PAGE — the
     default would pull the hero out of view to centre a nav row, which is the
     opposite of what the page contract spent a redesign on. */
  useEffect(() => {
    const mark = box.current?.querySelector('[aria-current="page"]');
    mark?.scrollIntoView({ block: "nearest", inline: "center" });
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
        "no-scrollbar flex shrink-0 gap-0.5 border-border bg-surface-2",
        /* A COLUMN FROM `sm` UP, AND NOTHING BELOW IT (#110): a phone has no width to give
           a column — measured, in globals.css § the phone — and the sideways strip that
           stood in for one is now the bottom bar (`bottom-bar.tsx`), built from the same
           `NAV_GROUPS`. `max-sm:hidden` is `display: none`, so the phone has exactly one
           navigation in its accessibility tree rather than two. The column is lifted out
           of the flow to the left edge and takes its width from `--rail`, dropping the
           labels when that width is 56px. */
        "w-full flex-row items-center overflow-x-auto border-b px-3 py-1.5 max-sm:hidden",
        "sm:fixed sm:top-0 sm:left-0 sm:z-30 sm:h-screen sm:w-[var(--rail)] sm:flex-col",
        "sm:items-stretch sm:overflow-x-visible sm:overflow-y-auto sm:border-r sm:border-b-0 sm:px-2 sm:py-3",
        /* `motion-safe`, NOT `motion-reduce:transition-none`, and the difference is
           a test that failed. Tailwind emits `motion-reduce` before `sm`, so a
           `sm:transition-[width]` won the cascade and animated anyway — a width
           assertion read 240px one pixel below the breakpoint because it caught the
           rail mid-slide. Opting IN under `motion-safe` cannot lose that argument. */
        "sm:motion-safe:transition-[width] sm:motion-safe:duration-150",
      )}
    >
      {/* THE NAME OF THE APP AT THE TOP OF ITS NAVIGATION, which is where every
          comparable puts it and where it was not: the wordmark sat in the bar above
          the content column while the rail's head held the current section's name.
          That is the pair the wrong way round — the product is the fixed thing and
          belongs at the top of the fixed column; where you ARE changes as you move,
          and belongs in the bar over the content that changed. The bar carries the
          section name now.

          `min-w-0` and `truncate` on the word, because 56px of collapsed rail holds
          the mark and not the name. `Wordmark` takes the hook; this file does not
          draw its own square. */}
      <div className="rail-head flex items-center gap-1 pb-3 pl-2.5 max-sm:hidden">
        <Link
          href="/" className="min-w-0 overflow-hidden rounded-md text-[18px]"
          /* JUST "Khipu". It said "Khipu — overview" and that made two links in this
             rail whose accessible names both contain "Overview" — the mark and the
             row — which is ambiguous to a screen reader for the same reason it broke a
             test that asked for the Overview link and got two. The row below is the
             named destination; this is the product. */
          aria-label="Khipu"
        >
          <Wordmark wordClassName="rail-label" />
        </Link>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={open ? "Collapse the sidebar to icons" : "Expand the sidebar"}
          title={open ? "Collapse to icons" : "Expand"}
          className="rail-toggle ml-auto grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {open
            ? <PanelLeftClose className="size-4" aria-hidden />
            : <PanelLeftOpen className="size-4" aria-hidden />}
        </button>
      </div>

      {row(OVERVIEW)}
      {/* PAIRED WITH OVERVIEW, ABOVE THE GROUPS. Overview is where things stand
          and this is what to do about it; both are questions asked of every part
          of the money at once, so neither belongs under a group heading. */}
      {row(INSIGHTS)}
      {/* ABOVE THE GROUPS AND OUTSIDE THEM. Sources is not one of the money
          readings, it is where money gets in for all four, and the only row here
          about the DATA rather than about the money: how fresh it is, and what to
          do when it is not (#103). It carries the second count. */}
      {row(SOURCES)}

      {NAV_GROUPS.map((g) => (
        <div key={g.key} className="flex flex-col gap-0.5 max-sm:flex-row max-sm:gap-0.5 sm:pt-2.5">
          {/* A HEADING, NOT A TOGGLE. These were buttons that opened panels; as
              headings they cost nothing to read and hide nothing. They go with the
              labels, and the gap above them is what carries the grouping when they
              do — not a divider rule, which turns a rail of eleven icons into
              eleven icons and three lines. */}
          <p className="rail-label rail-group px-4 pb-1 text-[12px] font-medium text-muted-foreground">
            {g.label}
          </p>
          {g.items.map(row)}
        </div>
      ))}

      {/* THE AVATAR, AT THE FOOT. On a phone this strip has no foot, so the bar
          carries the avatar there and this copy is `max-sm:hidden`. */}
      <div className="border-border sm:mt-auto sm:border-t sm:pt-2 max-sm:hidden">
        <AccountMenu placement="rail" owner={owner} signedIn={signedIn} />
      </div>
    </nav>
  );
}

/** One section row: a link, with the accent rule where the reader is. */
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
    <div className="relative flex shrink-0 items-center">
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
          "flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden rounded-lg border px-2.5 py-1.5 text-[12.5px] transition-colors",
          /* RAISED, NOT TINTED: the card surface, a rule and a hair of shadow, so the
             current row reads as a card lifted off the second step. The border is
             transparent on the others so no row moves by a pixel when the mark does. */
          current
            ? "border-border bg-card font-medium text-foreground shadow-[0_1px_0_color-mix(in_oklab,var(--foreground)_6%,transparent)]"
            : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        )}
      >
        <Icon className="size-4 shrink-0" aria-hidden />
        <span className="rail-label flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate">{item.label}</span>
          {item.status === "soon" && (
            // Muted, not amber: this is a plan, not a warning. Listed and clickable
            // rather than greyed out: a dead label reads as a bug the first time
            // and as neglect afterwards.
            <span className="shrink-0 rounded-full border border-border px-1.5 py-px text-[10px] font-normal text-muted-foreground">
              Soon
            </span>
          )}
          {count && (
            /* MONO AND AT THE TRAILING EDGE, in the tone the slot names: a count reads
               as a quantity, a staleness as a warning. Absent, not zero, when there is
               nothing waiting: `railCount` returns null at zero. */
            <span
              data-slot="rail-count"
              className={cn("ml-auto shrink-0 font-mono text-[11px] tabular-nums", TONE_TEXT[count.tone])}
            >
              {count.text}
            </span>
          )}
        </span>
      </Link>
    </div>
  );
}
