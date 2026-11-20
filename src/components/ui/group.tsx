"use client";
import { useState, type ComponentType, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { TONE_TEXT, type Tone } from "./tone";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   A heading over a list. NOT a panel.

   THE SYSTEM HAD `Section` AND NOTHING ELSE, so every list became a card. On a
   page that is three ranked lists that produced four panels of near-identical
   weight stacked down the column — and `docs/concepts/design.md` is explicit that there is
   ONE real card per page, the hero, because it is the only container that has
   to hold a claim and its caveats together. Three more said "these four things
   are peers" about a figure, a plan and two lists that are nothing of the kind.

   IT ALSO PRODUCED CARD-IN-CARD. Rows already sit on `surface-2`; wrapping them
   in a `Card` put a filled block inside a filled block, and the two greys read
   as one muddy area rather than as a list. Removing the outer one is what lets
   the rows become the visual unit, which is the whole point of a ranked list.

   SO: a small-caps label, optional meta pushed right, optional action, and the
   children directly on the page background. The gap between groups does the
   grouping, which is the same argument the rail's section headings make —
   "not a divider rule, which turns a rail of eleven icons into eleven icons and
   three lines".

   WHEN TO USE WHICH. `Section` is for a thing with a body that reads as a unit:
   a chart, a form, a table with its own description. `Group` is for a list
   whose ROWS are the units and whose heading is a label rather than a lid. If
   the contents would still make sense with the heading deleted, it is a Group.
--------------------------------------------------------------------------- */

export function Group({
  label, meta, action, summary, icon: Icon, iconTone = "default",
  collapsible = false, defaultOpen = true, children,
}: {
  label: ReactNode;
  /** Pushed to the right of the label. A count, a total — something scannable. */
  meta?: ReactNode;
  /** A control belonging to this list. Sits after the meta. */
  action?: ReactNode;
  /**
   * The one line worth reading when the group is SHUT.
   *
   * The same slot `Section` carries and for the same reason: a heading and a
   * count is not a reason to open anything.
   */
  summary?: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  iconTone?: Tone;
  collapsible?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = !collapsible || open;

  const heading = (
    <>
      {Icon && <Icon className={cn("size-3.5 shrink-0", TONE_TEXT[iconTone])} aria-hidden />}
      <span className="text-[10.5px] font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
      {collapsible && (
        <ChevronDown
          className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180")}
          aria-hidden
        />
      )}
    </>
  );

  return (
    <section data-slot="group" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {/* The disclosure wraps the LABEL ONLY. `action` is a Button, and a
            button inside a button is invalid HTML that React reports as a
            hydration failure at runtime rather than a type error at build —
            the same trap `Section` and `Assist` both record. */}
        {collapsible ? (
          <button
            type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
            className="flex cursor-pointer items-center gap-2 text-left"
          >
            {heading}
          </button>
        ) : <div className="flex items-center gap-2">{heading}</div>}

        {(meta || action) && (
          <div className="ml-auto flex items-center gap-2.5">
            {meta}
            {action}
          </div>
        )}
      </div>

      {summary && !shown && (
        <p className="text-[13px] leading-relaxed text-foreground">{summary}</p>
      )}

      {shown && <div className="flex flex-col gap-2">{children}</div>}
    </section>
  );
}
