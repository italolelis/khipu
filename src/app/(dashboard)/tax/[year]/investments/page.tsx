import { TaxReading } from "@/components/tax/TaxReading";

export const dynamic = "force-dynamic";

export default async function TaxInvestmentsPage({ params }: { params: Promise<{ year: string }> }) {
  const { year } = await params;
  return <TaxReading year={year} reading="investments" />;
}
