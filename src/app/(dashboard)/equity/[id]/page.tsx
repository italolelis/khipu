import { notFound } from "next/navigation";
import { GrantDetail } from "@/views/GrantDetail";
import { currentScope } from "@/lib/auth/current";
import { getCurrencyOptions } from "@/services/accounts";
import { getGrantPage } from "@/services/equity";
import { OperationNotFound, sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

export default async function GrantDetailPage({ params }: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const scope = await currentScope();

  /* FOUND WITHIN THE READER'S OWN GRANTS, so somebody else's id is a 404 rather
     than a forbidden — the Service throws the same `OperationNotFound` for an id
     that is not theirs as for one that does not exist. A non-numeric id lands here
     too, without reaching a query.

     THE SAME STATUS-CODE CAVEAT AS `/property/[id]`: this route group has a
     `loading.tsx`, so Next flushes the Suspense shell before this runs and the
     200 is already committed when `notFound()` is called. The reader sees the
     not-found body. Recorded rather than rediscovered. */
  const asked = Number(id);
  if (!Number.isSafeInteger(asked)) notFound();
  try {
    const ctx = sessionContext(scope);
    const [data, currencies] = await Promise.all([
      getGrantPage(ctx, { id: asked }), getCurrencyOptions(ctx, undefined),
    ]);
    return <GrantDetail data={data} currencies={currencies} />;
  } catch (e) {
    if (e instanceof OperationNotFound) notFound();
    throw e;
  }
}
