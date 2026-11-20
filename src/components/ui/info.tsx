"use client";

import { useId, useState, type ReactNode } from "react";
import { Info as InfoIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   An explanation, on request.

   THE PROBLEM IT SOLVES. Every form in this app explained itself under every
   field, and the explanations are good — they are the reason a reader can trust
   what a number means. But thirteen of them stacked down one dialog is a wall of
   prose with the controls buried in it, and a reader filling in a grant for the
   second time has read all of it and needs none of it. The owner, looking at that
   dialog: "this is ugly and cumbersome, too much text".

   SO THE TEXT STAYS AND STOPS SHOUTING. Nothing is deleted — a hint that was
   worth writing is worth keeping, and several of them are the only place a rule
   is stated at all. It moves behind one icon per field, and the form becomes
   labels and controls.

   INLINE, NOT A FLOATING BUBBLE, AND THAT IS A CONSTRAINT RATHER THAN A
   PREFERENCE. `Dialog` scrolls its own body with `overflow-y-auto`, so anything
   absolutely positioned is clipped at its edges — the last field in a long form
   would open a tooltip nobody could read. Escaping that needs a portal and
   collision detection, which is a real piece of infrastructure and not something
   to smuggle in under a hint. Revealing in place cannot be clipped, works on a
   touch screen where hover does not exist, and is the same interaction for
   everybody.

   IT IS A BUTTON, WITH THE TEXT TIED TO THE CONTROL. `aria-expanded` says what it
   does, `aria-describedby` on the field means a screen reader gets the
   explanation whether or not the icon was ever pressed, and the text is real DOM
   rather than a `title` attribute — which is unreachable by keyboard, invisible
   on touch, and untestable.

   Knows nothing about this application, as everything in `ui/` must not.
--------------------------------------------------------------------------- */

export function Info({ children, label, className }: {
  /** The explanation. Kept short — a paragraph belongs in a `Callout`. */
  children: ReactNode;
  /** What it explains, so the button says "About the strike" rather than "info". */
  label: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`About ${label}`}
        data-slot="info"
        className={cn(
          "inline-grid size-3.5 shrink-0 place-items-center rounded-full text-muted-foreground",
          "hover:text-foreground focus-visible:outline-none focus-visible:ring-2",
          "focus-visible:ring-[var(--brand)] cursor-pointer",
          open && "text-foreground",
          className,
        )}
      >
        <InfoIcon className="size-3.5" aria-hidden />
      </button>
      {/* ALWAYS IN THE DOM, hidden visually when shut. A screen reader reaches it
          through `aria-describedby` without anybody pressing anything, which is
          the point: the explanation is quiet, not absent. */}
      <span
        id={id}
        className={cn(
          "text-[11px] leading-snug text-muted-foreground",
          open ? "block basis-full" : "sr-only",
        )}
      >
        {children}
      </span>
    </>
  );
}
