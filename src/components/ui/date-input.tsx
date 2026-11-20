import { cn } from "@/lib/utils";
import { inputClass } from "./field";

/* ---------------------------------------------------------------------------
   A date, entered.

   TWENTY-FOUR RAW `<input type="date">` IN TWELVE FILES, each pasting
   `inputClass` and each free to drift — which is the shape this design system
   exists to stop, and dates had simply never been noticed as a molecule. One
   place now decides how a date looks and behaves.

   THE NATIVE CONTROL, DELIBERATELY, AND THIS IS THE INTERESTING DECISION. It
   would be easy to read "the picker looks out of place" as "write our own
   picker", and that is a trap: a hand-built calendar has to re-implement the
   keyboard model, the locale's week start, the numeric fallback for people who
   type faster than they point, and the screen-reader semantics — all of which
   the browser already ships and gets right in every locale. The problem was
   never that it is native. It is that nothing told the browser to draw it in
   this app's colours.

   `color-scheme` DOES THAT, and the app already sets it on `html`. What it did
   not do is claim the space around the control: the indicator sat in whatever
   the user agent chose, the placeholder read `dd.mm.yyyy` in a font nothing else
   here uses, and the field looked foreign next to the ones beside it. Styling the
   indicator and giving the control the same shape as every other input is the
   whole fix, and it keeps a picker that works on a phone, with a keyboard, and in
   a language nobody here anticipated.

   Knows nothing about this application, as everything in `ui/` must not.
--------------------------------------------------------------------------- */

export function DateInput({ className, ...props }:
  Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">) {
  return (
    <input
      type="date"
      data-slot="date-input"
      /* `[&::-webkit-calendar-picker-indicator]` — the calendar glyph is a
         user-agent shadow element and the only way to reach it is this selector.
         Left alone it renders in the platform's own grey, which against a dark
         surface is the one part of the control that looks pasted on. */
      className={cn(
        inputClass,
        "[&::-webkit-calendar-picker-indicator]:cursor-pointer",
        "[&::-webkit-calendar-picker-indicator]:opacity-55",
        "[&::-webkit-calendar-picker-indicator]:hover:opacity-100",
        /* NO RULE FOR THE EMPTY STATE, THOUGH ONE WAS WRITTEN AND REMOVED.
           `:not(:valid)` was meant to grey the `dd.mm.yyyy` mask on an unfilled
           date, and it does nothing: an empty date input with no `required` is
           VALID, so the selector never matched. There is no reliable CSS for
           "this date input is empty" — the mask is a shadow element the browser
           styles itself. A rule that matches nothing beside a comment saying what
           it does is worse than no rule, so it is gone rather than left looking
           load-bearing. */
        className,
      )}
      {...props}
    />
  );
}
