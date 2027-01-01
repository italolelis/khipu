"use client";

import { useMemo, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { CategoryPicker } from "@/components/category-picker";
import { Swatch } from "@/components/charts/PartsBar";
import { settleGroup } from "@/app/transactions/actions";
import { bucketColor, isSpend } from "@/lib/buckets";
import { monthLabel } from "@/lib/format";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";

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

export function useReviewQueue(
  groups: ReviewGroupView[], categories: ReviewCat[],
  /** Category ids, the ones the reader files under most first (`getNeedsReview`'s `usual`). */
  usual: string[] = [],
) {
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

  const chips = useMemo(() => {
    const byId = new Map(offered.map((c) => [c.id, c]));
    return usual.flatMap((id) => byId.get(id) ?? []).slice(0, CHIPS);
  }, [offered, usual]);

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
    groups, current, upNext, offered, chips, categoryId, setCategoryId, flash, setFlash, pending,
    settle, skip, jumpTo, showSkipped,
  };
}

export type ReviewQueue = ReturnType<typeof useReviewQueue>;

/** At most this many Categories as buttons; the list under them has every one. */
const CHIPS = 4;

/**
 * One merchant and the question it asks.
 *
 * ON THE FIELD COLOUR, THE ONE PANEL IN THE APP THAT IS (ADR-0048): it is the only place a page
 * asks the reader for something, and the tint is what says "here" without a border or a heading
 * that explains itself.
 *
 * THE CATEGORIES YOU USE MOST ARE BUTTONS, so the usual answer is one press and the list is for
 * the rest. A button wears its Bucket's square, the mark the ledger's rows wear.
 */
export function ReviewCard({ queue, compact = false }: {
  queue: ReviewQueue;
  /**
   * The inline card on the All ledger. It drops the paragraph that explains the two
   * buttons (the Review tab keeps it) because the ledger's first screen is held to
   * a word budget, and the buttons carry the same distinction as a title.
   */
  compact?: boolean;
}) {
  const { current, offered, chips, categoryId, setCategoryId, pending, settle, skip, showSkipped } = queue;
  if (!current) {
    return (
      <Section className={PANEL} title="Skipped for now"
        description="You skipped every group on this page. Skipping only hides it until you reload.">
        <Button variant="outline" className="self-start" onClick={showSkipped}>Show them again</Button>
      </Section>
    );
  }
  const months = [...new Set([current.first, current.last].map((d) => monthLabel(d)))];
  const others = !chips.some((c) => c.id === categoryId);
  return (
    <Section
      className={PANEL}
      title={<>What is <span data-slot="review-merchant">{current.merchant}</span>?</>}
      description={<>
        {current.count.toLocaleString()} payment{current.count === 1 ? "" : "s"}, {months.join(" to ")}
      </>}
      actions={<span className="text-xl font-semibold tnum"><Money n={Math.abs(current.total)} currency={current.currency} decimals signed={current.total > 0} /></span>}
    >
      <div className="flex flex-col gap-6">
        <div role="group" aria-label="Category" className="flex flex-wrap items-center gap-2">
          {chips.map((c) => (
            <button key={c.id} type="button" disabled={pending} aria-pressed={categoryId === c.id}
              onClick={() => setCategoryId(categoryId === c.id ? "" : c.id)}
              className={cn(
                /* The ring is inside the box, so choosing one does not move the others. */
                "flex min-h-11 items-center gap-2 rounded-lg border bg-background px-4 py-2 text-base font-medium disabled:opacity-55",
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                categoryId === c.id ? "border-foreground font-semibold inset-ring inset-ring-foreground" : "border-border hover:bg-accent",
              )}>
              <Swatch color={bucketColor(c.bucket)} />{c.name}
            </button>
          ))}
          <CategoryPicker
            label="All categories" value={others ? categoryId : ""} onChange={setCategoryId}
            categories={offered} disabled={pending}
            leading={[{ value: "", label: chips.length ? "All categories" : "Choose a category" }]}
            className={cn("min-h-11 max-w-full rounded-lg border bg-background px-3 text-base font-medium",
              others && categoryId ? "border-foreground inset-ring inset-ring-foreground" : "border-border")}
          />
        </div>
        <div className="flex flex-wrap gap-2 max-sm:flex-col">
          <Button
            disabled={!categoryId || pending} onClick={() => settle(true)}
            title={`Files these and writes a rule for “${current.merchant}” that files any later transaction mentioning it`}
          >
            Categorise these and future ones
          </Button>
          <Button
            variant="outline" disabled={!categoryId || pending} onClick={() => settle(false)}
            title="Files this group by hand and writes no rule"
          >
            {current.count === 1 ? "Just this one" : `Just these ${current.count.toLocaleString()}`}
          </Button>
          <Button variant="outline" onClick={skip} disabled={pending}>Skip</Button>
        </div>
        {!compact && (
          <p className="max-w-[62ch] text-base text-pretty text-muted-foreground">
            “Just these” categorises this group by hand and writes no rule. “These and future ones” also writes a rule
            for “{current.merchant}” that files any later transaction mentioning it.
          </p>
        )}
      </div>
    </Section>
  );
}

const PANEL = "rounded-xl bg-surface-2 p-4 sm:p-6";

/** Past this many merchants a bar each is a comb and not a count. */
const MAX_STEPS = 12;

/** How far through the queue the reader is: a bar for each merchant, as long as its share of the rows. */
export function QueueSteps({ queue, merchants }: {
  queue: ReviewQueue;
  /** Merchants in the whole queue; the groups on hand are a window of it. */
  merchants: number;
}) {
  const { current, groups } = queue;
  if (!current || merchants < 2) return null;
  const at = groups.indexOf(current);
  return (
    <div className="flex max-w-[336px] flex-col gap-2" data-slot="queue-steps">
      {merchants <= MAX_STEPS && groups.length === merchants && (
        <div aria-hidden className="flex gap-1">
          {groups.map((g, i) => (
            <span key={reviewGroupId(g)} className={cn("h-2 rounded-sm", i === at ? "bg-brand" : "bg-border")}
              style={{ flex: `${g.count} 1 0` }} />
          ))}
        </div>
      )}
      <span className="text-sm text-muted-foreground tnum">Merchant {at + 1} of {merchants.toLocaleString()}</span>
    </div>
  );
}
