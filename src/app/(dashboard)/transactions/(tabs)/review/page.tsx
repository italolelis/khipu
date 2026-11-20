import { TransactionsReview } from "@/views/TransactionsReview";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getNeedsReview } from "@/services/review";
import { listRuleCategories } from "@/services/rules";

export const dynamic = "force-dynamic";

/* THE REVIEW TAB READS THE QUEUE AND THE CATEGORY LIST (ADR-0030). The groups are
   folded in SQL and windowed, so a queue of thousands never reaches the browser
   as rows; the ledger's page query does not run here. */
export default async function TransactionsReviewPage() {
  const ctx = sessionContext(await currentScope());
  const [queue, categories] = await Promise.all([
    getNeedsReview(ctx, {}), listRuleCategories(ctx, undefined),
  ]);
  return (
    <TransactionsReview
      groups={queue.groups}
      groupCount={queue.groupCount ?? 0}
      rowCount={queue.rowCount}
      reviewCount={queue.reviewCount}
      modelRules={queue.modelRules}
      held={queue.held}
      aiConnected={queue.aiConnected}
      categories={categories}
    />
  );
}
