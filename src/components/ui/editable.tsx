"use client";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A value that reads as text until somebody wants to change it.
 *
 * THIRTY CATEGORIES MEANT SIXTY DROPDOWNS. Every row carried a live `<select>`
 * for its Parent and another for its Bucket, and because almost nothing has a
 * parent yet, one whole column was the words "— top level —" repeated down the
 * page. That is a feature's no-op case rendered as its loudest state: the chrome
 * of an editor over a list whose job is to be read.
 *
 * So the value is text, and the control is what a click on it produces. The
 * button is the affordance — it carries the accessible name and the focus ring,
 * so this is reachable by keyboard rather than being a hover trick — and the
 * control replaces it only while it is being used.
 *
 * `—` FOR ABSENT, NOT AN EMPTY CELL. A blank says "nothing here"; an em dash
 * says "no parent", which is an answer.
 */
export function Editable({
  value, label, slot, disabled, render,
}: {
  /** What to show when it is not being edited. Null renders as an em dash. */
  value: string | null;
  label: string;
  slot: string;
  disabled?: boolean;
  /** The control, handed a `done()` to put the text back. */
  render: (done: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);

  if (open) return <>{render(() => setOpen(false))}</>;

  return (
    <button
      type="button" data-slot={slot} disabled={disabled} aria-label={label}
      onClick={() => setOpen(true)}
      className={cn(
        "-mx-1 truncate rounded px-1 py-0.5 text-left",
        "hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        value === null && "text-muted-foreground",
      )}
    >
      {value ?? "—"}
    </button>
  );
}
