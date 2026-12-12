import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AppBar } from "@/components/chrome/app-bar";
import { Frame } from "@/components/chrome/frame";
import { DateFormatProvider } from "@/components/ui/date-text";
import { currentScopeOrWaiting, hasSignUps, signInProvider } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getFrame } from "@/services/overview";
import { getFirstRun } from "@/services/profile";
import { FirstRun } from "@/views/FirstRun";
import { CheckInbox } from "@/views/CheckInbox";

/* ---------------------------------------------------------------------------
   The chrome every dashboard section shares, rendered once.

   A LAYOUT RATHER THAN A COMPONENT EACH PAGE CALLS, and the difference is the
   whole reason navigation feels instant. A layout persists across navigations
   inside its segment: moving from Cashflow to Portfolio re-renders only the
   page, so the nav does not blink and `loading.tsx` can show a skeleton in
   exactly the space the content will occupy.

   WHY NOT PREFETCH THE DATA INSTEAD. Prefetching was measured and it does almost
   nothing here: every route is `force-dynamic`, and Next treats a prefetched
   dynamic payload as stale the moment it arrives, so the click re-fetches
   anyway — 458ms against 400ms cold. Making it pay off would mean setting
   `staleTimes.dynamic` above zero, which is precisely an instruction to show
   financial figures from up to N seconds ago. For an app whose first rule is
   never to show a number it cannot defend, a stale balance is the wrong trade.
   So: always fresh, and the wait is made short and visible rather than hidden.

   The nav works out where it is from the URL rather than being told, because the
   URL is the truth and a layout has no business threading a prop it would have
   to derive anyway.
--------------------------------------------------------------------------- */

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  /* A SIGN-IN WHOSE EMAIL THE PROVIDER HAS NOT CONFIRMED HAS NO USER (khipu-private#304), so there is
     nothing to render the chrome from. A plain holding response rather than an error:
     the reader did nothing wrong and the fix is in their inbox (Auth0) or at their provider
     (OIDC), and `views/CheckInbox.tsx` says which. */
  const resolved = await currentScopeOrWaiting();
  /* A SESSION THE OWNER ENDED, OR A SIGN-IN THEY REMOVED (ADR-0040), is signed out: the
     SDK's or the adapter's logout clears the cookie, and the reader lands on sign-in. */
  if ("signedOut" in resolved) redirect("/auth/logout");
  if ("waiting" in resolved) {
    const provider = signInProvider();
    return <CheckInbox email={resolved.waiting.email}
      confirm={provider.mode === "oidc" ? { by: "provider", url: provider.home } : { by: "inbox" }} />;
  }
  /* A PERSON WHO HAS NEVER SAVED A PROFILE IS ASKED TWO QUESTIONS before any page (khipu-private#307).
     In place of the frame, so the URL they were heading to is still the URL and answering
     lands them on it. Existing users, the owner included, have a saved profile and never
     see it: see `services/profile.ts` § FIRST RUN for why that, and not "no currency". */
  /* ONLY WHERE THERE IS A SIGN-UP. Self-hosted mode has one user and no sign-in, and
     signs in as it always has (khipu-private#303); its profile defaults stand until Settings
     changes them. Without this gate a fresh self-hosted database — and CI's, which is
     one — opened on the two questions instead of any page. */
  if (hasSignUps()) {
    const first = await getFirstRun(sessionContext(resolved.scope));
    if (first.needed) return <FirstRun currencies={first.currencies} countries={first.countries} />;
  }
  const { stats, profile, counts, directory } = await getFrame(sessionContext(resolved.scope));

  return (
    <DateFormatProvider value={profile.preferences.dateFormat}>
      {/* THE RAIL'S STATE IS READ HERE, ON THE SERVER, from a profile this layout
          already loads for the app bar. So the first paint is the right width —
          no effect, no measurement, nothing to correct a frame later.

          THE BAR IS INSIDE THE FRAME'S RIGHT-HAND COLUMN, not above the whole
          thing, and that is what keeps the chrome and the content on one axis: the
          wordmark, the section menu and the page's own figure all start at the
          same x whether or not this route has a rail. Spanning the bar across the
          top instead left it centred on the viewport while the content was centred
          in what the rail did not take — a 120px disagreement, on two routes
          only, which is the kind of misalignment that reads as a bug. */}
      <Frame
        rail={profile.preferences.sidebar}
        privacy={profile.preferences.privacyMode}
        counts={counts}
        directory={directory}
        owner={profile.owner ?? undefined}
        signedIn={stats.signedIn}
        bar={
          <AppBar
            syncable={stats.syncable} signedIn={stats.signedIn}
            owner={profile.owner ?? undefined} counts={counts}
          />
        }
      >
        {/* A real landmark. The sections used to be Radix tab panels, which gave
            each one an accessible region for free; as routes they need saying. */}
        <main className="mx-auto flex w-full max-w-[1100px] flex-col gap-7 px-5 py-7 pb-24 sm:px-7">
          {children}
          <footer className="border-t border-border pt-5 text-[11.5px] leading-relaxed text-muted-foreground">
            {/* "Data stays on this machine" WAS NOT TRUE and is gone. With Postgres the
                history sits on a database server that may be another machine
                (docs/self-hosting/encryption.md § Where the data sits), with Auth0 your email and sign-in
                methods live at Auth0 (docs/adr/0014), and price lookups and the optional AI
                key reach other services (README "On privacy, precisely"). What is true in
                every mode is that the data is in the database this Khipu is set up with,
                and that is what it says. The full account is /privacy. */}
            Figures are derived from the stored data and are only as good as it is. Nothing here
            is financial, tax or legal advice. Your data is kept in the database this Khipu runs
            on, and goes elsewhere only as <Link href="/privacy" className="underline underline-offset-2">Privacy</Link>{" "}
            explains.
          </footer>
        </main>
      </Frame>
    </DateFormatProvider>
  );
}
