"use client";
import { useState, useTransition } from "react";
import { Loader2, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { signOutEverywhere } from "@/app/account/actions";
import { said, SaidLine, type Said } from "./Said";

/* ---------------------------------------------------------------------------
   Sign out everywhere (ADR-0040): every session and every token, this one included.

   WHAT IT DOES IS SAID BEFORE IT IS PRESSED, because it reaches past this browser:
   other devices, the agents holding a token. On success this browser goes straight
   to sign-out, which clears its own cookie; leaving the reader on a page whose
   session the server has already ended would sign them out at their next click
   with no word of why.
--------------------------------------------------------------------------- */

export function SignOutEverywhere() {
  const [pending, start] = useTransition();
  const [say, setSay] = useState<Said>(null);

  const press = () => start(async () => {
    const r = await signOutEverywhere();
    if (r.ok) window.location.assign("/auth/logout");
    else setSay(said(r));
  });

  return (
    <Section icon={LogOut} title="Sign out everywhere"
      description="Ends every session on every device, this one too, and revokes every access token. Sign in again to carry on.">
      <div className="flex flex-col gap-2">
        <Button size="sm" variant="secondary" className="w-fit" disabled={pending} onClick={press}>
          {pending ? <><Loader2 className="size-3.5 animate-spin" /> Signing out…</> : "Sign out everywhere"}
        </Button>
        <SaidLine say={say} />
      </div>
    </Section>
  );
}
