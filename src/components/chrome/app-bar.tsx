"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { usePathname } from "next/navigation";
import { NAMED_ROUTES, OVERVIEW } from "@/lib/navigation";
import {
  Eye, EyeOff, FileUp, Loader2, LogOut, Moon, RefreshCw, Settings, SlidersHorizontal, Sun,
  UserRound,
} from "lucide-react";
import { startSyncAll } from "@/app/sources/actions";
import { callAction } from "@/lib/call-action";
import { JobStatus } from "@/components/chrome/job-status";
import { notifyJobsChanged } from "@/lib/job-events";
import { Button } from "@/components/ui/button";
import { usePrivacyControl } from "@/lib/privacy-control";
import { useTheme } from "@/lib/use-theme";

/* ---------------------------------------------------------------------------
   One row of chrome, deliberately quiet — and the SAME row on every page.

   Settings and Transactions each grew their own header: a "Back to dashboard"
   link, an H1, and in one case a paragraph of explanation. Three pages, three
   different ways of telling you where you are. The middle of this bar is a
   slot so the dashboard can hand it a tab strip and a standalone page can hand
   it a title, without either forking the chrome around it.

   It replaces four stacked bars: an H1 repeating the owner's name, a sentence
   of methodology prose, a strip of row counts, and the tab list. Together they
   cost 240 words above the fold on a page whose job is to answer one question
   with one number.

   Two rules from the research, applied literally:

   Linear, on their 2026 refresh: "don't compete for attention you haven't
   earned" — the navigation is dimmed so the content dominates. Apple's HIG
   says the same for tab bars: "use a tab bar to support navigation, not to
   provide actions", and that account surfaces belong behind a single glyph in
   the trailing nav, never in the content column. Health puts the whole profile
   behind a 30pt avatar; Apple Card puts every account setting behind one ⋯.

   The row counts are gone entirely. "5,500 transactions" is a fact about the
   database, not about the person's money, and it was occupying the most
   valuable strip of pixels in the product.
--------------------------------------------------------------------------- */

/* WHY THIS IS NOT IN `ui/`.

   `ui/` is primitives, and a primitive knows nothing about this application.
   Every file in there imports `lib/utils` and at most `lib/format` — except
   this one and `job-status`, which reach into the app's server actions to
   trigger a sync and poll a job. That is not a primitive; it is the application's chrome,
   and it was the only thing in the folder that could not be lifted into another
   product unchanged.

   The cluster is self-contained: the layout is the only consumer of `AppBar`,
   and `AppBar` is the only consumer of `NavMenu` and `JobStatus`. Nothing else
   imports any of it.

   THE BAR NO LONGER TAKES PAGE CONTENT EITHER, and the removed props are the
   point.

   It used to accept `title` and `center`, and exactly two pages used them:
   Settings passed a name, Transactions passed a name plus two count badges. So
   the chrome knew about transaction counts, the two pages that opted in had a
   heading nobody else had, and every other screen had no `<h1>` at all — a fact
   nobody noticed until the titles moved into the pages and three tests failed
   looking for headings that had never really been on the pages they named.

   A page's name and its figures belong to the page. `Hero` renders the h1 now,
   in the content column, at the top of every screen. The props are gone rather
   than merely unused, because a slot in the chrome that accepts page content is
   an invitation to put page content back in the chrome. */
