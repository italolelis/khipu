import { Suspense } from "react";
import { redirectLegacyTab } from "@/components/chrome/legacy-tab-redirect";
import { ValueCurve, ValueCurvePending } from "@/components/portfolio/ValueCurve";
import { Portfolio } from "@/views/Portfolio";
import { currentScope } from "@/lib/auth/current";
import { sessionContext, type Ctx } from "@/services/operation";
import { getPortfolioPage } from "@/services/portfolio";

export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;

/* WHAT THIS TAB READS: the holdings, and then the value over time. The figure, the
   allocation and the table need the holdings alone, so the page answers with those and
   the line, which is the 331ms performance walk, streams in under the figure (ADR-0030:
   each tab computes only what it shows). */
export default async function PortfolioHoldingsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;

  /* AN OLD `?view=` LINK BELONGS ON ITS ROUTE (ADR-0030). Permanent, and before
     any read, because it needs none. */
  redirectLegacyTab("portfolio", params);
  const ctx = sessionContext(await currentScope());
  const p = await getPortfolioPage(ctx, { reading: "holdings", params });

  return (
    <Portfolio reading="holdings" {...p}
      figure={<Suspense fallback={<ValueCurvePending />}><Curve ctx={ctx} params={params} /></Suspense>} />
  );
}

async function Curve({ ctx, params }: { ctx: Ctx; params: Params }) {
  const { curve, data } = await getPortfolioPage(ctx, { reading: "curve", params });
  return <ValueCurve curve={curve ?? null} currency={data.meta.currency ?? "EUR"} />;
}
