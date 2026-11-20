"use client";
import { useState, useTransition } from "react";
import { AlertTriangle, CheckCircle2, UserRound } from "lucide-react";
import { changeName } from "@/app/account/actions";
import { Badge } from "@/components/ui/badge";
import { Callout, Section } from "@/components/ui/section";
import type { ProviderProfile } from "@/lib/auth/current";
import type { AccountOverview } from "@/services/account";
import { NameField } from "./NameField";
import { said, SaidLine, type Said } from "./Said";

/* ---------------------------------------------------------------------------
   Profile, when an OIDC provider signs readers in (ADR-0018).

   A SEPARATE COMPONENT, NOT A MODE OF `Profile`. As a flag on `Profile` it was
   the same test on almost every line of that file; here `Profile` stays the
   Auth0 and single-user component it was, and the two share only the name.

   WHAT IS WHOSE. The provider owns the email and every credential, so the email
   is shown, not offered (khipu-private#394 user story 22 — never a control that cannot work),
   and it is the SESSION'S email, the provider's current claim: the local copy is
   written at the first sign-in and never refreshed. The display name is Khipu's,
   as under Auth0: the provider's name is read once, and `changeName` writes the
   local row when there is no Auth0 subject, so it stays editable here.

   NOTHING FROM AUTH0'S MANAGEMENT API. `AccountOverview`'s verification flag and
   last sign-in come only from there, and are always empty under OIDC, so the
   badge reads the session instead and there is no "last signed in" line.

   THE PROVIDER IS NAMED, unlike in Auth0 mode. There, who keeps the credentials is
   not the reader's business (the owner, 2026-10-12). Here it is an identity
   provider the reader already uses, and the only place they can change these
   details, so the Callout — the house's read-only state, as in `Profile` — links to it.
--------------------------------------------------------------------------- */

export function ManagedProfile({ account, providerUrl, provider, notice = null }: {
  account: AccountOverview;
  /** Where the reader manages their sign-in: the provider's site, `signInProvider().home`. */
  providerUrl: string;
  /** The signed-in session's claims, which are the provider's current word on them. */
  provider: ProviderProfile;
  /** Said on arrival, as in `Profile`: the return from signing in again (khipu-private#327), checked true by the page. */
  notice?: string | null;
}) {
  const [pending, start] = useTransition();
  const [say, setSay] = useState<Said>(notice ? { ok: true, text: notice } : null);

  return (
    <Section icon={UserRound} title="Profile">
      <Callout>
        <a href={providerUrl} className="underline underline-offset-2">Managed by your sign-in provider</a>.
        Change your email, password or passkeys there.
      </Callout>

      <NameField
        initial={account.name} disabled={pending}
        onSave={(name) => start(async () => setSay(said(await changeName(name))))}
      />

      <div className="flex flex-col gap-1.5">
        <span className="flex items-center gap-2 text-[11.5px] font-medium text-muted-foreground">
          Email
          {provider.emailVerified
            ? <Badge variant="secondary"><CheckCircle2 className="mr-1 size-3" />confirmed</Badge>
            : <Badge variant="outline"><AlertTriangle className="mr-1 size-3" />not confirmed</Badge>}
        </span>
        <p className="text-[13px]">{provider.email || "Not set"}</p>
      </div>

      <SaidLine say={say} />
    </Section>
  );
}
