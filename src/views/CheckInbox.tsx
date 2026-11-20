import { AuthCard } from "@/components/chrome/auth-card";
import { buttonVariants } from "@/components/ui/button";
import { PageTitle } from "@/components/ui/page";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   "Check your inbox to finish": a sign-in whose email the provider has not confirmed.
   khipu-private#304 decides who waits; khipu-private#306 draws it.

   TWO WORDINGS, BECAUSE TWO DIFFERENT THINGS ARE TRUE. Under Auth0 a confirmation
   message really was sent, and the page says so. Under OIDC (ADR-0018) the provider
   decides whether the email is confirmed and Khipu sends nothing, so "we sent a
   message" would be false: the page says who has not confirmed it, links to them,
   and keeps the same way out.

   NOT A ROUTE. The dashboard layout returns this in place of the frame when
   `currentScopeOrWaiting` says someone is waiting, so it needs no `Page` shell
   and is not on `TITLE_ROUTES`; it borrows `PageTitle` for the heading so there
   is still exactly one `h1`.

   WHY "SIGN IN AGAIN" AND NOT A REFRESH. The session carries the claim "this
   email is not confirmed" until the next sign-in, so confirming in the inbox does
   not change what this page is told. The honest instruction is the one that
   works: confirm, then sign in again. Signing out first is the way to try
   another method if the address was mistyped.
--------------------------------------------------------------------------- */

/** Where the email gets confirmed: an inbox message (Auth0), or at the configured provider (OIDC). */
export type Confirmation = { by: "inbox" } | { by: "provider"; url: string };

export function CheckInbox({ email, confirm = { by: "inbox" } }: { email: string | null; confirm?: Confirmation }) {
  if (confirm.by === "provider") return <ConfirmAtProvider email={email} url={confirm.url} />;
  return (
    <AuthCard>
      <div className="flex flex-col gap-5">
        <PageTitle
          description={
            email
              ? <>We sent a message to <strong className="font-medium text-foreground">{email}</strong>.</>
              : "We sent you a message."
          }
        >
          Check your inbox to finish
        </PageTitle>
        <p className="text-[13.5px] leading-relaxed">
          Open it and press the link inside. That is how we know the address is yours.
          Your Khipu is made once you have, and nothing is saved before then.
        </p>
        <p className="text-[13.5px] leading-relaxed text-muted-foreground">
          Done? Sign in again. Wrong address, or want another way in? Sign out and choose
          again.
        </p>
        <a href="/auth/logout" className={cn(buttonVariants({ variant: "default" }), "w-full")}>
          Sign out and sign in again
        </a>
      </div>
    </AuthCard>
  );
}

function ConfirmAtProvider({ email, url }: { email: string | null; url: string }) {
  return (
    <AuthCard>
      <div className="flex flex-col gap-5">
        <PageTitle
          description={
            email
              ? <>Your sign-in provider has not confirmed <strong className="font-medium text-foreground">{email}</strong> yet.</>
              : "Your sign-in provider has not confirmed your email yet."
          }
        >
          Confirm your email to finish
        </PageTitle>
        <p className="text-[13.5px] leading-relaxed">
          Confirm it with your{" "}
          <a href={url} className="underline underline-offset-2">sign-in provider</a>. Your Khipu is
          made once you have, and nothing is saved before then.
        </p>
        <p className="text-[13.5px] leading-relaxed text-muted-foreground">
          Done? Sign out and sign in again, so Khipu hears that it is confirmed.
        </p>
        <a href="/auth/logout" className={cn(buttonVariants({ variant: "default" }), "w-full")}>
          Sign out and sign in again
        </a>
      </div>
    </AuthCard>
  );
}
