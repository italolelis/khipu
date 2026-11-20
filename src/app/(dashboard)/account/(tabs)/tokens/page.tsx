import { Page, PageTitle } from "@/components/ui/page";
import { TokensSection } from "@/components/account/TokensSection";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Account → Access tokens (ADR-0010). A Personal Access Token is minted while
   signed in, so the reader's identity is its root of trust, and with auth off
   this route is reachable without sign-in, which is how a token exists at all in
   that mode. Its actions are `app/account/tokens/actions.ts`.

   READS ONLY THE TOKENS. It used to share a page with the profile and the
   security reads; a reader who came to revoke a token paid for neither.
--------------------------------------------------------------------------- */

export default function AccountTokensPage() {
  return (
    <Page title={<PageTitle>Account</PageTitle>}>
      <TokensSection />
    </Page>
  );
}
