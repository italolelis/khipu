"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  SUB_NAVS, legacyTabTarget, recordPath, splitTabs, subHref, tabActive, tabsFor,
  type SubSection,
} from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   A section's readings as a strip of tabs under the page, each one a route
   (ADR-0030). Rendered by the section's LAYOUT, so the strip persists while the
   tab page under it changes, and each tab page owns its own hero, notices,
   stats and sections.

   LINKS, NOT CLIENT-STATE TABS. A tab is a navigation: the back button moves
   between tabs, a tab is a URL somebody can send, and the server renders only
   what the tab shows. It is a `nav` landmark with the current tab marked
   `aria-current="page"`, which is what a screen reader and the smoke suite both
   look for.

   TAKES THE SECTION'S KEY, NOT ITS NAV. A `SubNav` holds icon components, and a
   function cannot cross from the server layout into this client component; the
   key can, and the list is read back out of `SUB_NAVS` here, never copied.

   THE FIRST LINE OF THE PAGE, 42px tall, and the page contract is why it is no taller:
   the strip is above the figure, so its height is the figure's. A page with no readings
   keeps the same space empty (`globals.css` § the figure lands in the same place), so
   moving between sections does not move the number.

   SCROLLS, NEVER WRAPS. Two lines of tabs on a 412px phone would push the figure
   a whole row down on every tab of every section; `overflow-x-auto` with
   `shrink-0` tabs keeps the strip one line tall, and the current tab is scrolled
   into view so a reader on the fourth never sees a strip that hides where they are.

   MORE, FOR A SECTION WITH MORE READINGS THAN A PHONE HAS ROOM FOR (ADR-0038).
   Which readings are tabs and which sit behind the last control is a property of
   the table (`SubSection.overflow`, read through `splitTabs`), never of this file:
   Portfolio marks four and no other section marks any, so every other strip is
   drawn exactly as before. The menu is Radix's (already a dependency through
   `ui/`), which is what gives it arrow-key movement, Escape, typeahead and focus
   returned to the trigger; each item is still a LINK to the reading's own route,
   so middle-click, back and a copied address behave as they do on a tab.

   WHEN THE ACTIVE READING IS BEHIND THE MENU, THE TRIGGER IS THE CURRENT TAB. It
   takes the tab styling and `aria-current="page"`, and shows the reading's own
   label in place of "More" (accessible name "More: Crypto"). A strip whose four
   tabs are all unmarked while the page says Crypto would be a strip that hides
   where the reader is, which is the failure the scroll-into-view below exists to
   prevent.

   WORDS AND NO ICONS (ADR-0048). Four icon-bearing tabs and the trigger were wider than a
   412px phone, and nobody told Holdings from Income by a glyph.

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

  const { primary, overflow } = splitTabs(nav, hide);
  const behind = overflow.find((item) => item.key === active);

  const tabClass = (current: boolean) => cn(
    "flex shrink-0 items-center gap-1.5 border-b-2 py-2 text-base",
    current
      ? "border-brand font-semibold"
      : "border-transparent text-muted-foreground hover:text-foreground",
  );
  /* A count on the tab, for a section whose layout knows one (Review's queue). 0
     prints as 0: "nothing to review" is an answer, not an absence. */
  const count = (item: SubSection) => counts?.[item.key] !== undefined && (
    <span data-slot="tab-count" className="text-sm font-normal tabular-nums text-muted-foreground">
      {counts[item.key]!.toLocaleString()}
    </span>
  );
  const tab = (item: SubSection, className?: string) => (
    <Link
      key={item.key}
      href={subHref(nav, item.key, params, on)}
      prefetch={false}
      aria-current={item.key === active ? "page" : undefined}
      title={item.blurb}
      className={cn(tabClass(item.key === active), className)}
    >
      {item.label}
      {count(item)}
    </Link>
  );

  return (
    <nav
      data-slot="section-tabs"
      aria-label={`${nav.label} readings`}
      className="no-scrollbar flex gap-5 overflow-x-auto sm:gap-6"
    >
      {primary.map((item) => tab(item))}
      {/* IN THE STRIP WHERE THERE IS ROOM, behind More where there is not. `display: none`
          on whichever is not in use, so a reader meets each tab once. */}
      {overflow.map((item) => tab(item, "max-lg:hidden"))}
      {overflow.length > 0 && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              data-slot="section-tabs-more"
              aria-label={behind ? `More: ${behind.label}` : "More"}
              aria-current={behind ? "page" : undefined}
              className={cn(tabClass(!!behind), "cursor-pointer lg:hidden")}
            >
              {behind ? behind.label : "More"}
              <ChevronDown className="size-4 shrink-0" aria-hidden />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              data-slot="section-tabs-menu"
              align="end" sideOffset={6} collisionPadding={12}
              className="z-50 min-w-40 rounded-xl border border-border bg-popover p-1 shadow-lg"
            >
              {overflow.map((item) => {
                const current = item.key === active;
                return (
                  <DropdownMenu.Item key={item.key} asChild>
                    <Link
                      href={subHref(nav, item.key, params, on)}
                      prefetch={false}
                      aria-current={current ? "page" : undefined}
                      title={item.blurb}
                      className={cn(
                        "flex min-h-11 items-center gap-2 rounded-lg px-3 text-base outline-none data-[highlighted]:bg-accent",
                        current && "font-semibold",
                      )}
                    >
                      {item.label}
                      {count(item)}
                    </Link>
                  </DropdownMenu.Item>
                );
              })}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </nav>
  );
}
