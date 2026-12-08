import { TaxReading } from "@/components/tax/TaxReading";

export const dynamic = "force-dynamic";

export default async function TaxEmploymentPage({ params, searchParams }: {
  params: Promise<{ year: string }>;
  searchParams: Promise<{ page?: string; proposals?: string }>;
}) {
  const { year } = await params;
  const { page, proposals } = await searchParams;
  /* THE LIST'S PAGE IS THE URL'S, and the Service clamps a hand-edited one to a page that exists. */
  return <TaxReading year={year} reading="employment" workPage={Number.isInteger(Number(page)) ? Number(page) : 0}
    proposalPage={Number.isInteger(Number(proposals)) ? Number(proposals) : 0} />;
}
