"use client";
import { useState, type ReactNode } from "react";
import { ChevronDown, Loader2, Sparkles } from "lucide-react";
import { Button } from "./button";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Asking a model for something, in one shape.

   THE APP HAD FOUR SHAPES FOR THE SAME IDEA. A card on the overview, a bare
   `Propose budgets` button floating between two callouts on Budget, a
   collapsible section on Transactions, a dialog on Subscriptions. Same promise
   every time — a model will suggest something and you decide — rendered four
   ways, so the reader had to work out on each screen whether this thing was
   about to change their data.

   THE RULES ARE NOT NEW; THEY WERE JUST ONLY FOLLOWED ON ONE SCREEN. docs/concepts/design.md
   already records the research: of seven products examined, four shipping an
   LLM, none put generated output above the figures, and the ones that do it
   well are pull-based — you ask, it answers. Encoding that here means every
   future screen gets it for free instead of re-deriving it.

   THE THREE THINGS THIS GUARANTEES

   IT IS ALWAYS BELOW THE NUMBERS. Guaranteed by `Page`, which has one `assist`
   slot and puts it after the hero and the stats. There is no prop that would
   let a page put it on top.

   IT ALWAYS SAYS WHAT HAPPENS WHEN YOU PRESS IT, before you press it. `promise`
   is required. "Nothing is saved until you accept it, row by row" was written
   for Budget and existed nowhere else; a suggestion whose consequences are
   unstated is one the reader has to press to find out about.

   IT ALWAYS DEGRADES THE SAME WAY. No credentials means one muted sentence
   pointing at Settings — not a dead button, and not a missing feature the user
   has no way to discover.
--------------------------------------------------------------------------- */

export function Assist({
  title, promise, connected, action, badges, children, collapsible = false, defaultOpen = false,
}: {
  title: string;
  /**
   * Which model answered, and what it cost.
   *
   * A SLOT RATHER THAN A CONVENTION, because both surfaces that had one were
   * about to lose it: the model badge lived in a hand-rolled card header, and
   * moving to a shared component quietly dropped it from Portfolio review and
   * Next best action. What produced a number and what it cost to produce is
   * exactly the provenance this app refuses to hide.
   */
  badges?: ReactNode;
  /**
   * What pressing it does, and what it does NOT do. Required.
   *
   * This is the sentence that makes an AI control safe to press. It is not a
   * description of the feature — it is the commitment about the user's data.
   */
  promise: string;
  /** Whether a model is configured. False renders the pointer to Settings. */
  connected: boolean;
  /** The single control. Omit when the body carries its own (Transactions has two tools). */
  action?: { label: string; onClick: () => void; pending?: boolean };
  /** Results, or the tools themselves. */
  children?: ReactNode;
  /** For a body that is a toolbox rather than an answer — shut until wanted. */
  collapsible?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = !collapsible || open;

  const head = (
    <>
      <Sparkles className="size-4 shrink-0 text-[var(--brand)]" aria-hidden />
      <span className="text-[13px] font-semibold">{title}</span>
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
    /* `data-slot`, like `page`, `page-hero` and `callout`. The page contract
       says one assist per page and the only way to assert that without
       depending on a title string is to be able to count them. */
    <div data-slot="assist" className="flex flex-col gap-2.5 rounded-xl bg-surface-2 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        {/* The disclosure wraps the TITLE ONLY. `action` is a Button, and a
            button inside a button is invalid HTML that React reports as a
            hydration failure at runtime rather than a type error at build. */}
        {collapsible ? (
          <button
            type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
            className="flex cursor-pointer items-center gap-2.5 text-left"
          >
            {head}
          </button>
        ) : head}

        {badges}

        {action && connected && (
          <div className="ml-auto">
            {/* `outline`, not `secondary`. This card's own background IS
                `surface-2`, which is what `secondary` is built from — the
                button rendered as flat text on Budget, indistinguishable from a
                label. An outline reads as a control against the surface it sits
                on. */}
            <Button size="sm" variant="outline" onClick={action.onClick} disabled={action.pending}>
              {action.pending
                ? <><Loader2 className="size-3.5 animate-spin" /> Thinking…</>
                : action.label}
            </Button>
          </div>
        )}
      </div>

      <p className="text-[11.5px] leading-relaxed text-muted-foreground">
        {connected ? promise : "Connect a model under Settings → Providers to enable this."}
      </p>

      {connected && shown && children}
    </div>
  );
}
