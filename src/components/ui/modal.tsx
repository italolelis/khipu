"use client";
import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   A modal that shows something rather than asks for something.

   `Dialog` is a form: a title, the fields, and exactly two actions. Reading a
   breakdown in one meant a "Save" with nothing to save, so a read-only panel
   gets its own primitive — the same overlay and surface, a close button
   instead of a footer, and room for a layout wider than a form's.

   ESCAPE AND THE BACKDROP CLOSE IT, as every reader expects of a modal; a
   panel that only shows is never harmed by closing. Knows nothing about this
   application, as everything in `ui/` must not.
--------------------------------------------------------------------------- */

export function Modal({ label, title, description, wide = false, onClose, children }: {
  /** For assistive technology, where `title` may be a bare name. */
  label: string;
  title: ReactNode;
  description?: ReactNode;
  /** Room for a multi-column layout rather than a single form column. */
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/50 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal aria-label={label}
        className={cn(
          "flex max-h-[90vh] w-full flex-col gap-5 overflow-y-auto rounded-2xl border border-border bg-popover p-6 shadow-xl",
          wide ? "max-w-4xl" : "max-w-lg",
        )}>
        <div className="flex items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="text-[15px] font-semibold">{title}</h2>
            {description && <p className="text-[12px] text-muted-foreground">{description}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="rounded-md p-1 text-muted-foreground hover:bg-surface-2 hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
