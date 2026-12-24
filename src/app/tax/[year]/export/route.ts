import { currentScope } from "@/lib/auth/current";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import { exportTaxPack } from "@/services/tax";

/* ---------------------------------------------------------------------------
   One Tax year's pack as a CSV download, for the reader signed in (#43 US5).

   A ROUTE HANDLER BECAUSE THE ANSWER IS A FILE. A page renders HTML and a server
   action answers with the calling page's RSC payload; neither can hand the
   browser an attachment. It writes nothing. The API serves the same Operation at
   `GET /api/tax/years/{year}/export` for a token.
--------------------------------------------------------------------------- */

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ year: string }> }) {
  const year = Number((await params).year);
  if (!Number.isInteger(year)) return new Response("Not a Tax year.", { status: 404 });
  try {
    const { filename, csv } = await exportTaxPack(sessionContext(await currentScope()), { year });
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof OperationNotFound) return new Response(e.message, { status: 404 });
    if (e instanceof OperationRefused) return new Response(e.message, { status: 422 });
    throw e;
  }
}
