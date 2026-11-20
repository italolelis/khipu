"use client";
import type { TakeHomeInference } from "@/lib/categories";
import { Button } from "@/components/ui/button";
/* ALIASED: `Info` is also lucide's glyph in `AboutYouCard`. The disclosure and the icon
   it happens to draw are not the same thing, and importing both under one name is how
   one becomes the other. */
import { Info as InfoDisclosure } from "@/components/ui/info";
import { INLINE_HINT_CHARS } from "@/components/ui/field";
import { numberFromInput } from "@/lib/profile-cards";
import type { Profile } from "@/lib/profile";
import type { Jurisdiction } from "@/lib/tax/types";
import { fieldClass } from "./profile-card-save";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   What the three Financial profile cards share (khipu-private#436): the input style, a numeric
   row, a field's hint, and the one way a card saves.

   THE SAVE IS PER CARD, AND THAT IS THE POINT OF THE FILE. A card builds a patch of
   its own members (`lib/profile-cards.ts`), a refused value stops that card and says
   so beside its own Save, and no other card is told. The form that preceded this had
   one Save, under which an invalid threshold blocked saving an income (ADR-0033).

   PAIRED WITH `useRefresh()`, NOT `revalidatePath` (AGENTS.md § Performance, rule 3):
   every route is `force-dynamic`, so a revalidation in the action only makes the
   action's reply wait for a full re-render. The refresh is what brings the saved
   values back to the summary above the form.
--------------------------------------------------------------------------- */

/** What every card is handed. `defaultOpen` is for a test or a deep link; the cards ship shut. */
export type CardProps = {
  profile: Profile;
  jurisdictions: Array<{ code: string; name: string }>;
  /** Field definitions per jurisdiction, so switching country needs no round trip. */
  fieldsByCode: Record<string, Jurisdiction["fields"]>;
  defaultOpen?: boolean;
  /** About you's take-home inference (khipu-private#438); absent where a caller has none to give. */
  inferredTakeHome?: TakeHomeInference;
};

/** A card's Save and what came of it. */
export function SaveRow({ pending, msg, onSave }: {
  pending: boolean; msg: { ok: boolean; text: string } | null; onSave: () => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <Button type="button" size="sm" disabled={pending} onClick={onSave}>
        {pending ? "Saving…" : "Save"}
      </Button>
      {msg && (
        <span role="status" className={`text-[12.5px] ${msg.ok ? "text-[var(--pos)]" : "text-[var(--neg)]"}`}>
          {msg.text}
        </span>
      )}
    </div>
  );
}

export function Num({
  label, value, onChange, step = 1, help,
}: { label: string; value: number; onChange: (v: number) => void; step?: number; help?: string }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[11.5px] font-medium text-muted-foreground">{label}</span>
      <input
        type="number" step={step} value={Number.isFinite(value) ? value : ""} className={fieldClass}
        onChange={(e) => onChange(numberFromInput(e.target.value))}
      />
      <FieldHint hint={help} label={label} />
    </label>
  );
}

/**
 * A field's explanation: inline when it is a caption, behind the icon when it is
 * a paragraph.
 *
 * `Field` DOES THIS AND THESE CONTROLS CANNOT TAKE `Field`. The jurisdiction
 * fields are a checkbox whose label wraps its own input and a select beside a
 * `NumberInput`; `Num` is a numeric row. All three drew `help` inline at any
 * length, so the reading carried 54 words of German tax explanation above the
 * fold while every `Field` in the app put the same length one press away. The
 * rule is `INLINE_HINT_CHARS`, imported rather than repeated.
 *
 * NOTHING IS HIDDEN FROM A SCREEN READER. `Info` keeps the text in the DOM and
 * the control points at it. This is quieter, not shorter.
 */
export function FieldHint({ hint, label, block }: { hint?: string; label: string; block?: boolean }) {
  if (!hint) return null;
  if (hint.length <= INLINE_HINT_CHARS) {
    return (
      <span className={cn("text-[11px] leading-relaxed text-muted-foreground", block && "block")}>
        {hint}
      </span>
    );
  }
  /* `block` on the checkbox branch, because there the hint sits under a label that is
     itself inline beside its input: an icon on the same line as the label reads as
     part of the label's text. */
  return (
    <span className={block ? "block" : undefined}>
      <InfoDisclosure label={label.toLowerCase()}>{hint}</InfoDisclosure>
    </span>
  );
}
