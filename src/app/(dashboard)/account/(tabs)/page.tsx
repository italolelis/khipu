import { Page, PageTitle } from "@/components/ui/page";
import { AccountProfile, type AccountSignIn } from "@/components/account/AccountSections";
import {
  currentAuth0Sub, currentProviderProfile, currentScope, currentSignInProof, signInProvider,
} from "@/lib/auth/current";
import { resolveAuthConfig } from "@/lib/auth/config";
import { returnNotice } from "@/lib/auth/recent-sign-in";
import { accountOverview } from "@/services/account";
import { listAppSessions } from "@/services/app-sessions";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Account → Profile, the first tab and so the bare `/account`: who you are,
   behind the avatar rather than in the rail.

   docs/concepts/design.md § 4 HAD ALREADY DECIDED THIS AND THE RAIL WAS DUPLICATING IT: Apple
   Card files every account setting behind one ⋯, Health opens the profile from the
   avatar, and this app's own account menu has carried an "Account" item all along.
   It is not configuration, which is why it left Settings: nothing here changes
   anything Khipu computes.

   A TITLE AND NO HERO CARD, on the named list in `lib/page-contract.ts`, and so
   are the other two tabs. It reports nothing about money, so there is no figure
   and nothing for a card to bind a caveat to. See
   `docs/adr/0001-settings-is-configuration-only.md`.

   IN AUTH0 MODE NO PROVIDER IS NAMED ANYWHERE ON IT. Who keeps the credentials is
   not the reader's business (the owner, 2026-10-12); `account-page.test.tsx`
   searches every Auth0 state for the words that would give it away. OIDC instead
   links to the configured provider, whose credential screens replace ours
   (ADR-0018).

   A PAGE RATHER THAN A VIEW, like Settings and for the same reason: it composes a
   body out of components instead of taking plain props, so there is no
   `render(<X …/>)` to write.
--------------------------------------------------------------------------- */

export default async function AccountProfilePage({
  searchParams,
}: { searchParams: Promise<{ reauth?: string }> }) {
  const provider = signInProvider();
  const scope = await currentScope();
  const signIn: AccountSignIn = provider.mode === "oidc"
    ? { ...provider, profile: await currentProviderProfile() }
    : provider;
  const sub = await currentAuth0Sub();
  const account = await accountOverview(sessionContext(scope), { sub });
  const devices = await listAppSessions(sessionContext(scope), { mode: resolveAuthConfig().mode });
  /* THE RETURN FROM SIGNING IN AGAIN (khipu-private#327) is said only when the session really is
     recent: the query says where the browser came from, and the session says whether
     "the next 15 minutes" is true. A crafted link, or the same page reloaded an hour
     later, says nothing. Here, because the change the reader came back to make may
     be their email. */
  const { reauth } = await searchParams;
  const signedInAgain = returnNotice(reauth, reauth === "done" ? await currentSignInProof() : null) !== null;

  return (
    <Page title={<PageTitle>Profile</PageTitle>}>
      <AccountProfile signIn={signIn} account={account} signedInAgain={signedInAgain} devices={devices} />
    </Page>
  );
}
