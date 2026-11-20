import type { ReactNode } from "react";
import { AlertTriangle, FileQuestion } from "lucide-react";
import { TONE_TEXT } from "@/components/ui/tone";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   What a screen looks like when there is no figure to show.

   THESE ARE NOT PAGES IN THE SENSE THE PAGE CONTRACT MEANS, and the exemption
   is deliberate rather than an oversight. `Page` requires a `Hero`, and it
   requires one because two screens shipped without a figure and read as a
   different app (docs/concepts/design.md § The page contract). An error screen has no figure:
   the read that would have produced it is the thing that failed. `Stub` can lead
   with a record count because the count is true; here nothing is. Inventing a
   number so the shape matches would break the rule the shape exists to serve —
   never show a figure the app cannot defend.

   So the contract is honoured at the level above it instead: one `h1`, the same
   type scale, the same surfaces, and the claim first. What changes is that the
   claim is a sentence rather than a number.

   ONE COMPONENT FOR FOUR BOUNDARIES. Next needs the error boundaries as separate
   files at separate segments — and one of them, `global-error`, renders its own
   `<html>`. Letting each hand-roll its own layout is how the seven-screens
   problem happened the first time, so the layout lives here and the boundaries
   supply only what differs.
--------------------------------------------------------------------------- */

export function Failure({
  kind, title, children, actions, className,
}: {
  kind: "error" | "missing";
  /** The claim, in one line. Read on arrival; it has to say what is true. */
  title: ReactNode;
  /** What the reader can do about it, and what is known about why. */
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const Icon = kind === "error" ? AlertTriangle : FileQuestion;
  return (
    <div
      data-slot="failure"
      className={cn(
        "mx-auto flex w-full max-w-[560px] flex-col items-start gap-4 rounded-xl border",
        "border-dashed border-border bg-surface-2 px-6 py-10 sm:px-8",
        className,
      )}
    >
      <Icon
        className={cn("size-5 shrink-0", kind === "error" ? TONE_TEXT.neg : TONE_TEXT.muted)}
        aria-hidden
      />
      <h1 className="text-[19px] leading-snug font-medium tracking-tight text-balance">{title}</h1>
      <div className="flex flex-col gap-2.5 text-[12.5px] leading-relaxed text-muted-foreground">
        {children}
      </div>
      {actions && <div className="mt-1 flex flex-wrap items-center gap-2.5">{actions}</div>}
    </div>
  );
}

/**
 * The server's own reference for what went wrong.
 *
 * PRODUCTION DOES NOT SEND THE MESSAGE. Next replaces the message of anything
 * thrown in a server component with a generic string before it reaches the
 * browser, precisely so a stack trace or a query cannot leak through an error
 * page — and it substitutes a `digest` that also appears in the server log. So a
 * boundary must not promise to explain itself: in dev it can, in production the
 * honest thing it holds is the digest.
 *
 * Rendering it matters because this app is self-hosted: the person reading the
 * error page is the person with access to the log, which is not true of most
 * apps and is what makes the digest worth surfacing at all.
 */
export function Digest({ digest }: { digest?: string }) {
  if (!digest) return null;
  return (
    <p className="text-[11.5px] text-muted-foreground">
      Reference{" "}
      <code className="rounded border border-border px-1.5 py-0.5 text-[11px]">{digest}</code> — the same
      value is in the server log beside the full error.
    </p>
  );
}
