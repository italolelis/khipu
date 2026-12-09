import { TaxYearsView } from "@/views/TaxYears";
import { currentScope } from "@/lib/auth/current";
import { getTaxYears } from "@/services/tax";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* The Tax section's landing (#46): every Tax year, newest first. Each year's pack
   is its own route, `/tax/<year>`, so this page reads only the list. */
export default async function TaxPage() {
  const years = await getTaxYears(sessionContext(await currentScope()), undefined);
  return <TaxYearsView years={years} />;
}
