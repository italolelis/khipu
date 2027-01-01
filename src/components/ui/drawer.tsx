"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   A panel that slides in from the side over the list it was opened from.

   WHY NOT `Modal`: a drawer is for correcting one row WITHOUT LEAVING THE LIST,
   so it hugs the edge instead of covering the middle, and it keeps the list
   visible behind a scrim. The behaviour is the same modal contract, written once
   here because the keyboard half is the part that gets skipped:

     - focus moves INTO the panel on open and is RETURNED to what opened it on close;
     - Tab and Shift+Tab are TRAPPED inside, wrapping at both ends;
     - Escape closes it, and so does a click on the scrim.

   Knows nothing about this application, as everything in `ui/` must not.
--------------------------------------------------------------------------- */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Drawer({ label, title, description, onClose, children, className }: {
  /** For assistive technology, where `title` may be a bare name. */
  label: string;
  title: ReactNode;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const node = panel.current;
    /* Focus the panel itself, not the first control: a screen reader announces the
       dialog's name first, and a first control that is a destructive button would
       be one stray Enter away. */
    node?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onCloseRef.current(); return; }
      if (e.key !== "Tab" || !node) return;
      const items = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) { e.preventDefault(); node.focus(); return; }
      const first = items[0]!, last = items[items.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === node)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
      else if (!node.contains(active)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 bg-black/45"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} data-slot="drawer"
        className={cn(
          "absolute inset-y-0 right-0 flex w-full max-w-md flex-col gap-5 overflow-y-auto border-l border-border bg-popover p-6 shadow-xl focus:outline-none",
          className,
        )}
      >
        <div className="flex items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="text-xl font-semibold">{title}</h2>
            {description && <p className="text-base text-pretty text-muted-foreground">{description}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="-mt-2 -mr-2 grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
