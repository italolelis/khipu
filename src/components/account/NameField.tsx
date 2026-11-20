"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";

/* ---------------------------------------------------------------------------
   The display name and its Save, for both Profile sections.

   SHARED BECAUSE THE NAME IS KHIPU'S UNDER EITHER PROVIDER. Under Auth0 it is
   also pushed to the tenant; under OIDC (ADR-0018) only the local row changes,
   because the provider's name claim is read once, at the first sign-in. The
   section around it decides whether it may be edited and what a save said.
--------------------------------------------------------------------------- */

export const field = "w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-55";

export function NameField({ initial, disabled, onSave }: {
  initial: string | null;
  disabled: boolean;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(initial ?? "");
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[11.5px] font-medium text-muted-foreground">Display name</span>
      <div className="flex flex-wrap gap-2">
        <input
          value={name} onChange={(e) => setName(e.target.value)} disabled={disabled}
          className={`${field} max-w-xs`} placeholder="Not set" autoComplete="name"
        />
        <Button
          size="sm" variant="secondary"
          disabled={disabled || name.trim() === (initial ?? "")}
          onClick={() => onSave(name)}
        >Save</Button>
      </div>
    </label>
  );
}
