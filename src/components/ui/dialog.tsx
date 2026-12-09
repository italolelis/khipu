"use client";

import { useEffect, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   A modal with a form in it.

   THE TENTH COPY IS WHERE THIS STOPPED BEING FUNNY. Nine files had hand-rolled
   the same overlay — the same `fixed inset-0 z-50 grid place-items-center`, the
   same `max-w-lg … rounded-2xl border bg-popover p-6 shadow-xl`, the same
   Cancel/Save footer with the same spinner — and they had drifted: two used
   `max-w-xl`, one lost the `border`, one spelled the busy label "Saving..." with
   three dots. AGENTS.md asks *is the thing I am about to write missing a layer?*
   and the answer had been yes for a while.

   IT OWNS THE FOOTER TOO, which is the part that actually drifted. A dialog is
   not just a box: it is a box with a title, an optional error line, and exactly
   two actions in a fixed order. Passing those as props rather than as children
   is what stops the next one growing a third button on the left.

   ESCAPE CLOSES IT. None of the nine handled that, which is the keyboard
   behaviour every reader already expects from a modal — and discarding on Escape
   is no more destructive than the Cancel button beside it.

   Knows nothing about this application, as everything in `ui/` must not.
--------------------------------------------------------------------------- */

/**
 * A form broken into steps, for the dialogs that are too long to meet at once.
 *
 * OPTIONAL, SO TWELVE DIALOGS DID NOT CHANGE. A form of five fields is not
 * improved by being paginated; this is for the one that asks fourteen questions
 * and was described, accurately, as feeling poor.
 *
 * THE STATE STAYS WITH THE FORM, not here. `Dialog` renders the footer and the
 * progress; which step is valid, and what "next" means, is knowledge about the
 * subject and belongs to whoever knows it. This component knows nothing about
 * this application, as everything in `ui/` must not.
 */
export type DialogSteps = {
  /** One title per step, in order. Shown as progress, not as a menu. */
  titles: string[];
  /** Zero-based. The last one shows the submit action instead of "next". */
  current: number;
  onBack: () => void;
  onNext: () => void;
  /** False greys "next" — the step is not answered yet. */
  canAdvance: boolean;
};

export function Dialog({
  label, title, description, error, busy = false, submitLabel, onCancel, onSubmit,
  submitDisabled = false, steps, tone = "default", busyLabel = "Saving…", children,
}: {
  /** For assistive technology, where `title` may be a bare name. */
  label: string;
  title: ReactNode;
  /** One line saying what this does, or what it will not do. */
  description?: ReactNode;
  /** The refusal, in the words the server used. Rendered above the actions. */
  error?: string | null;
  busy?: boolean;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: () => void;
  submitDisabled?: boolean;
  /** Break the form into steps. Omit for the ordinary one-shot dialog. */
  steps?: DialogSteps;
  /**
   * `destructive` for a dialog whose action cannot be undone: the submit button
   * takes the danger colour, so the one press that loses data never looks like
   * the one that saves it.
   */
  tone?: "default" | "destructive";
  /** What the submit button says while it runs. "Saving…" on a delete is a lie. */
  busyLabel?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal
        aria-label={label}
        className="flex max-h-[90vh] w-full max-w-lg flex-col gap-5 overflow-y-auto rounded-2xl border border-border bg-popover p-6 shadow-xl"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {description && <p className="text-[12px] text-muted-foreground">{description}</p>}
        </div>

        {steps && (
          /* PROGRESS, NOT A MENU. The segments are not buttons: jumping to step
             three from step one lands the reader in questions that depend on
             answers they have not given. What it is for is knowing how much is
             left, which is the thing a long form never tells you. */
          <div className="flex flex-col gap-1.5" data-slot="dialog-steps">
            <div className="flex gap-1" aria-hidden>
              {steps.titles.map((t, i) => (
                <span
                  key={t}
                  className={cn(
                    "h-0.5 flex-1 rounded-full",
                    i <= steps.current ? "bg-[var(--brand)]" : "bg-border",
                  )}
                />
              ))}
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              Step {steps.current + 1} of {steps.titles.length} ·{" "}
              <span className="text-foreground">{steps.titles[steps.current]}</span>
            </p>
          </div>
        )}

        {children}

        {error && <p className="text-[12.5px] text-destructive">{error}</p>}

        <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
          {/* BACK IS WHERE CANCEL WAS, on every step but the first. A reader four
              questions in wants the previous question far more often than they
              want to throw the lot away, and putting both in the same corner
              makes losing the form a slip. */}
          {steps && steps.current > 0 ? (
            <Button variant="ghost" size="sm" onClick={steps.onBack} disabled={busy}>
              Back
            </Button>
          ) : (
            <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>Cancel</Button>
          )}

          {steps && steps.current < steps.titles.length - 1 ? (
            <Button size="sm" onClick={steps.onNext} disabled={busy || !steps.canAdvance}>
              {/* THE NEXT STEP BY NAME. "Next" says how far; "Next: vesting" says
                  what is coming, which is what stops a long form feeling like an
                  interrogation of unknown length. */}
              Next: {steps.titles[steps.current + 1]!.toLowerCase()}
            </Button>
          ) : (
            <Button size="sm" variant={tone === "destructive" ? "destructive" : "default"}
              onClick={onSubmit} disabled={busy || submitDisabled}>
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              {busy ? busyLabel : submitLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
