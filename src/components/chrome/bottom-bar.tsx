"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useRef, useState } from "react";
import { ChevronUp } from "lucide-react";
import {
  BOTTOM_BAR, inItem, railCount, type BarEntry, type NavGroup, type NavItem, type RailCounts,
} from "@/lib/navigation";
import { TONE_TEXT } from "@/components/ui/tone";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   THE PHONE'S NAVIGATION: A BAR AT THE THUMB, AND A SHEET PER GROUP (#110, ADR-0038).

   Below `sm` the sidebar is gone (`max-sm:hidden` on it) and this takes its place:

     [ Overview ]  [ Money ^ ]  [ Wealth ^ ]

   Overview is a destination and goes straight there. (Insights closed the bar as a
   second destination until #174 removed it.) A group is not a destination: it opens a sheet listing its sections, so every section is two taps
   away (the group, then the section) and Sources, Import, Settings and Account are
   one tap and two taps from the top bar. Nothing is three deep.

   BUILT FROM `BOTTOM_BAR`, WHICH IS BUILT FROM `NAV_GROUPS`, the table the sidebar
   draws. A section added to a group shows up in the sidebar and in its sheet from
   one edit; the alternative, a phone list written beside the group list, is the
   second copy that drifts the first time a section moves. The counts are the
   sidebar's too (`railCount`), so a Review queue with rows says so on the sheet's
   Transactions row exactly as it does on the rail's.

   A SHEET IS A DISCLOSURE, NOT A MODAL, and that is the whole keyboard story. The
   obvious primitive, `ui/drawer.tsx`, is `aria-modal` and TRAPS Tab inside the
   panel, which is right for a form and wrong for navigation: the bar is the way
   around the app, and a reader who opens a sheet and tabs on should be able to
   leave it. So the trigger is a button with `aria-expanded` and `aria-controls`,
   the sheet's links follow it in tab order, Escape closes it and puts focus back on
   the trigger, and a keyboard move to somewhere outside this component closes it.
   Focus is never held and never lost.

   WHAT CLOSES A SHEET. Escape; the scrim; following a link in it; the route
   changing for any other reason (back, a redirect); pressing its own trigger again;
   and focus moving to an element outside the component. The last one tests
   `relatedTarget`, which is null when Safari's click does not focus a button, and a
   null means "no keyboard move happened" rather than "focus left": treating it as
   leaving closed the sheet on mousedown, before the tap on a link in it landed.

   THE SCRIM SITS UNDER THE BAR, not over it, so that pressing another group's
   trigger while a sheet is open switches sheets in one tap instead of closing the
   first and needing a second to open the next.

   ONLY THE PHONE'S: `sm:hidden` on the root is `display: none`, which takes the bar
   out of the accessibility tree as well as off the screen, so a wide screen has the
   sidebar as its one navigation. The bar's height is `--bottom-bar` in
   `globals.css`, the same variable the frame pads its foot by, so the last row of a
   table can never sit beneath it; the safe-area inset is added to both.
--------------------------------------------------------------------------- */

export function BottomBar({ counts = { review: 0 } }: { counts?: RailCounts }) {
  const pathname = usePathname();
  /* WHICH SHEET IS OPEN IS REMEMBERED WITH THE PATH IT WAS OPENED ON, and counts only
     there. The route changing by a means other than a link in the sheet (back, a
     redirect, a link elsewhere on the page) leaves whatever was open describing the page
     we left. Clearing it in an effect is one render too late (the stale sheet draws
     once) and is a state write synchronously inside an effect, which the linter refuses;
     derived from the path, the stale sheet is never drawn at all. */
  const [opened, setOpened] = useState<{ key: string; path: string } | null>(null);
  const open = opened?.path === pathname ? opened.key : null;
  const setOpen = (next: string | null | ((o: string | null) => string | null)) => {
    const key = typeof next === "function" ? next(open) : next;
    setOpened(key === null ? null : { key, path: pathname });
  };
  const root = useRef<HTMLDivElement>(null);
  const sheetId = useId();

  /** Close, and hand focus back to the trigger that opened the sheet. */
  const close = (restoreFocus: boolean) => {
    if (open && restoreFocus) {
      root.current?.querySelector<HTMLElement>(`[data-group="${open}"]`)?.focus();
    }
    setOpen(null);
  };

  return (
    <div
      ref={root}
      data-slot="bottom-bar"
      className="sm:hidden"
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); close(true); } }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (to && !root.current?.contains(to)) setOpen(null);
      }}
    >
      {open && (
        <button
          type="button" aria-hidden tabIndex={-1} data-slot="bottom-bar-scrim"
          className="fixed inset-0 z-[45] cursor-default bg-black/35"
          onClick={() => setOpen(null)}
        />
      )}
      <nav
        aria-label="Destinations"
        className={cn(
          "fixed inset-x-0 bottom-0 z-[47] border-t border-border bg-surface-2",
          "h-[var(--bottom-bar-clear)] pb-[env(safe-area-inset-bottom,0px)]",
        )}
      >
        <ul className="m-0 flex h-[var(--bottom-bar)] list-none p-0">
          {BOTTOM_BAR.map((entry) => (
            <li key={key(entry)} className="relative flex min-w-0 flex-1">
              {entry.kind === "link"
                ? <BarLink item={entry.item} current={inItem(entry.item, pathname)} />
                : (
                  <BarGroup
                    group={entry.group} counts={counts} pathname={pathname}
                    open={open === entry.group.key} sheetId={`${sheetId}-${entry.group.key}`}
                    onToggle={() => setOpen((o) => (o === entry.group.key ? null : entry.group.key))}
                    onFollow={() => setOpen(null)}
                  />
                )}
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

const key = (e: BarEntry) => (e.kind === "link" ? e.item.key : e.group.key);

/** What every cell of the bar looks like: an icon over a word, a 44px-or-taller target. */
const CELL = "flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] leading-none transition-colors";
const cellTone = (current: boolean) => current ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground";

function BarLink({ item, current }: { item: NavItem; current: boolean }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href} prefetch={false}
      aria-current={current ? "page" : undefined}
      className={cn(CELL, cellTone(current))}
    >
      <Icon className="size-[18px]" aria-hidden />
      <span className="truncate">{item.label}</span>
    </Link>
  );
}

/**
 * One group's button and, when `open`, its sheet. EXPORTED FOR THE RENDER SEAM and for
 * nothing else: `BottomBar` owns which sheet is open, state a server render cannot
 * reach, so a test that wants the sheet's markup hands this the `open` it would have.
 */
export function BarGroup({
  group, counts, pathname, open, sheetId, onToggle, onFollow,
}: {
  group: NavGroup;
  counts: RailCounts;
  pathname: string;
  open: boolean;
  sheetId: string;
  onToggle: () => void;
  onFollow: () => void;
}) {
  /* THE GROUP IS "CURRENT" WHEN ANY OF ITS SECTIONS IS, shown by tone, and not by
     `aria-current`: that attribute names the page, and the page is a row in the sheet. */
  const inside = group.items.some((i) => inItem(i, pathname));
  const Icon = group.icon;

  return (
    <>
      <button
        type="button" data-group={group.key}
        onClick={onToggle}
        aria-expanded={open} aria-controls={sheetId}
        className={cn(CELL, cellTone(inside || open), open && "bg-card")}
      >
        <Icon className="size-[18px]" aria-hidden />
        <span className="flex items-center gap-0.5 truncate">
          {group.label}
          <ChevronUp aria-hidden className={cn("size-3 transition-transform motion-reduce:transition-none", open && "rotate-180")} />
        </span>
      </button>
      {open && (
        <div
          id={sheetId} role="group" aria-label={`${group.label} sections`}
          data-slot="bottom-bar-sheet"
          className={cn(
            "fixed inset-x-0 bottom-[var(--bottom-bar-clear)] z-[46] max-h-[70vh] overflow-y-auto",
            "rounded-t-2xl border border-b-0 border-border bg-popover p-2 shadow-lg",
          )}
        >
          <p className="px-3 pb-1 pt-1.5 text-[12px] font-medium text-muted-foreground">{group.label}</p>
          <ul className="m-0 flex list-none flex-col p-0">
            {group.items.map((item) => (
              <li key={item.key}><SheetRow item={item} counts={counts} pathname={pathname} onFollow={onFollow} /></li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function SheetRow({
  item, counts, pathname, onFollow,
}: { item: NavItem; counts: RailCounts; pathname: string; onFollow: () => void }) {
  const Icon = item.icon;
  const current = inItem(item, pathname);
  const count = railCount(item.key, counts);
  return (
    <Link
      href={item.href} prefetch={false} onClick={onFollow}
      aria-current={current ? "page" : undefined}
      /* THE NAME IS THE BARE LABEL, as on the rail (`sidebar.tsx`): the "Soon" pill and the
         count are children of this link, so without it Insurance is "Insurance Soon" and
         Transactions "Transactions 3" to a screen reader and to `getByRole(..., { exact })`.
         The count rides in the title, where a pointer reads it. */
      aria-label={item.label}
      title={count ? `${item.label}, ${count.text}` : item.label}
      className={cn(
        /* 44px, the smallest target a thumb is reliable on. */
        "flex min-h-11 items-center gap-3 rounded-lg border px-3 text-[14px] transition-colors",
        current
          ? "border-border bg-card font-medium text-foreground"
          : "border-transparent text-foreground/85 hover:bg-accent/60",
      )}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="truncate">{item.label}</span>
      {item.status === "soon" && (
        <span className="shrink-0 rounded-full border border-border px-1.5 py-px text-[10px] font-normal text-muted-foreground">
          Soon
        </span>
      )}
      {count && (
        <span data-slot="rail-count"
          className={cn("ml-auto shrink-0 font-mono text-[12px] tabular-nums", TONE_TEXT[count.tone])}>
          {count.text}
        </span>
      )}
    </Link>
  );
}
