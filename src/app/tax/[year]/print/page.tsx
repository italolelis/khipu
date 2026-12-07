import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { currentScope } from "@/lib/auth/current";
import { getTaxPack, type TaxPack } from "@/services/tax";
import { OperationNotFound, sessionContext } from "@/services/operation";
import { TaxPrint } from "@/views/TaxPrint";

export const metadata: Metadata = { title: "Tax pack printout · Khipu" };
export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   /tax/{year}/print: the pack as a document to print or save as a PDF (#51).

   OUTSIDE `(dashboard)` ON PURPOSE, like `/privacy`: the printout is a page of
   paper, and the dashboard's bar and rail would have to be hidden from every
   printed page. It is still behind the sign-in, since the proxy only lets the
   named public paths through, and it reads the pack through the same Operation
   the Tax pages do. A year with no pack has nothing to print and goes back to
   the year's own page, which says why.
--------------------------------------------------------------------------- */

export default async function TaxPrintPage({ params }: { params: Promise<{ year: string }> }) {
  const { year } = await params;
  const ctx = sessionContext(await currentScope());
  let pack: TaxPack;
  try {
    pack = await getTaxPack(ctx, { year: /^\d{4}$/.test(year) ? Number(year) : Number.NaN });
  } catch (e) {
    if (e instanceof OperationNotFound) notFound();
    throw e;
  }
  if (pack.kind === "NONE") redirect(`/tax/${pack.year}`);
  return <TaxPrint pack={pack} />;
}
