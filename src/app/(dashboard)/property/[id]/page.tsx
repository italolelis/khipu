import { redirectLegacyTab } from "@/components/chrome/legacy-tab-redirect";
import { PropertyReading } from "@/components/property/PropertyReading";

export const dynamic = "force-dynamic";

/* THE PURCHASE IS THE RECORD'S BARE URL, so it is also where an old
   `/property/12?view=costs` bookmark arrives. Permanent, and before any read: it
   needs none (ADR-0030). */
export default async function PropertyPurchasePage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  redirectLegacyTab("property", await searchParams, `/property/${id}`);
  return <PropertyReading id={id} reading="purchase" />;
}