export function AppBar({
  syncable = false, signedIn = false, owner,
}: {
  syncable?: boolean;
  signedIn?: boolean;
  owner?: string;
}) {
  const { theme, toggle } = useTheme();
  const privacy = usePrivacyControl();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);

  const initials = (owner ?? "")
    .split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "·";

  const refresh = () => start(async () => {
    /* Starts jobs and returns at once — the pull itself outlives this
       request, so there is nothing here to wait for. The message is the
       acknowledgement; JobStatus reports what happens next. */
    const r = await callAction(startSyncAll);
    setMsg(r.kind === "done" ? r.value.message : r.message);
    notifyJobsChanged();
    setTimeout(() => setMsg(null), 9000);
  });

  return (
    <div data-slot="app-bar"
      className="sticky top-0 z-40 border-b border-border bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1100px] items-center gap-3 px-5 py-2 sm:px-7">
        {/* WHERE YOU ARE, OVER THE THING THAT CHANGED — and this slot held the
            wordmark until the rail's head held the section name, which was the pair
            the wrong way round. The product is the fixed thing and belongs at the top
            of the fixed column; the section changes as the reader moves and belongs
            over the content that moved with it.

            NOT A PAGE TITLE, AND THE DIFFERENCE IS STRUCTURAL RATHER THAN A PROMISE.
            The bar used to take a `title` prop, exactly two pages passed one, and the
            chrome ended up knowing about transaction counts — so the props were
            removed rather than left unused, because a slot in the chrome that accepts
            page content is an invitation to put page content back in it. This is
            derived from the URL by the chrome itself. No page can put anything here,
            which is why there is no prop to pass. */}
        <SectionName />

        {/* NO SECTION MENU. Every section is a row in the rail to the left, and
            keeping a menu here as well would be two navigations in two shapes — the
            arrangement this replaced, where the rail also happened to exist on two
            routes out of eleven and the menu on all of them.

            What is left in this bar is ACTIONS, and that is the line to hold: every
            control in the trailing cluster acts on the app rather than pointing
            somewhere in it. Anything that points goes in the rail. */}

        {/* `data-slot`, because a test names what is allowed in here. docs/concepts/design.md §4:
            one avatar, and "the moment a second thing lands there it becomes a
            growth surface" — a rule about a SET is worth holding with a hook.

            The section rail's collapse toggle is deliberately NOT here. It belongs
            to the rail and lives in the rail's own head; this cluster is actions on
            the app, and the day something that merely points somewhere lands in it
            is the day it stops being that. */}
        <div data-slot="app-bar-actions" className="flex shrink-0 items-center gap-0.5">
          {/* What the app is doing, when it is doing it somewhere you cannot
              see. Renders nothing when there is nothing to say. */}
          <JobStatus />
          {/* No Transactions link here any more — it lives under Money in the
              section menu, with a line saying what it is for. It was added to
              this bar when the page had no permanent door at all; now that the
              nav has one, keeping both would be the settings-gear duplication
              over again: the same destination twice, a hand's width apart,
              with nothing to say why there are two. */}
          {/* THE ONE CONTROL IN HERE THAT POINTS SOMEWHERE, and it is deliberate
              rather than a lapse. The rule above is that anything which points goes
              in the rail, and Import has a rail row — but the two ways data enters
              this app were one intent split across two places, and one of them was
              three levels inside the page for changing configuration while the
              other was one click from anywhere. Five of seven Sources arrive as a
              Statement, so the buried half is the common one.

              ADJACENT TO SYNC, WHICH IS THE WHOLE POINT: "fetch what is connected"
              and "bring in what I exported myself" are the same question asked of
              two different kinds of Source, and a reader who does not know which
              kind theirs is should not have to choose a destination to find out.

              NOT A GROWTH SURFACE, because the cluster is a named whitelist rather
              than a count — `smoke.spec.ts` § "nothing was added to the trailing
              cluster" names every control allowed here, links included, so the next
              thing to land needs an argument in a diff rather than a quiet commit. */}
          <Button asChild variant="ghost" size="icon">
            <Link href="/import" aria-label="Import a statement" title="Import">
              <FileUp className="size-3.5" />
            </Link>
          </Button>
          {syncable && (
            <Button variant="ghost" size="icon" onClick={refresh} disabled={pending}
              aria-label="Sync connected sources and prices" title="Sync">
              {pending
                ? <Loader2 className="size-3.5 animate-spin" />
                : <RefreshCw className="size-3.5" />}
            </Button>
          )}
          {/* No settings gear here. It pointed at /settings and so did "All
              settings" in the account menu two icons to its right — the same
              destination twice, within 60px. Every comparable (GitHub, Linear,
              Stripe, Google) files settings under the avatar, so that is the
              one that stayed. When someone is signed out there is no avatar
              and no settings to reach, so nothing is lost. */}
          {/* PRIVACY MODE, BESIDE THE THEME TOGGLE because it is the same kind of control:
              an action on how the app is DRAWN, flipped on the spot, wanted most at the
              moment a screen share starts. It writes the same preference as the Settings
              switch and they read one state (`lib/privacy-control.ts`).

              THE ICON IS THE STATE, not the action: an open eye while amounts are
              visible, a struck one while they are hidden. The name says it in words and
              `aria-pressed` says it to a screen reader. An icon adds no words to the
              page, so the word budget is untouched. */}
          <Button variant="ghost" size="icon" onClick={() => privacy.set(!privacy.on)}
            aria-pressed={privacy.on}
            aria-label={privacy.on ? "Privacy mode is on" : "Privacy mode is off"}
            title={privacy.on ? "Privacy mode is on" : "Privacy mode is off"}>
            {privacy.on ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </Button>
          <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle theme">
            {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </Button>
          <AccountMenu initials={initials} owner={owner} signedIn={signedIn} />
        </div>
      </div>

      {msg && (
        <div className="mx-auto max-w-[1100px] px-5 pb-1.5 text-[11.5px] text-muted-foreground sm:px-7">
          {msg}
        </div>
      )}
    </div>
  );
}


/**
 * The section the reader is in, read from the URL.
 *
 * A PREFIX TEST, so `/property/12` says Property rather than nothing. `/` is the
 * exception and has to be, because every path starts with it.
 *
 * Longest match wins. Nothing in the map is a prefix of anything else today, and
 * sorting rather than relying on that is one line — the alternative is a nav item
 * added under an existing route silently never being named.
 */
function SectionName() {
  const pathname = usePathname();
  /* `NAMED_ROUTES`, NOT `NAV_ITEMS`, and the difference is one route: `/account`
     is reachable from the menu below and deliberately has no rail row, so reading
     the rail's own list left this heading EMPTY there — on the one surface this
     change moved out of Settings, where it used to read "Settings". */
  const here = [...NAMED_ROUTES]
    .filter((i) => i.href !== "/")
    .sort((a, b) => b.href.length - a.href.length)
    .find((i) => pathname.startsWith(i.href))
    ?? (pathname === "/" ? OVERVIEW : undefined);

  return (
    /* 15px SEMIBOLD, and the ceiling on it is the page contract rather than taste.
       It has to read as the frame's own label for where you are — 13px regular sat
       between the rail's 12.5px rows and the page's 26px heading saying nothing about
       which it belonged to. It must also stay plainly below the hero, which is 46px
       and is the one figure on any screen allowed to win. */
    <span className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight">
      {here?.label}
    </span>
  );
}

/* ---------------------------------------------------------------------------
   The avatar opens a MENU, not a single hidden action.

   It swapped the initials for a sign-out glyph on hover, which meant the only
   thing the control did was the most destructive thing it could do, and there
   was no way to discover that before doing it. Apple Card puts every
   account-related destination behind one ⋯; Health opens a profile sheet from
   the avatar. Both are menus. A control whose whole behaviour is revealed only
   by hovering it is a control nobody trusts.
--------------------------------------------------------------------------- */

function AccountMenu({ initials, owner, signedIn }: { initials: string; owner?: string; signedIn?: boolean }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative ml-1">
      <button
        type="button" onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu" aria-expanded={open}
        aria-label={owner ? `${owner} — account menu` : "Account menu"}
        className="grid size-7 place-items-center rounded-full bg-secondary text-[11px] font-medium text-secondary-foreground hover:bg-accent"
      >
        {initials}
      </button>

      {open && (
        <>
          {/* Click-away. A menu that only closes by re-clicking its trigger is
              the second most common way these go wrong. */}
          <button
            type="button" aria-hidden tabIndex={-1}
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            role="menu"
            className="absolute right-0 z-50 mt-1.5 w-52 overflow-hidden rounded-xl border border-border bg-popover py-1 shadow-lg"
          >
            {owner && (
              <p className="truncate px-3 py-1.5 text-[11.5px] text-muted-foreground">
                {signedIn ? `Signed in as ${owner}` : owner}
              </p>
            )}
            {/* A ROUTE NOW, NOT A HASH INTO SETTINGS. The Account reading left the
                configuration rail — it reports an identity and offers almost nothing
                to change, and docs/concepts/design.md § 4 had already filed account surfaces behind
                one avatar, which the rail had been duplicating. This menu is where
                it lives, so this is the only door to it. */}
            <MenuLink href="/account" icon={UserRound} onClick={() => setOpen(false)}>
              Account
            </MenuLink>
            <MenuLink href="/settings/preferences" icon={SlidersHorizontal} onClick={() => setOpen(false)}>
              Preferences
            </MenuLink>
            <MenuLink href="/settings" icon={Settings} onClick={() => setOpen(false)}>
              All settings
            </MenuLink>
            {/* SIGN OUT IS THE ONLY AUTH-GATED ITEM. The menu itself renders
                either way, because self-hosted mode has no sign-in provider and
                therefore no session — and gating the whole menu on `signedIn` is what
                would have left that mode with no route to settings at all once
                the toolbar gear went. There is nothing to sign out OF. */}
            {signedIn && (
              <>
                <div className="my-1 border-t border-border" />
                {/* Not a Link: /auth/logout is a full-page redirect that must
                    also end the session at the provider where it allows, and a
                    client navigation would not. */}
                <a
                  href="/auth/logout" role="menuitem"
                  className="flex items-center gap-2.5 px-3 py-1.5 text-[12.5px] hover:bg-accent"
                >
                  <LogOut className="size-3.5 text-muted-foreground" aria-hidden /> Sign out
                </a>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function MenuLink({
  href, icon: Icon, children, onClick,
}: { href: string; icon: typeof Settings; children: React.ReactNode; onClick: () => void }) {
  return (
    <Link
      href={href} role="menuitem" onClick={onClick}
      className="flex items-center gap-2.5 px-3 py-1.5 text-[12.5px] hover:bg-accent"
    >
      <Icon className="size-3.5 text-muted-foreground" aria-hidden /> {children}
    </Link>
  );
}
