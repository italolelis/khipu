"use client";

import { useMemo, useState, useTransition } from "react";
import { Lightbulb, ListChecks, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Assist } from "@/components/ui/assist";
import { Callout, Empty, Section } from "@/components/ui/section";
import { Dt } from "@/components/ui/date-text";
import { Money } from "@/components/ui/money";
import { CategoryPicker } from "@/components/category-picker";
import { confirmModelRule, discardModelRule, reviseModelRule, settleGroup } from "@/app/transactions/actions";
import { resolveHeldAction, sortUncategorisedAction } from "@/app/ai/actions";
import { isSpend } from "@/lib/buckets";
import { useRefresh } from "@/lib/use-refresh";

/* ---------------------------------------------------------------------------
   Transactions' Review tab (khipu-private#414): what has no Category yet, a merchant at a time.

   THE FIGURE IS THE QUEUE'S ROW COUNT, which is the number on the tab and the
   number the ledger's hero quotes (one query, `getNeedsReview`). Zero is said in
   words as well as a 0: "nothing to review" is an answer, and a blank or a dash
   would read as "could not tell".

   UP NEXT WITHOUT JUMPING. The server orders groups totally (biggest queue, then
   key), so the list does not shuffle between reads. This component keeps one
   thing: the keys the reader skipped this visit. The current group is the first
   not skipped; settling one makes the server drop it, and the next simply becomes
   current. Nothing is reordered by clicking.

   TWO BUTTONS, AND THE DIFFERENCE IS WRITTEN ON THEM. "Just these" files this
   group's rows by hand and writes no Rule. "These and future ones" writes a Rule
   in the reader's name and applies it, so a later import from the merchant is
   filed without being asked. The Rule matches the merchant text anywhere in a
   description or counterparty, so the button says so rather than hiding it.

   MODEL RULES (khipu-private#418, ADR-0031). A Rule the model wrote on its own files rows
   before anyone looked, so it is listed here with what it filed (count and money,
   per currency) until the reader acts: confirm it, move it to another Category
   (which confirms it), or delete it (its rows go back to the queue below). The
   figure counts these too, so a Rule that left no row uncategorised still shows
   up as work. "Sort what's left" asks the model for more; it says first that what
   it writes is unconfirmed and lands in this list.

   THE CATEGORIES OFFERED FOLLOW THE SIGN of the group's total, as the ledger's
   picker does: a salary filed under Groceries lands on the wrong side of the
   cashflow and still looks ordinary.
--------------------------------------------------------------------------- */

export type ModelRuleView = {
  ruleId: number; pattern: string; categoryName: string | null;
  filed: Array<{ currency: string; count: number; total: number }>;
};

/** A pattern the model proposed and was not allowed to write itself (`HeldProposal`). */
export type HeldProposalView = {
  pattern: string; category: string; confidence: "high" | "medium" | "low"; reason: string;
};

export type ReviewGroupView = {
  merchantKey: string; merchant: string; currency: string;
  count: number; first: string; last: string; total: number;
};
type Cat = { id: string; name: string; bucket: string; parentId?: string | null };

function ModelRuleRow({ rule, categories, disabled, onDone }: {
  rule: ModelRuleView; categories: Cat[]; disabled: boolean;
  onDone: (r: { ok: boolean; message: string }) => void;
}) {
  const [choice, setChoice] = useState("");
  const [pending, start] = useTransition();
  const refresh = useRefresh();
  const total = rule.filed.reduce((n, f) => n + f.total, 0);
  const offered = rule.filed.length > 0
    ? categories.filter((c) => (total < 0) === isSpend(c.bucket))
    : categories;
  const run = (go: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => { const r = await go(); onDone(r); if (r.ok) refresh(); });
  const busy = pending || disabled;
  return (
    <li className="flex flex-col gap-2 py-3" data-record data-slot="model-rule" data-rule-id={rule.ruleId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-[13px]">
          <span className="font-medium">“{rule.pattern}”</span>
          <span className="text-muted-foreground"> files under {rule.categoryName ?? "no category"}</span>
        </span>
        <span className="text-[12px] text-muted-foreground">
          {rule.filed.length === 0 ? "nothing filed yet" : rule.filed.map((f, i) => (
            <span key={f.currency}>{i > 0 && " · "}{f.count.toLocaleString()} filed, <Money n={f.total} currency={f.currency} decimals /></span>
          ))}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <CategoryPicker
          label="Move to category" value={choice} onChange={setChoice}
          categories={offered} disabled={busy}
          leading={[{ value: "", label: "Keep category" }]}
          className="h-8 w-48 px-2 text-[12px]"
        />
        {choice ? (
          <Button size="sm" disabled={busy} onClick={() => run(() => reviseModelRule(rule.ruleId, choice))}>
            Move and confirm
          </Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => run(() => confirmModelRule(rule.ruleId))}>
            Confirm
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => discardModelRule(rule.ruleId))}>
          Delete rule
        </Button>
      </div>
    </li>
  );
}

function HeldRow({ proposal, disabled, onDone }: {
  proposal: HeldProposalView; disabled: boolean; onDone: (r: { ok: boolean; message: string }) => void;
}) {
  const [pending, start] = useTransition();
  const refresh = useRefresh();
  const run = (approve: boolean) =>
    start(async () => { const r = await resolveHeldAction([proposal.pattern], approve); onDone(r); if (r.ok) refresh(); });
  const busy = pending || disabled;
  return (
    <li className="flex flex-col gap-2 py-3" data-record data-slot="held-proposal">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-[13px]">
          <span className="font-medium">“{proposal.pattern}”</span>
          <span className="text-muted-foreground"> would file under {proposal.category}</span>
        </span>
        <span className="text-[12px] text-muted-foreground">{proposal.reason}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy} onClick={() => run(true)}>Approve as my rule</Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(false)}>Dismiss</Button>
      </div>
    </li>
  );
}

