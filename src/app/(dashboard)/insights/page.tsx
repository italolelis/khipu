import { Insights } from "@/views/Insights";
import { currentScope } from "@/lib/auth/current";
import { getInsights } from "@/services/advice";
import { sessionContext } from "@/services/operation";
import { getWrappedYears } from "@/services/wrapped";

export const dynamic = "force-dynamic";

export default async function InsightsPage() {
  const ctx = sessionContext(await currentScope());
  const [{ report, advice, aiConnected }, wrapped] = await Promise.all([getInsights(ctx), getWrappedYears(ctx, undefined)]);
  return <Insights report={report} advice={advice} aiConnected={aiConnected} wrappedYears={wrapped.years} />;
}
