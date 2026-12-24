"use client";

import { useMemo, useState, useTransition } from "react";
import { ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { Dt } from "@/components/ui/date-text";
import { Money } from "@/components/ui/money";
import { CategoryPicker } from "@/components/category-picker";
import { settleGroup } from "@/app/transactions/actions";
import { isSpend } from "@/lib/buckets";
import { useRefresh } from "@/lib/use-refresh";

/* ---------------------------------------------------------------------------
   The Review queue's working card: one merchant, a category, and the two ways to
   settle it. It lives HERE and not in the Review tab's view because two pages
   work the same queue (khipu-private#107): the Review tab, and the All ledger,
   which leads with what is left to sort and lets the reader sort it without
   changing tab. A second copy would drift within two commits, and the card is
   the one place a Rule is written from the queue.

   WRITING A RULE STILL GOES THROUGH ONE OPERATION. "These and future ones" calls
   `settleGroup` and so `settleReviewGroup`, which creates a reader Rule and
   applies it; this file holds no logic of its own about what a Rule is.

   UP NEXT WITHOUT JUMPING. The server orders groups totally (biggest queue, then
   key), so the list does not shuffle between reads. The hook keeps one thing: the
   keys the reader skipped this visit. The current group is the first not
   skipped; settling one makes the server drop it, and the next simply becomes
   current. Nothing is reordered by clicking.

   THE CATEGORIES OFFERED FOLLOW THE SIGN of the group's total, as the ledger's
   picker does: a salary filed under Groceries lands on the wrong side of the
   cashflow and still looks ordinary.

   THE STATE IS A HOOK, THE CARD IS A VIEW OF IT, because the Review tab also
   needs the queue's state (its "Up next" list jumps to a group, and its model
   Rules share the card's pending flag and message line) and lifting it into the
   page would mean writing it twice.
--------------------------------------------------------------------------- */

export type ReviewGroupView = {
  merchantKey: string; merchant: string; currency: string;
  count: number; first: string; last: string; total: number;
};
export type ReviewCat = { id: string; name: string; bucket: string; parentId?: string | null };
export type ReviewFlash = { ok: boolean; message: string };

export const reviewGroupId = (g: ReviewGroupView) => `${g.merchantKey}\u0000${g.currency}`;

export function useReviewQueue(groups: ReviewGroupView[], categories: ReviewCat[]) {
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  /** The group the reader jumped to from "Up next"; null means the server's order. */
  const [focus, setFocus] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState("");
  const [flash, setFlash] = useState<ReviewFlash | null>(null);
  const [pending, start] = useTransition();
  const refresh = useRefresh();

  const queue = useMemo(() => groups.filter((g) => !skipped.has(reviewGroupId(g))), [groups, skipped]);
  const current = (focus ? queue.find((g) => reviewGroupId(g) === focus) : undefined) ?? queue[0];
  const upNext = queue.filter((g) => g !== current).slice(0, 5);
  const offered = useMemo(
    () => current ? categories.filter((c) => (current.total < 0) === isSpend(c.bucket)) : [],
    [categories, current],
  );

  const settle = (future: boolean) => {
    if (!current || !categoryId) return;
    start(async () => {
      const r = await settleGroup(current.merchantKey, current.currency, categoryId, future);
      setFlash(r);
      if (r.ok) { setCategoryId(""); setFocus(null); refresh(); }
    });
  };
  const skip = () => {
    if (!current) return;
    setSkipped(new Set(skipped).add(reviewGroupId(current)));
    setFocus(null);
    setCategoryId("");
  };
  const jumpTo = (g: ReviewGroupView) => { setFocus(reviewGroupId(g)); setCategoryId(""); };
  const showSkipped = () => setSkipped(new Set());

  return {
    current, upNext, offered, categoryId, setCategoryId, flash, setFlash, pending,
    settle, skip, jumpTo, showSkipped,
  };
}

export type ReviewQueue = ReturnType<typeof useReviewQueue>;

export function ReviewCard({ queue, compact = false }: {
  queue: ReviewQueue;
  /**
   * The inline card on the All ledger. It drops the paragraph that explains the two
   * buttons (the Review tab keeps it) because the ledger's first screen is held to
   * a word budget, and the buttons carry the same distinction as a title.
   */
  compact?: boolean;
}) {
  const { current, offered, categoryId, setCategoryId, pending, settle, skip, showSkipped, upNext } = queue;
  return (
    <Section
      title={current ? <span data-slot="review-merchant">{current.merchant}</span> : "Skipped for now"}
      icon={ListChecks}
      description={current
        ? <>
            {current.count.toLocaleString()} transaction{current.count === 1 ? "" : "s"} ·{" "}
            <Dt iso={current.first} />{current.first === current.last ? "" : <> to <Dt iso={current.last} /></>} ·{" "}
            <Money n={current.total} currency={current.currency} decimals />
          </>
        : "You skipped every group on this page. Skipping only hides it until you reload."}
      actions={current ? <Button size="sm" variant="secondary" onClick={skip} disabled={pending}>Skip</Button> : undefined}
    >
      {current ? (
        <div className="flex flex-col gap-3">
          <CategoryPicker
            label="Category" value={categoryId} onChange={setCategoryId}
            categories={offered} disabled={pending}
            leading={[{ value: "", label: "Choose a category" }]}
            className="h-9 w-full max-w-xs px-3 text-[13px]"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm" disabled={!categoryId || pending} onClick={() => settle(true)}
              title={`Files these and writes a rule for “${current.merchant}” that files any later transaction mentioning it`}
            >
              These and future ones
            </Button>
            <Button
              size="sm" variant="secondary" disabled={!categoryId || pending} onClick={() => settle(false)}
              title="Files this group by hand and writes no rule"
            >
              Just these {current.count.toLocaleString()}
            </Button>
          </div>
          {compact ? (
            upNext[0] && (
              <p data-slot="review-next" className="font-mono text-[11.5px] tracking-tight text-muted-foreground">
                Next: {upNext[0].merchant}, {upNext[0].count.toLocaleString()} {upNext[0].count === 1 ? "row" : "rows"}
              </p>
            )
          ) : (
            <p className="text-[12px] text-muted-foreground">
              "Just these" files this group by hand and writes no rule. "These and future ones" also writes a rule
              for “{current.merchant}” that files any later transaction mentioning it.
            </p>
          )}
        </div>
      ) : (
        <Button size="sm" variant="secondary" onClick={showSkipped}>Show them again</Button>
      )}
    </Section>
  );
}
