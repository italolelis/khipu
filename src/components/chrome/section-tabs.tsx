"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  SUB_NAVS, legacyTabTarget, recordPath, subHref, tabActive, tabsFor,
} from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   A section's readings as a strip of tabs under the page, each one a route
   (ADR-0030). Rendered by the section's LAYOUT, so the strip persists while the
   tab page under it changes, and each tab page owns its own hero, notices,
   stats, assist and sections.

   LINKS, NOT CLIENT-STATE TABS. A tab is a navigation: the back button moves
   between tabs, a tab is a URL somebody can send, and the server renders only
   what the tab shows. It is a `nav` landmark with the current tab marked
   `aria-current="page"`, which is what a screen reader and the smoke suite both
   look for.

   TAKES THE SECTION'S KEY, NOT ITS NAV. A `SubNav` holds icon components, and a
   function cannot cross from the server layout into this client component; the
   key can, and the list is read back out of `SUB_NAVS` here, never copied.

   SITS TIGHT, AND THE PAGE CONTRACT IS WHY. `main` stacks its children with a 28px
   gap, so a strip above the hero cost 43px and the figure landed at y=168 against a
   160 ceiling. The ceiling is the contract (every tab's figure lands where every
   other page's does), so the strip gives the height back instead: `py-1.5` and a
   `-mb-3` that closes most of the gap under it. Measured, not guessed: see the
   smoke loop's hero-y assertion.

   SCROLLS, NEVER WRAPS. Two lines of tabs on a 412px phone would push the figure
   a whole row down on every tab of every section; `overflow-x-auto` with
   `shrink-0` tabs keeps the strip one line tall, and the current tab is scrolled
   into view so a reader on the fourth never sees a strip that hides where they are.

   THE HASH HALF OF THE LEGACY REDIRECT LIVES HERE, because a fragment never
   reaches the server: `legacyTabTarget` answers for `?view=` on the server (the
   page redirects) and for `#key` in the browser (this effect does).
--------------------------------------------------------------------------- */

export function SectionTabs({
  section, counts, hide = [],
}: {
  section: string;
  counts?: Record<string, number>;
  /** Tab keys that cannot open here (their route redirects away), so none is drawn. */
  hide?: string[];
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const nav = SUB_NAVS.find((n) => n.section === section);

  useEffect(() => {
    if (!nav) return;
    const redirect = () => {
      const target = legacyTabTarget(
        nav, new URLSearchParams(), window.location.hash, recordPath(nav, pathname),
      );
      /* A DOCUMENT `replace`, NOT `router.replace`. The client router kept the old
         fragment's URL when asked from an effect on first paint (the smoke test saw
         `/equity` stay put), and a bookmark redirect is rare enough that a real
         navigation costs nothing. `replace` also keeps back from returning here. */
      if (target) window.location.replace(target);
    };
    redirect();
    /* AND WHEN THE FRAGMENT CHANGES WITHOUT A LOAD. Pasting `/settings#rules` into a
       tab already on `/settings` is a hash-only navigation: the page does not reload
       and the pathname is unchanged, so the mount-time check above never runs. */
    window.addEventListener("hashchange", redirect);
    return () => window.removeEventListener("hashchange", redirect);
  }, [nav, pathname]);

  useEffect(() => {
    document.querySelector('[data-slot="section-tabs"] [aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [pathname]);

  if (!nav || tabsFor(pathname) !== nav) return null;
  const active = tabActive(nav, pathname);
  /* A RECORD'S TABS ARE BUILT ON THE RECORD (`/property/12/costs`), never on the
     section path, which is the list. */
  const on = recordPath(nav, pathname);

  return (
    <nav
      data-slot="section-tabs"
      aria-label={`${nav.label} readings`}
      className="no-scrollbar -mx-1 -mb-3 flex gap-1 overflow-x-auto border-b border-border px-1"
    >
      {nav.items.filter((item) => !hide.includes(item.key)).map((item) => {
        const current = item.key === active;
        const Icon = item.icon;
        return (
          <Link
            key={item.key}
            href={subHref(nav, item.key, params, on)}
            prefetch={false}
            aria-current={current ? "page" : undefined}
            className={cn(
              "-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-1.5 text-[13px] transition-colors",
              current
                ? "border-brand font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden />
            {item.label}
            {/* A count on the tab, for a section whose layout knows one (Review's
                queue). 0 prints as 0: "nothing to review" is an answer, not an
                absence. */}
            {counts?.[item.key] !== undefined && (
              <span data-slot="tab-count" className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground">
                {counts[item.key]!.toLocaleString()}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
