"use client";
import Link from "next/link";
import { useState } from "react";
import { AVATAR_MENU } from "@/lib/navigation";
import { usePrivacyControl } from "@/lib/privacy-control";
import { useThemeControl } from "@/lib/use-theme";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The avatar, and the menu behind it: Account, Settings, Sign out (#102).

   THE AVATAR OPENS A MENU, NOT A SINGLE HIDDEN ACTION. It swapped the initials for
   a sign-out glyph on hover, which meant the only thing the control did was the
   most destructive thing it could do, with no way to find that out first.
   docs/concepts/design.md § 4: Apple Card puts every account destination behind
   one `⋯` and Health opens a profile sheet from the avatar. Both are menus.

   IT LIVES AT THE FOOT OF THE RAIL, and in the header only on a phone, which has no
   rail. The two are the same component with a different `placement`, never two menus:
   one list of destinations (`AVATAR_MENU`), one accessible name, and `display: none`
   on the copy that is not in use takes it out of the accessibility tree as well as
   off the screen.

   HOW THE APP IS DRAWN IS IN HERE TOO (ADR-0048): hide amounts, dark theme. Each was
   an icon in a bar across every page, and that bar is gone. They are set once and
   lived with, which is what a menu is for; the price is a second tap at the start of
   a screen share.

   THE RAIL'S MENU IS `fixed`, not `absolute`: the rail scrolls (`overflow-y:
   auto`), which clips an absolutely positioned child at the rail's own width and
   would cut the menu to 56px on the icon rail. A fixed box is not clipped by a
   scroll container that is not its containing block.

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
    <div className={cn("relative", rail && "w-full", className)}>
      <button
        type="button" onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu" aria-expanded={open}
        aria-label={owner ? `${owner} — account menu` : "Account menu"}
        className={rail
          ? "flex min-h-9 w-full items-center gap-2 overflow-hidden rounded-lg px-3 text-left font-medium hover:bg-accent"
          : "grid size-11 place-items-center rounded-full border border-border bg-surface-2 text-base font-semibold hover:bg-accent"}
      >
        {rail ? (
          <>
            {/* THE NAME, OR THE INITIALS ON THE ICON RAIL, never both: beside a name a
                circle with its two first letters says it twice. */}
            <span aria-hidden className="rail-icon size-6 place-items-center text-sm font-semibold">{initials}</span>
            <span className="rail-label min-w-0 truncate">{owner ?? "Account"}</span>
          </>
        ) : initials}
      </button>

      {open && (
        <>
          <button
            type="button" aria-hidden tabIndex={-1}
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            role="menu"
            className={cn(
              "z-50 w-64 overflow-hidden rounded-xl border border-border bg-popover p-1 shadow-lg",
              rail ? "fixed bottom-16 left-3" : "absolute right-0 mt-1.5",
            )}
          >
            <AccountMenuItems owner={owner} signedIn={signedIn} onFollow={() => setOpen(false)} />
          </div>
        </>
      )}
    </div>
  );
}

const ROW = "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-base hover:bg-accent";

/** What the menu holds. Its own component so a test can draw it without a click. */
export function AccountMenuItems({ owner, signedIn, onFollow }: {
  owner?: string;
  signedIn?: boolean;
  onFollow?: () => void;
}) {
  const privacy = usePrivacyControl();
  const { theme, toggle } = useThemeControl();
  return (
    <>
      {signedIn && owner && (
        <p className="truncate px-3 pt-2 pb-1 text-sm text-muted-foreground">Signed in as {owner}</p>
      )}
      {AVATAR_MENU.map((item) => (
        <Link key={item.key} href={item.href} role="menuitem" onClick={onFollow} className={ROW}>
          {item.label}
        </Link>
      ))}

      <div className="mx-3 my-1 border-t border-border" />
      {/* THE MENU STAYS OPEN on these two: the reader sees the page change behind it, and
          can change it back without opening it again. */}
      <Toggle on={privacy.on} onToggle={() => privacy.set(!privacy.on)}>Hide amounts</Toggle>
      <Toggle on={theme === "dark"} onToggle={toggle}>Dark theme</Toggle>

      {signedIn && (
        <>
          <div className="mx-3 my-1 border-t border-border" />
          <a href="/auth/logout" role="menuitem" className={ROW}>Sign out</a>
        </>
      )}
    </>
  );
}

/** A row that is on or off. The word says which, so nothing rests on a tick alone. */
function Toggle({ on, onToggle, children }: { on: boolean; onToggle: () => void; children: string }) {
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={on} onClick={onToggle} className={ROW}>
      <span className="flex-1">{children}</span>
      <span aria-hidden className={on ? "font-semibold" : "text-muted-foreground"}>{on ? "On" : "Off"}</span>
    </button>
  );
}
