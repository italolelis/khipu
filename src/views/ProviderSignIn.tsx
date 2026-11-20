/* OIDC has one entry point: the provider owns every credential. Keeping this
   server-rendered avoids loading Auth0's headless clients on this sign-in page. */
import { AuthCard } from "@/components/chrome/auth-card";
import { Page, PageTitle } from "@/components/ui/page";
import { buttonVariants } from "@/components/ui/button";

export function ProviderSignIn({ returnTo }: { returnTo: string }) {
  return (
    <AuthCard>
      {/* Where the button goes, said once: a second "Sign in" under the title told the reader nothing. */}
      <Page title={<PageTitle description="You sign in with your sign-in provider, and come straight back here.">Sign in</PageTitle>}>
        <a href={`/auth/login?${new URLSearchParams({ returnTo })}`} className={buttonVariants()}>Sign in</a>
      </Page>
    </AuthCard>
  );
}
