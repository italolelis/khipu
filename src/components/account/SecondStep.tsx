"use client";
import { useState, useTransition } from "react";
import {
  Fingerprint, HelpCircle, KeyRound, LifeBuoy, Loader2, Mail, ShieldAlert, ShieldCheck, Smartphone, Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { removeTwoFactor, startTwoFactorEnrolment } from "@/app/account/actions";
import type { AccountOverview } from "@/services/account";
import { said, SaidLine, type Said } from "./Said";

/* ---------------------------------------------------------------------------
   The second step: what is asked after a password sign-in.

   CAPTIONED WITH WHAT IT GUARDS. The tenant asks for it after a password sign-in
   (`lib/auth/tenant/desired.ts`), and "two-factor" on its own asked everyone to set
   it up, password or not. The caption is worded to stay true whether or not other
   sign-ins are also asked, which is an open question in
   docs/research/account-page-proposal.md.

   IT MAY ONLY SAY WHAT IT READ (khipu-private#323). An empty list and a list that could not be
   read used to be the same "not set up", which told someone with an authenticator
   app and two passkeys that they had none. Unread is "unknown", with its reason,
   whatever `canEdit` is.

   ENROLMENT IS A REDIRECT to the sign-in service's own screens: they own the QR
   code, the security-key ceremony and the one-time recovery code, all of which
   move with the spec.
--------------------------------------------------------------------------- */

/** Plain names for the kinds of second step. A provider's product name is never one. */
const LABELS: Record<string, { label: string; icon: typeof KeyRound }> = {
  "totp": { label: "Authenticator app", icon: Smartphone },
  "otp": { label: "Authenticator app", icon: Smartphone },
  "webauthn-platform": { label: "Screen lock on this device", icon: Fingerprint },
  "webauthn-roaming": { label: "Security key", icon: Fingerprint },
  "recovery-code": { label: "Recovery code", icon: LifeBuoy },
  "guardian": { label: "Phone app", icon: Smartphone },
  "push": { label: "Phone app", icon: Smartphone },
  "phone": { label: "Phone", icon: Smartphone },
  "email": { label: "Email code", icon: Mail },
};
const labelOf = (type: string) => LABELS[type] ?? { label: "Another second step", icon: KeyRound };

type State = { state: "on" } | { state: "off" } | { state: "unknown"; why: string };

function stateOf(account: AccountOverview, real: number): State {
  if (account.factorsReadable) return real > 0 ? { state: "on" } : { state: "off" };
  if (!account.canEdit) {
    return {
      state: "unknown",
      why: "This Khipu cannot see which second steps you have, because it is not connected to the service that keeps them.",
    };
  }
  return { state: "unknown", why: "We could not read your second steps just now. Try again in a moment." };
}

export function SecondStep({ account }: { account: AccountOverview }) {
  const [pending, start] = useTransition();
  const [say, setSay] = useState<Said>(null);
  const real = account.factors.filter((f) => f.type !== "recovery-code");
  const status = stateOf(account, real.length);

  const enrol = () => start(async () => {
    const r = await startTwoFactorEnrolment();
    // The enrolment link is one-time and short-lived, so go straight there rather
    // than rendering a link somebody might open tomorrow.
    if (r.ok) window.location.href = r.url;
    else setSay(said(r));
  });

  const remove = (id: string) => start(async () => {
    const r = await removeTwoFactor(id);
    setSay(said(r));
  });

  return (
    <div className="flex flex-col gap-2.5 border-t border-border pt-4" data-slot="second-step">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[12.5px] font-medium">Second step</h3>
        {status.state === "on" && <Badge variant="secondary"><ShieldCheck className="mr-1 size-3" />on</Badge>}
        {status.state === "off" && <Badge variant="outline"><ShieldAlert className="mr-1 size-3" />not set up</Badge>}
        {status.state === "unknown" && <Badge variant="outline"><HelpCircle className="mr-1 size-3" />unknown</Badge>}
      </div>
      <p className="text-[11.5px] text-muted-foreground">Asked after you sign in with your password.</p>

      {status.state === "unknown" && <p className="text-[11.5px] text-muted-foreground">{status.why}</p>}

      {account.factors.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {account.factors.map((f) => {
            const { label, icon: Icon } = labelOf(f.type);
            return (
              <li key={f.id} data-record
                className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
                <span className="flex min-w-0 items-center gap-2 text-[12.5px]">
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{f.name ?? label}</span>
                  {f.lastUsedAt && (
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      last used <Dt iso={f.lastUsedAt.slice(0, 10)} />
                    </span>
                  )}
                </span>
                <Button
                  variant="ghost" size="icon" disabled={pending || !account.canEdit}
                  aria-label={`Remove ${label}`} onClick={() => remove(f.id)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <Button
        size="sm" variant="secondary" className="w-fit"
        disabled={!account.canEdit || pending} onClick={enrol}
      >
        {pending
          ? <><Loader2 className="size-3.5 animate-spin" /> Opening…</>
          : status.state === "off" ? "Set up a second step" : "Add another"}
      </Button>

      {/* Only the warning about THIS person's setup. A general paragraph on why not
          SMS was cut (466c7af): the tenant offers no SMS, so it argued against an
          option nobody is shown. */}
      {status.state === "on" && real.length === 1 && (
        <span className="text-[11.5px] text-muted-foreground">
          With only one, a lost phone leaves the recovery code as your only way back in. Add another.
        </span>
      )}

      <SaidLine say={say} />
    </div>
  );
}
