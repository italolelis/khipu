"use client";
import Link from "next/link";
import { useState } from "react";
import { LogOut } from "lucide-react";
import { AVATAR_MENU } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The avatar, and the menu behind it: Account, Settings, Sign out (#102).

   THE AVATAR OPENS A MENU, NOT A SINGLE HIDDEN ACTION. It swapped the initials for
   a sign-out glyph on hover, which meant the only thing the control did was the
   most destructive thing it could do, with no way to find that out first.
   docs/concepts/design.md § 4: Apple Card puts every account destination behind
   one `⋯` and Health opens a profile sheet from the avatar. Both are menus.

   IT LIVES AT THE FOOT OF THE RAIL, and in the app bar only on a phone. Register's
   sidebar lists places that show money and files the two that configure the app
   behind the person at its foot. A phone has no rail column (it is a strip that
   scrolls sideways, and a foot at the far end of it is a door nobody finds), so
   there the bar keeps one. The two are the same component with a different
   `placement`, never two menus: one list of destinations (`AVATAR_MENU`), one
   accessible name, and `display: none` on the copy that is not in use takes it
   out of the accessibility tree as well as off the screen.

   THE RAIL'S MENU IS `fixed`, not `absolute`: the rail scrolls (`overflow-y:
   auto`), which clips an absolutely positioned child at the rail's own width and
   would cut a 208px menu to 56px on the icon rail. A fixed box is not clipped by
   a scroll container that is not its containing block. The bar's copy stays
   absolute, because the bar's `backdrop-filter` makes IT the containing block
   for a fixed child and a fixed menu would be placed against the bar.

   SIGN OUT IS THE ONLY AUTH-GATED ITEM. The menu renders either way, because
   self-hosted mode has no sign-in provider and therefore no session, and gating
   the whole menu on `signedIn` would leave that mode with no route to Settings
   at all. There is nothing to sign out OF.
--------------------------------------------------------------------------- */

export function AccountMenu({
  owner, signedIn, placement, className,
}: {
  owner?: string;
  signedIn?: boolean;
  placement: "rail" | "bar";
  className?: string;
}) {
  const [open, setOpen] = useState(false);

  const initials = (owner ?? "")
    .split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "·";
  const rail = placement === "rail";

  return (
    <div className={cn("relative", rail ? "w-full" : "ml-1", className)}>
      <button
        type="button" onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu" aria-expanded={open}
        aria-label={owner ? `${owner} — account menu` : "Account menu"}
        className={rail
          ? "flex w-full items-center gap-2.5 overflow-hidden rounded-lg px-2.5 py-1.5 text-left hover:bg-accent/60"
          : "grid size-7 place-items-center rounded-full bg-secondary text-[11px] font-medium text-secondary-foreground hover:bg-accent"}
      >
        {rail ? (
          <>
            <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-brand/15 text-[11px] font-medium text-brand">
              {initials}
            </span>
            {/* THE LABELS GO WITH THE REST WHEN THE RAIL IS ICONS, leaving the circle. */}
            <span className="rail-label flex min-w-0 flex-col leading-tight">
              <span className="truncate text-[12.5px] font-medium text-foreground">{owner ?? "Account"}</span>
              <span className="truncate text-[11px] text-muted-foreground">
                {signedIn ? "Settings, sign out" : "Settings"}
              </span>
            </span>
          </>
        ) : initials}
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
            className={cn(
              "z-50 w-52 overflow-hidden rounded-xl border border-border bg-popover py-1 shadow-lg",
              rail ? "fixed bottom-16 left-3" : "absolute right-0 mt-1.5",
            )}
          >
            {owner && (
              <p className="truncate px-3 py-1.5 text-[11.5px] text-muted-foreground">
                {signedIn ? `Signed in as ${owner}` : owner}
              </p>
            )}
            {AVATAR_MENU.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.key} href={item.href} role="menuitem" onClick={() => setOpen(false)}
                  className="flex items-center gap-2.5 px-3 py-1.5 text-[12.5px] hover:bg-accent"
                >
                  <Icon className="size-3.5 text-muted-foreground" aria-hidden /> {item.label}
                </Link>
              );
            })}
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
