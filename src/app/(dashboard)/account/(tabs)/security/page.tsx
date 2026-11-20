import { redirect } from "next/navigation";
import { Page, PageTitle } from "@/components/ui/page";
import { AccountSecurity, type AccountSignIn } from "@/components/account/AccountSections";
import { securityApplies } from "@/components/account/security-applies";
import { currentAuth0Sub, currentScope, signInProvider } from "@/lib/auth/current";
import { LINK_DONE, LINK_REFUSED_QUIET } from "@/lib/auth/link-google";
import { accountOverview } from "@/services/account";
import { securityStatus } from "@/services/security-status";
import { signInMethods } from "@/services/sign-in-methods";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Account → Sign-in & security: the passkeys, the password, Google, the second
   step, and the one sentence they add up to.

   ONLY WHERE KHIPU HOLDS THE CREDENTIALS. Under OIDC the provider's screens replace
   ours and with no sign-in there is nothing to secure, so the tab has nothing to
   draw there; it sends the reader to Profile instead of showing an empty page
   under a tab that promised one.

   THE GOOGLE-LINK RETURN LANDS HERE (`linkDestination`), because the notice is
   about a sign-in method and this is where the methods are. ONLY TWO VALUES ARE
   HONOURED: the text is ours and never the query's, so a crafted link says nothing
   of its own.
--------------------------------------------------------------------------- */

export default async function AccountSecurityPage({
  searchParams,
}: { searchParams: Promise<{ link?: string }> }) {
  const provider = signInProvider();
  if (provider.mode === "oidc") redirect("/account");
  const signIn: AccountSignIn = provider;
  const ctx = sessionContext(await currentScope());
  const sub = await currentAuth0Sub();
  const account = await accountOverview(ctx, { sub });
  if (!securityApplies(signIn, account)) redirect("/account");
  const methods = await signInMethods(ctx, { sub });
  const { link } = await searchParams;
  const notice = link === "done" ? LINK_DONE : link === "refused" ? LINK_REFUSED_QUIET : null;

  return (
    <Page title={<PageTitle>Account</PageTitle>}>
      <AccountSecurity
        signIn={signIn} account={account} methods={methods} notice={notice}
        status={securityStatus(methods, account)}
      />
    </Page>
  );
}