export function TransactionsReview({
  groups, groupCount, rowCount, categories, reviewCount, modelRules, held, aiConnected,
}: {
  groups: ReviewGroupView[];
  groupCount: number;
  rowCount: number;
  categories: Cat[];
  /** Uncategorised Transactions plus model Rules to confirm: the tab's figure. */
  reviewCount: number;
  modelRules: ModelRuleView[];
  /** What the last sort held back; nothing is written until the reader approves one. */
  held: HeldProposalView[];
  aiConnected: boolean;
}) {
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  /** The group the reader jumped to from "Up next"; null means the server's order. */
  const [focus, setFocus] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState("");
  const [flash, setFlash] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();
  const [sorting, startSort] = useTransition();
  const refresh = useRefresh();

  const idOf = (g: ReviewGroupView) => `${g.merchantKey}\u0000${g.currency}`;
  const queue = useMemo(() => groups.filter((g) => !skipped.has(idOf(g))), [groups, skipped]);
  const current = (focus ? queue.find((g) => idOf(g) === focus) : undefined) ?? queue[0];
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
    setSkipped(new Set(skipped).add(idOf(current)));
    setFocus(null);
    setCategoryId("");
  };

  return (
    <Page
      hero={
        <Hero
          label="Needs review"
          value={reviewCount.toLocaleString()}
          note={reviewCount === 0
            ? "Nothing to review: every transaction is filed and every rule confirmed."
            : [
                rowCount > 0 && `${rowCount.toLocaleString()} ${rowCount === 1 ? "transaction has" : "transactions have"} no Category, across ${groupCount.toLocaleString()} merchant${groupCount === 1 ? "" : "s"}`,
                modelRules.length > 0 && `${modelRules.length.toLocaleString()} ${modelRules.length === 1 ? "rule" : "rules"} written by the model to confirm`,
              ].filter(Boolean).join(" · ")}
        />
      }
      assist={rowCount > 0 && (
        <Assist
          title="Sort what's left" connected={aiConnected}
          promise="Asks your model to write rules for the merchants still uncategorised; only merchant names are sent. A rule it is sure of files its matching rows now and appears below as a rule to confirm, which you can move or delete. Anything less certain is held back, and no category you set by hand changes."
          action={{
            label: sorting ? "Sorting" : "Sort what's left",
            pending: sorting,
            onClick: () => startSort(async () => {
              const r = await sortUncategorisedAction();
              setFlash({ ok: r.ok, message: r.message });
              if (r.ok) refresh();
            }),
          }}
        />
      )}
      notices={flash ? <Callout variant={flash.ok ? "info" : "warn"}>{flash.message}</Callout> : undefined}
    >
      {modelRules.length > 0 && (
        <Section
          title="Rules to confirm" icon={ShieldCheck}
          description="The model wrote these and filed rows with them. Confirm, move to another category, or delete (its rows go back to the queue)."
        >
          <ul className="flex flex-col divide-y divide-border">
            {modelRules.map((r) => (
              <ModelRuleRow key={r.ruleId} rule={r} categories={categories} disabled={pending || sorting} onDone={setFlash} />
            ))}
          </ul>
        </Section>
      )}

      {held.length > 0 && (
        <Section
          title="Held for your approval" icon={Lightbulb}
          description="Patterns the model proposed but may not write itself: too broad, or they would re-file something already categorised. Approving writes a rule in your name."
        >
          <ul className="flex flex-col divide-y divide-border">
            {held.map((h) => (
              <HeldRow key={h.pattern} proposal={h} disabled={pending || sorting} onDone={setFlash} />
            ))}
          </ul>
        </Section>
      )}

      {rowCount === 0 ? (
        reviewCount === 0 && <Empty>Nothing to review. A new import that leaves rows without a Category will queue them here.</Empty>
      ) : (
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
                <Button size="sm" variant="secondary" disabled={!categoryId || pending} onClick={() => settle(false)}>
                  Just these {current.count.toLocaleString()}
                </Button>
                <Button size="sm" disabled={!categoryId || pending} onClick={() => settle(true)}>
                  These and future ones
                </Button>
              </div>
              <p className="text-[12px] text-muted-foreground">
                "Just these" files this group by hand and writes no rule. "These and future ones" also writes a rule
                for “{current.merchant}” that files any later transaction mentioning it.
              </p>
            </div>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => setSkipped(new Set())}>Show them again</Button>
          )}
        </Section>
      )}

      {upNext.length > 0 && (
        <Section title="Up next" description={`${Math.max(groupCount - 1, 0).toLocaleString()} more merchants after this one`}>
          <ol className="flex flex-col divide-y divide-border text-[13px]">
            {upNext.map((g) => (
              <li key={idOf(g)} className="py-0.5" data-record>
                {/* A button, not a link: choosing a group is state on this page, and it
                    changes nothing in the data. */}
                <button
                  type="button" data-slot="up-next-pick" disabled={pending}
                  onClick={() => { setFocus(idOf(g)); setCategoryId(""); }}
                  className="flex w-full items-center justify-between gap-3 rounded px-1 py-1 text-left hover:bg-surface-2"
                >
                  <span className="truncate">{g.merchant}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {g.count.toLocaleString()} · <Money n={g.total} currency={g.currency} />
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </Page>
  );
}
