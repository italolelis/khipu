"use client";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   An on/off control that takes effect the moment it is pressed.

   A SWITCH, NOT A CHECKBOX, AND THE DIFFERENCE IS A PROMISE. A checkbox in a form
   says "this will happen when you submit"; a switch says "this has happened". The
   preferences page held its answers until a Save button that sat below a paragraph
   about equity documents, so a reader could flip something, leave, and find it
   unchanged. Where the change applies at once, the control should say so by its
   shape. A form that still submits keeps its checkboxes.

   A `<button role="switch">`, so it is one tab stop, Space and Enter toggle it,
   and a screen reader announces "on"/"off" rather than "checked". The accessible
   name comes from whatever labels it: pass `aria-labelledby` (a row's title) or
   `aria-label`.

   No transition under `prefers-reduced-motion`: the thumb jumps.

   Knows nothing about this application, as everything in `ui/` must not.
--------------------------------------------------------------------------- */

export function Switch({
  checked, onChange, disabled, className, ...aria
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      data-slot="switch"
      data-state={checked ? "on" : "off"}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent",
        "transition-colors motion-reduce:transition-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none",
        "disabled:cursor-not-allowed disabled:opacity-50",
        /* The off track is the muted ink at a third, not `--border`: a white thumb
           on #e2e2dd was all but invisible, and an off switch has to read as one. */
        checked ? "bg-primary" : "bg-muted-foreground/30",
        className,
      )}
      {...aria}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none block size-4 rounded-full bg-background shadow-sm",
          "transition-transform motion-reduce:transition-none",
          checked ? "translate-x-4" : "translate-x-0.5",
        )}
      />
    </button>
  );
}
