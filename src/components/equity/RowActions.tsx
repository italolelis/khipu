import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Edit and remove, for a row in either table.
 *
 * ONE COMPONENT BECAUSE THERE WERE TWO AND THEY WERE THE SAME FIFTEEN LINES.
 * Both tables end in the same pair of controls, and a copy drifts — the ghost
 * button on one and a plain link on the other is how a page ends up with two
 * visual languages for one idea. The accessible name is the caller's, because
 * only the caller knows whether this row is a grant or a company.
 */
export function RowActions({ describe, disabled, onEdit, onRemove }: {
  /** What the remove button removes, for the screen reader — "the VSOP grant from Acme". */
  describe: string;
  disabled: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <span className="flex items-center justify-end gap-1.5">
      <Button variant="ghost" size="xs" disabled={disabled} onClick={onEdit}>Edit</Button>
      <button
        type="button"
        aria-label={`Remove ${describe}`}
        disabled={disabled}
        onClick={onRemove}
        className="text-muted-foreground hover:text-destructive disabled:opacity-55"
      >
        <Trash2 className="size-3.5" />
      </button>
    </span>
  );
}
