"use client";
import { useState, useTransition } from "react";
import { Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { Section } from "@/components/ui/section";
import { useRefresh } from "@/lib/use-refresh";
import { signOutDevice } from "@/app/account/devices/actions";
import type { SignedInDevice } from "@/services/app-sessions";
import { said, SaidLine, type Said } from "./Said";

/* ---------------------------------------------------------------------------
   The devices holding an App Session (ADR-0045), each with Sign out.

   APP SESSIONS ONLY, AND THE CARD SAYS SO. A web session is a cookie Khipu keeps
   no row for (ADR-0040), so a browser cannot be listed here, and a list that
   looked complete would tell a reader nobody else is signed in.

   DRAWN IN EVERY SIGN-IN MODE: a single-user Khipu has no "sign out everywhere",
   so this is the only way to end a device there.

   The rows are `data-record`: their number and names are the reader's data.
--------------------------------------------------------------------------- */

const day = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);

export function SignedInDevices({ devices }: { devices: SignedInDevice[] }) {
  const refresh = useRefresh();
  const [pending, start] = useTransition();
  const [say, setSay] = useState<Said>(null);

  const signOut = (id: string) => start(async () => {
    const r = await signOutDevice(id);
    setSay(said(r));
    if (r.ok) refresh();
  });

  return (
    <Section icon={Smartphone} title="Signed-in devices"
      description="Where you are signed in with the Khipu app. Web browsers are not listed.">
      <div className="flex flex-col gap-2">
        {devices.length === 0 ? (
          <p className="text-[12.5px] text-muted-foreground">No device is signed in with the Khipu app.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {devices.map((d) => (
              <li key={d.id} data-record
                className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-[12.5px] font-medium">{d.deviceName}</span>
                  <span className="text-[11.5px] text-muted-foreground">
                    Signed in <Dt iso={day(d.signedInAt)} /> · last used <Dt iso={day(d.lastUsedAt)} />
                  </span>
                </span>
                <Button size="sm" variant="ghost" className="h-7 shrink-0 text-[12px]" disabled={pending}
                  aria-label={`Sign out ${d.deviceName}`} onClick={() => signOut(d.id)}>
                  Sign out
                </Button>
              </li>
            ))}
          </ul>
        )}
        <SaidLine say={say} />
      </div>
    </Section>
  );
}
