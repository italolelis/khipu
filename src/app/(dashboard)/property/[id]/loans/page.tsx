import { PropertyReading } from "@/components/property/PropertyReading";

export const dynamic = "force-dynamic";

export default async function PropertyLoansPage({ params }: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <PropertyReading id={id} reading="loans" />;
}
