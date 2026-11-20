"use client";
import { useState, useTransition } from "react";
import { AlertTriangle, CheckCircle2, UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { Callout, Section } from "@/components/ui/section";
import { changeEmail, changeName } from "@/app/account/actions";
import type { AccountOverview } from "@/services/account";
import { field, NameField } from "./NameField";
import { said, SaidLine, type Said } from "./Said";

/* ---------------------------------------------------------------------------
   Profile: who you are to Khipu — a display name and an email.

   THE EMAIL IS HERE, BESIDE THE NAME, because that is where a person looks for
   "change my email" (Google files it under personal info; the owner chose this
   over Apple's "Sign-In & Security", docs/research/account-page-proposal.md). It is also
   where sign-in codes and reset links go, and the caption says so, so nobody is
   surprised that changing it changes how they get in.

   TWO OPERATIONS, NOT ONE SAVE BUTTON. A name is a label and changes at once; an
   email is a credential and does not take effect until the new address is
   confirmed. One "save" would imply they weigh the same.

   NO PROVIDER IN THE COPY. Who holds the credentials is not the reader's business
   (the owner, 2026-10-12): a section that cannot be edited says so in plain words,
   and what whoever runs the instance needs to fix it is in the server log and
   `docs/self-hosting/deploy.md`, not on this screen.
--------------------------------------------------------------------------- */

export function Profile({
  account, notice = null,
}: {
  account: AccountOverview;
  /** Said on arrival: today only the return from signing in again (khipu-private#327), which the page has checked is true. */
  notice?: string | null;
}) {
  const [pending, start] = useTransition();
  const [say, setSay] = useState<Said>(notice ? { ok: true, text: notice } : null);
  const [email, setEmail] = useState(account.email ?? "");
  const disabled = !account.canEdit || pending;

  const run = (fn: () => Promise<{ ok: boolean; message: string; reauth?: boolean }>) =>
    start(async () => setSay(said(await fn())));

  return (
    <Section icon={UserRound} title="Profile">
      {!account.authEnabled && (
        <Callout>This Khipu has no sign-in set up, so there is nothing to change here.</Callout>
      )}

      {account.authEnabled && !account.canEdit && (
        <Callout title="Your name and email cannot be changed here right now.">
          {account.problem ??
            "This Khipu is not connected to the service that keeps your sign-in details, so they are read-only until whoever runs it connects it."}
        </Callout>
      )}

      <NameField initial={account.name} disabled={disabled} onSave={(name) => run(() => changeName(name))} />

      <label className="flex flex-col gap-1.5">
        <span className="flex items-center gap-2 text-[11.5px] font-medium text-muted-foreground">
          Email
          {account.emailVerified === true && (
            <Badge variant="secondary"><CheckCircle2 className="mr-1 size-3" />confirmed</Badge>
          )}
          {account.emailVerified === false && (
            <Badge variant="outline"><AlertTriangle className="mr-1 size-3" />not confirmed</Badge>
          )}
        </span>
        <div className="flex flex-wrap gap-2">
          <input
            type="email" value={email} onChange={(e) => setEmail(e.target.value)}
            disabled={disabled} className={`${field} max-w-xs`} autoComplete="email"
          />
          <Button
            size="sm" variant="secondary"
            disabled={disabled || email.trim().toLowerCase() === (account.email ?? "")}
            onClick={() => run(() => changeEmail(email))}
          >Change</Button>
        </div>
        {/* Only where there IS sign-in: without it there are no codes and no links,
            and the notice above already says there is nothing to change. */}
        {account.authEnabled && (
          <span className="text-[11.5px] text-muted-foreground">
            Where your sign-in codes and reset links go. A new address takes over only after you
            click the link we send to it.
          </span>
        )}
      </label>

      {account.lastLogin && (
        <p className="text-[11.5px] text-muted-foreground">
          Last signed in <Dt iso={account.lastLogin.slice(0, 10)} />
        </p>
      )}

      <SaidLine say={say} />
    </Section>
  );
}
