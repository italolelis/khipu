import { Insights } from "@/views/Insights";
import { currentScope } from "@/lib/auth/current";
import { getInsights } from "@/services/advice";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

export default async function InsightsPage() {
  const { report, advice, aiConnected } = await getInsights(sessionContext(await currentScope()));
  return <Insights report={report} advice={advice} aiConnected={aiConnected} />;
}
