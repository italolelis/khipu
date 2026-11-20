import { Property } from "@/views/Property";
import { currentScope } from "@/lib/auth/current";
import { getCurrencyOptions } from "@/services/accounts";
import { getPropertiesPage } from "@/services/property";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

export default async function PropertyPage() {
  const ctx = sessionContext(await currentScope());
  const [{ baseCurrency, rows, unconvertible, options }, currencies] = await Promise.all([
    getPropertiesPage(ctx, undefined), getCurrencyOptions(ctx, undefined),
  ]);
  return (
    <Property
      /* Mapped down to what the list draws, by the Service. The full view holds
         every cost, instalment, loan and valuation of every property, and this
         page shows nine fields of each. */
      data={{ baseCurrency, properties: rows, unconvertible }}
      options={options}
      currencies={currencies}
    />
  );
}
