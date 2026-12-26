import { Page, PageTitle } from "@/components/ui/page";
import { WrappedYearsCard } from "@/components/wrapped/WrappedYearsCard";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getWrappedYears } from "@/services/wrapped";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Account → Wrapped (#172, spec #170): the reader's wrapped years, each a link to
   its story at `/account/wrapped/{year}`.

   HERE BECAUSE INSIGHTS LEFT CORE AND WRAPPED DID NOT. A Wrapped year is the
   reader's own year told back to them, which belongs with who they are rather than
   with a page of findings. The story stays frameless beside `(dashboard)`; only the
   list is a tab. `/insights/wrapped/**` redirects to the same path here
   (`MOVED_ROUTES`), so an old link to a year or its share image still lands.

   A TITLE AND NO HERO CARD, on `TITLE_ROUTES` like Account's other tabs. A list of
   years reports nothing about money; each year's figures are on its own cards.

   READS ONLY THE YEARS: `getWrappedYears`, the read Insights made for its list
   before it left, and nothing from the snapshots themselves.
--------------------------------------------------------------------------- */

export default async function AccountWrappedPage() {
  const { years } = await getWrappedYears(sessionContext(await currentScope()), undefined);
  return (
    <Page title={<PageTitle>Account</PageTitle>}>
      <WrappedYearsCard years={years} />
    </Page>
  );
}
