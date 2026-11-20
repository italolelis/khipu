import type { ReactNode } from "react";
import { Info } from "./info";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   A labelled form control.

   THE MOLECULE THAT WENT MISSING. Four files had already written their own
   `field` class string and two had written their own `Field` wrapper, and they
   had drifted: one focuses with `focus:border-[var(--brand)]`, another with
   `focus-visible:ring-2`, and the padding differs by a step. "If what you need
   is nearly it, extend the primitive rather than forking a copy — a second
   implementation drifts within two commits."

   This is the shared shape for new work. It deliberately does NOT rewrite the
   older copies: they are load-bearing on screens this change does not touch, and
   converting them belongs in its own commit where it can be looked at.

   Knows nothing about this application, as everything in `ui/` must not.
--------------------------------------------------------------------------- */

/** The control itself. Compose it — `${inputClass} text-right tnum` for money. */
export const inputClass =
  "w-full rounded-lg border border-border bg-background px-2.5 py-2 text-[13px] " +
  "focus:border-[var(--brand)] focus:outline-none disabled:opacity-55";

/* ---------------------------------------------------------------------------
   A HINT IS EITHER A CAPTION OR A PARAGRAPH, AND ONLY ONE OF THEM NEEDS HIDING.

   THE FIRST VERSION PUT ALL OF THEM BEHIND THE ICON, and that was an
   overcorrection: nine icons down one dialog is its own kind of noise, and
   "Zero where the plan has no cliff." costs nothing to read and everything to go
   looking for. The owner, immediately: "the info icon needs to be used when the
   text has to be big, otherwise might just be too much".

   SO THE LENGTH DECIDES, AND THE NUMBER IS MEASURED RATHER THAN CHOSEN. Across
   the 49 hints in the app the median is 46 characters and the upper quartile is
   64 — which is roughly where one line at this size in a two-column dialog runs
   out. Below it a hint is a caption sitting quietly under its control; above it
   the hint wraps into a paragraph, and thirteen paragraphs stacked down one
   dialog is what buried the controls in the first place.

   Nothing is deleted either way, and no call site changed: the prop is the same
   string it always was.

   THAT IS WHAT THE PRIMITIVE IS FOR. "If what you need is nearly it, extend the
   primitive rather than forking a copy." Forty dialogs did not need editing
   because none of them had written their own hint — and the same is true of this
   correction, which is one comparison in one file.

   THE ICON SITS OUTSIDE THE `<label>`, WHICH IS WHY THE WRAPPER IS RELATIVE. A
   `<button>` inside a `<label>` is a control inside a control — invalid, and
   pressing it fires the label's own behaviour as well, so opening a hint would
   focus the input underneath it. Moving it out keeps the label wrapping its
   control, which is what makes clicking the words focus the field; the icon is
   pinned to the top-right corner instead, and the revealed text stays in normal
   flow so it can never be clipped by the dialog's scroll.
--------------------------------------------------------------------------- */

/**
 * How long a hint may be before it goes behind the icon.
 *
 * THE UPPER QUARTILE OF THE HINTS THIS APP ACTUALLY HAS, and roughly one line at
 * `text-[11px]` in a half-width dialog column. Re-measure rather than nudge it:
 *
 *     grep -rho 'hint="[^"]*"' src | sed 's/hint="//;s/"$//' | awk '{print length}' | sort -n
 */
/**
 * Where a hint stops being a caption and becomes an explanation.
 *
 * EXPORTED, BECAUSE `Field` IS NOT THE ONLY PLACE A HINT IS DRAWN. The
 * jurisdiction fields in `ProfileForm` are built by hand — a checkbox whose label
 * wraps its own input, and a select beside a `NumberInput` — so they cannot take
 * `Field`, and they were rendering 100-character explanations inline while every
 * `Field` in the app put the same length behind an icon. Two renderers with one
 * rule between them, and the second had never heard of it: that is the drift
 * `design-system.test.ts` exists to catch, so the number is shared rather than
 * copied.
 */
export const INLINE_HINT_CHARS = 64;

export function Field({ label, hint, optional, children, className }: {
  label: string;
  /**
   * Say so, because a form that does not is a form of guesses.
   *
   * THE OPTIONAL ONES ARE MARKED, NOT THE REQUIRED ONES, which is the way round
   * the reference the owner liked does it — "Grant name (optional)". It answers
   * the question actually being asked, which is "can I skip this?", rather than
   * making the reader infer it from the absence of a mark. And it fails in the
   * safer direction: an unmarked optional field is one somebody fills in
   * needlessly, where an unmarked required field is one they skip and then meet
   * a refusal for.
   */
  optional?: boolean;
  /**
   * The reason rather than the rule, revealed by the icon beside the label.
   *
   * STILL A STRING, AND STILL WORTH WRITING. It is not hidden from a screen
   * reader — `Info` keeps it in the DOM and the control points at it — only from
   * a reader who has already understood this field.
   */
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  const inline = hint !== undefined && hint.length <= INLINE_HINT_CHARS;

  return (
    <div className={cn("relative flex min-w-0 flex-col gap-1.5", className)}>
      <label className="flex min-w-0 flex-col gap-1.5">
        {/* PADDED RIGHT only where an icon is coming, so a short-hint field does
            not carry a gutter for something that is not there. */}
        <span
          className={cn("text-[11.5px] font-medium text-muted-foreground", !inline && hint && "pr-5")}
        >
          {label}
          {optional && (
            /* NOT AN ASTERISK, AND NOT A COLOUR. A red star has to be learnt and
               says nothing on its own; the word is the word. Quieter than the
               label, because it is a qualification of it rather than part of the
               name of the field. */
            <span className="ml-1.5 font-normal opacity-70">optional</span>
          )}
        </span>
        {children}
      </label>
      {hint && (inline
        ? <span className="text-[11px] leading-snug text-muted-foreground">{hint}</span>
        : <Info label={label.toLowerCase()} className="absolute right-0 top-0">{hint}</Info>
      )}
    </div>
  );
}
