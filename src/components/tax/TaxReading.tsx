/* ---------------------------------------------------------------------------
   ONE TAX YEAR, ONE READING: the server half every tab's page shares (#46,
   ADR-0030), the way `PropertyReading` is for a property.

   THE STRIP IS DRAWN HERE, NOT IN A LAYOUT, because whether it exists depends on
   the read: a year with no pack has one thing to say (why), so it gets no tabs,
   and a tab of it redirects to the year's Overview rather than drawing forms it
   does not have. A layout cannot see the pack without reading it a second time.

   A YEAR THAT HAS NOT BEGUN, OR IS NOT A YEAR, IS A 404 from the Service, the
   same answer the API gives.
--------------------------------------------------------------------------- */

import { notFound, redirect } from "next/navigation";
import { SectionTabs } from "@/components/chrome/section-tabs";
import { TaxYear } from "@/views/TaxYear";
import { TaxFiling } from "@/views/TaxFiling";
import { TaxDocuments } from "@/views/TaxDocuments";
import { currentScope } from "@/lib/auth/current";
import { getTaxPack, type TaxPack } from "@/services/tax";
import { OperationNotFound, sessionContext } from "@/services/operation";
import { listWorkExpenses } from "@/services/work-expenses";
import { WorkExpenses } from "@/components/tax/WorkExpenses";
import { TaxOccupation } from "@/components/tax/TaxOccupation";

export type TaxReadingKey = "overview" | "investments" | "property" | "employment" | "documents";

export async function TaxReading({ year, reading, workPage = 0 }: { year: string; reading: TaxReadingKey; workPage?: number }) {
  const ctx = sessionContext(await currentScope());
  let pack: TaxPack;
  try {
    pack = await getTaxPack(ctx, { year: /^\d{4}$/.test(year) ? Number(year) : Number.NaN });
  } catch (e) {
    if (e instanceof OperationNotFound) notFound();
    throw e;
  }

  if (pack.kind === "NONE") {
    if (reading !== "overview") redirect(`/tax/${pack.year}`);
    return <TaxYear pack={pack} />;
  }

  /* THE EMPLOYMENT READING'S LIST IS THE DATABASE'S PAGE, read only for this reading: every other tab of the
     year would otherwise pay for a list it does not draw. */
  const work = reading === "employment" ? await listWorkExpenses(ctx, { year: pack.year, page: workPage }) : null;

  return (
    <>
      <SectionTabs section="tax" />
      {reading === "overview" && <TaxYear pack={pack} />}
      {(reading === "investments" || reading === "property") && <TaxFiling pack={pack} reading={reading} />}
      {reading === "employment" && work && (
        <TaxFiling pack={pack} reading="employment" below={(
          <>
            <TaxOccupation year={pack.year} occupation={pack.occupation} filing={pack.filing} />
            <WorkExpenses year={pack.year} list={work} kinds={pack.workItemKinds ?? []} currency={pack.currency} />
          </>
        )} />
      )}
      {reading === "documents" && <TaxDocuments pack={pack} />}
    </>
  );
}
