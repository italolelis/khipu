"use client";
import { useState, useTransition } from "react";
import { saveProfileAction } from "@/app/profile/actions";
import type { CardPatch } from "@/lib/profile-cards";
import { useRefresh } from "@/lib/use-refresh";

/* ---------------------------------------------------------------------------
   The one way a card on Your situation saves, and the input style they share (khipu-private#436).
   Apart from `profile-card.tsx` only because a file that exports a hook beside its
   components cannot be hot-reloaded as one.

   PAIRED WITH `useRefresh()`, NOT `revalidatePath` (AGENTS.md § Performance, rule 3).
--------------------------------------------------------------------------- */

export const fieldClass =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] " +
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

export function useCardSave() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const refresh = useRefresh();
  const save = (built: CardPatch) => {
    if (!built.ok) { setMsg({ ok: false, text: built.message }); return; }
    start(async () => {
      const r = await saveProfileAction(built.patch);
      setMsg({ ok: r.ok, text: r.message });
      if (r.ok) refresh();
    });
  };
  return { pending, msg, save };
}

