import { Gift } from "lucide-react";
import { Page, PageTitle } from "@/components/ui/page";
import { Empty, Section } from "@/components/ui/section";
import { WrappedYears } from "@/components/wrapped/WrappedYears";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getWrappedYears } from "@/services/wrapped";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Account → Wrapped (#172, spec #170): the reader's wrapped years, each a link to
   its story at `/account/wrapped/{year}`.

   HERE BECAUSE INSIGHTS IS LEAVING CORE AND WRAPPED IS NOT. A Wrapped year is the
   reader's own year told back to them, which belongs with who they are rather than
   with a page of findings. The story stays frameless beside `(dashboard)`; only the
   list is a tab. `/insights/wrapped/**` redirects to the same path here
   (`MOVED_ROUTES`), so an old link to a year or its share image still lands.

   A TITLE AND NO HERO CARD, on `TITLE_ROUTES` like Account's other tabs. A list of
   years reports nothing about money; each year's figures are on its own cards.

   READS ONLY THE YEARS: `getWrappedYears`, the same read Insights made for its list,
   and nothing from the snapshots themselves.
--------------------------------------------------------------------------- */

export default async function AccountWrappedPage() {
  const { years } = await getWrappedYears(sessionContext(await currentScope()), undefined);
  return (
    <Page title={<PageTitle>Account</PageTitle>}>
      <Section
        icon={Gift}
        title="Wrapped"
        description="Your year in money, one card at a time. Open a year to play it or share a card as an image."
      >
        {years.length > 0
          ? <WrappedYears years={years} />
          : <Empty>You have no years to wrap yet. Your first one appears here shortly before the year ends.</Empty>}
      </Section>
    </Page>
  );
}
