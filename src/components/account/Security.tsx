"use client";
import { ShieldCheck } from "lucide-react";
import { Callout, Section } from "@/components/ui/section";
import { SecondStep } from "@/components/account/SecondStep";
import { SignInMethods } from "@/components/account/SignInMethods";
import type { AccountOverview } from "@/services/account";
import type { SecurityStatus } from "@/services/security-status";
import type { SignInMethods as Methods } from "@/services/sign-in-methods";

/* ---------------------------------------------------------------------------
   Sign-in & security: one section for everything that decides who gets in.

   IT REPLACES TWO CARDS that split one idea — "Sign-in details" carried the
   password and two-factor, "Sign-in methods" the passkeys, Google and the password
   again. Google ("Security & sign-in"), Apple ("Sign-In & Security") and GitHub
   ("Password and authentication") each file all of it in one place
   (docs/research/account-page-research.md § 2, § 3).

   IT OPENS WITH WHAT THE PARTS ADD UP TO, in one sentence computed by
   `securityStatus` from what was read. The lists below are the evidence for it.

   A CLIENT COMPONENT, AND IT HAS TO BE. It hands `Section` an icon, which is a
   function, and a server component cannot pass a function to a client one: Next
   refuses at render, so the first version broke /account for every signed-in
   reader. No unit test could see it (they render outside the server/client
   boundary) and the browser suite runs without sign-in, where this section is not
   drawn at all. Found by looking; `account-page.test.tsx` now pins the directive.

   THE SECOND STEP IS SHOWN ONLY WHERE IT MEANS SOMETHING, and `securityStatus`
   decides where (`showSecondStep`), next to the sentence that reports on it, so
   the two cannot disagree.
--------------------------------------------------------------------------- */

/* The status is a callout in the tone of what it says; "unknown" is a plain note. */
const VARIANT = { pos: "pos", warn: "warn", unknown: "info" } as const;

export function Security({
  account, methods, status, notice = null,
}: {
  account: AccountOverview;
  methods: Methods;
  status: SecurityStatus;
  /** What the page was told when the browser came back from Google. */
  notice?: string | null;
}) {
  return (
    <Section icon={ShieldCheck} title="Sign-in & security">
      <div data-slot="security-status" data-tone={status.tone} className="mb-1">
        <Callout variant={VARIANT[status.tone]}>{status.text}</Callout>
      </div>
      <SignInMethods data={methods} notice={notice} />
      {status.showSecondStep && <SecondStep account={account} />}
    </Section>
  );
}
