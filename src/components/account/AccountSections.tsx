import { ManagedProfile } from "@/components/account/ManagedProfile";
import { Profile } from "@/components/account/Profile";
import { Security } from "@/components/account/Security";
import { SignedInDevices } from "@/components/account/SignedInDevices";
import { SignOutEverywhere } from "@/components/account/SignOutEverywhere";
import { securityApplies } from "@/components/account/security-applies";
import type { ProviderProfile } from "@/lib/auth/current";
import { REAUTH_DONE, REAUTH_DONE_MANAGED } from "@/lib/auth/recent-sign-in";
import type { AccountOverview } from "@/services/account";
import type { SignedInDevice } from "@/services/app-sessions";
import type { SecurityStatus } from "@/services/security-status";
import type { SignInMethods } from "@/services/sign-in-methods";

/* ---------------------------------------------------------------------------
   The account page's sign-in sections, chosen by the configured provider.

   OUT OF THE PAGE SO THE CHOICE CAN BE TESTED. The page fetches; this decides
   what is drawn from plain props, and `account-page.test.tsx` renders every mode.
   Under OIDC (ADR-0018) the provider replaces Khipu's credential screens, so
   there is a `ManagedProfile` and no Sign-in & security at all; the tokens
   section stays in every mode and is its own tab, beside its own read.

   TWO TABS, TWO COMPONENTS (khipu-private#413): Profile and Security are routes now, so each
   has a component its page draws, and `AccountSections` is both in one scroll for
   the render test that walks every provider mode.

   THE MODE CARRIES ITS OWN DATA. `oidc` cannot be drawn without the session's
   claims, so a caller that has the mode but not the claims does not type-check —
   rather than falling back, silently, to the Auth0 Profile and its copy.
--------------------------------------------------------------------------- */

export type AccountSignIn =
  | { mode: "oidc"; home: string; profile: ProviderProfile }
  | { mode: "auth0" | "single-user" };

/**
 * The Profile tab: who you are. Under OIDC the provider owns the email and the
 * sign-in methods, so what is drawn is the managed variant and what a recent
 * sign-in allows is access tokens alone.
 */
export function AccountProfile({ signIn, account, signedInAgain, devices }: {
  signIn: AccountSignIn;
  account: AccountOverview;
  /** The App Sessions that are signed in now (ADR-0045). */
  devices: SignedInDevice[];
  /** Back from signing in again (khipu-private#327), and the page has checked the session agrees. */
  signedInAgain: boolean;
}) {
  if (signIn.mode === "oidc") {
    return (
      <>
        <ManagedProfile account={account} providerUrl={signIn.home} provider={signIn.profile}
          notice={signedInAgain ? REAUTH_DONE_MANAGED : null} />
        <SignedInDevices devices={devices} />
        <SignOutEverywhere />
      </>
    );
  }
  /* Nobody signs in on a single-user Khipu, so there is no session to end there (ADR-0040). */
  return (
    <>
      <Profile account={account} notice={signedInAgain ? REAUTH_DONE : null} />
      <SignedInDevices devices={devices} />
      {signIn.mode === "auth0" && <SignOutEverywhere />}
    </>
  );
}

/** The Security tab: how you get in. Nothing where `securityApplies` is false. */
export function AccountSecurity({ signIn, account, methods, status, notice }: {
  signIn: AccountSignIn;
  account: AccountOverview;
  methods: SignInMethods;
  status: SecurityStatus;
  /** What the page was told when the browser came back from Google. */
  notice: string | null;
}) {
  if (!securityApplies(signIn, account)) return null;
  return <Security account={account} methods={methods} notice={notice} status={status} />;
}

/** Both, in one scroll: what the render test of every provider mode draws. */
export function AccountSections({ signIn, account, methods, status, notice, signedInAgain, devices }: {
  signIn: AccountSignIn;
  account: AccountOverview;
  methods: SignInMethods;
  status: SecurityStatus;
  notice: string | null;
  signedInAgain: boolean;
  devices: SignedInDevice[];
}) {
  return (
    <>
      <AccountProfile signIn={signIn} account={account} signedInAgain={signedInAgain} devices={devices} />
      <AccountSecurity signIn={signIn} account={account} methods={methods} status={status} notice={notice} />
    </>
  );
}
