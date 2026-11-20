"use client";
import { useState, useTransition } from "react";
import {
  AlertTriangle, ChevronDown, ChevronUp, CornerDownRight, Loader2, Merge, Plus, Trash2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Editable } from "@/components/ui/editable";
import { CategoryPicker } from "@/components/category-picker";
import {
  addCategory, applyMerge, previewBucket, previewMerge, previewParent,
  renameCategory, reorder, reparent,
} from "@/app/categories/actions";
import type { BucketMove, CategoryImpact, CategoryRow } from "@/lib/categories";
import {
  canReparent, canTakeChildren, childrenOf, flatten, PARENTS_PER_PAGE, pageByTopLevel,
  parentIn,
} from "@/lib/category-tree";
import { Money } from "@/components/ui/money";
import { BUCKET_OPTIONS, bucketLabel } from "@/lib/buckets";

const field =
  "rounded-lg border border-border bg-background px-2.5 py-1.5 text-[13px] " +
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";



/* ---------------------------------------------------------------------------
   Categories.

   The destructive operations are two-step by construction: nothing is removed
   until an impact summary has been shown and confirmed. That is not politeness
   — a category is the join between thousands of categorised transactions, a
   ruleset approved one decision at a time, and a budget, and the old behaviour
   took the rules with it silently.

   THE BUDGET COLUMN IS NOT HERE. It was, and then the Budget tab grew a
   category-by-category table of its own, which left two editors for one
   number on two screens with no indication they were the same field — the
   kind of duplication where one of them eventually stops writing and nobody
   notices for a month. This table owns what a category IS: its name, its
   bucket, its order, and whether it exists. What it costs is a budget, and
   budgets live on the Budget tab beside what was actually spent, which is the
   only place the figure can be judged.

   Delete and merge are the SAME operation with a different destination, and
   they are presented that way. "Delete" without asking where the history goes
   is the option that quietly loses the most.

   IT READS AS A LIST AND EDITS AS A FORM. Every cell was a live control, which
   at thirty categories meant sixty dropdowns and a Parent column that said
   "— top level —" thirty times, because almost nothing has a parent yet. The
   values are text now; a click on one produces its control. See `Editable`.

   A CATEGORY MAY NOW HAVE A PARENT, one level deep, and this screen is where a
   reader makes that so. Two of the controls here can re-bucket history — giving
   a Category a parent in another Bucket, and changing a parent's Bucket under
   its children — so both go through the same two-step the destructive
   operations already keep: a preview that names the figures, then the apply.
   What is LEGAL is not decided here. `lib/category-tree.ts` owns that, and this
   file asks it rather than reimplementing it, which is why the parent dropdown
   can offer only moves that will succeed instead of offering all of them and
   apologising afterwards.
--------------------------------------------------------------------------- */

/**
 * Every Category this one could legally move under.
 *
 * EXPORTED SO IT CAN BE ASSERTED. The dropdown it fills only exists after a
 * click, so a server render cannot see it — and "offers only moves that will
 * succeed" is the rule worth pinning, not the markup around it. Offering the
 * illegal ones and refusing afterwards teaches a reader the shape of the tree
 * one failure at a time.
 */
export const legalParentsFor = (rows: CategoryRow[], id: string): CategoryRow[] =>
  rows.filter((r) => canReparent(rows, id, r.id).ok);

/** The rows at one level: the top-level ones, or one parent's children. */
const siblingsOf = (rows: CategoryRow[], parentId: string | null): CategoryRow[] =>
  parentId === null
    ? flatten(rows).filter((f) => f.depth === 0).map((f) => f.category)
    : childrenOf(rows, parentId);

/**
 * The whole list, depth-first, with one level's order replaced.
 *
 * DEPTH-FIRST BECAUSE `sort_order` IS ONE FLAT SEQUENCE. `reorderCategories`
 * writes 1..n over whatever it is sent, and the tree is rebuilt from
 * `parent_id` rather than from the numbers — so a parent immediately followed
 * by its own children is what keeps the saved order and the drawn order the
 * same thing.
 */
function depthFirst(
  rows: CategoryRow[], parentId: string | null, swapped: CategoryRow[],
): CategoryRow[] {
  const tops = parentId === null ? swapped : siblingsOf(rows, null);
  return tops.flatMap((p) => [
    p,
    ...(p.id === parentId ? swapped : childrenOf(rows, p.id)),
  ]);
}

export function CategoriesTable({ initial }: { initial: CategoryRow[] }) {
  const [rows, setRows] = useState(initial);
  const [page, setPage] = useState(0);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState<
    { fromIds: string[]; intoId: string | null; impact: CategoryImpact } | null
  >(null);
  const [adding, setAdding] = useState(false);
  /* A bucket move waiting to be confirmed, and the call that applies it. */
  const [moving, setMoving] = useState<{ move: BucketMove; apply: () => void } | null>(null);

  /* PAGED ON THE TOP LEVEL, so a parent is never separated from its children by a
     page boundary. `flatten` still defines the order; `pageByTopLevel` cuts it —
     and it is shared with Budget, which had the same defect for the same reason
     and would otherwise have grown a second copy of this. */
  const { shown: tree, pages, at, tops } = pageByTopLevel(flatten(rows), page, PARENTS_PER_PAGE);

  const refresh = (r: { ok: boolean; message: string }) => {
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok) start(async () => setRows(await (await import("@/app/categories/actions")).categories()));
  };

  /* Ask first. `previewMerge` is a read; nothing has changed yet. */
  const ask = (fromIds: string[], intoId: string | null) =>
    start(async () => setConfirming({ fromIds, intoId, impact: await previewMerge(fromIds, intoId) }));

  /**
   * Swap with the neighbour AT THE SAME LEVEL, under the same parent.
   *
   * Moving across the flattened list instead would let the first child step
   * above its own parent, which is not a reorder — it is a promotion nobody
   * asked for, done by an arrow key.
   */
  const move = (id: string, dir: -1 | 1) => {
    const me = rows.find((r) => r.id === id);
    if (!me) return;
    const siblings = siblingsOf(rows, me.parentId);
    const i = siblings.findIndex((r) => r.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= siblings.length) return;

    const swapped = [...siblings];
    [swapped[i], swapped[j]] = [swapped[j]!, swapped[i]!];

    const next = depthFirst(rows, me.parentId, swapped);
    setRows(next);

    /* FOLLOW THE ROW TO ITS PAGE, because otherwise the one thing the reader acted
       on is the one thing they can no longer see. Moving the tenth top-level
       category down swaps it with the eleventh, which is on the next page — so the
       row vanished and an unrelated one took its place, with nothing on screen
       saying anything had happened. The arrows deliberately bound at the ends of a
       LEVEL rather than of a page (see the note beside `siblings` below), which is
       right and is exactly what makes this necessary.

       ONLY FOR A TOP-LEVEL MOVE. A child moves within its parent's group and the
       group is never split across a boundary, so the page it is on cannot change. */
    if (me.parentId === null) {
      const to = next.filter((r) => r.parentId === null).findIndex((r) => r.id === id);
      if (to >= 0) setPage(Math.floor(to / PARENTS_PER_PAGE));
    }

    start(async () => { await reorder(next.map((r) => r.id)); });
  };

  /** Preview first; apply only when nothing re-buckets, or once confirmed. */
  const askBucketMove = (preview: Promise<BucketMove>, apply: () => Promise<void>) =>
    start(async () => {
      const m = await preview;
      if (m.refused) { setMsg({ ok: false, text: m.refused }); return; }
      if (m.from === m.to) { await apply(); return; }
      setMoving({ move: m, apply: () => start(async () => { setMoving(null); await apply(); }) });
    });

  const changeParent = (id: string, parentId: string | null) =>
    askBucketMove(previewParent(id, parentId), async () => refresh(await reparent(id, parentId)));

  const changeBucket = (id: string, bucket: string) =>
    askBucketMove(previewBucket(id, bucket),
      async () => refresh(await renameCategory(id, { bucket })));

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-[13px]">
          <thead>
            <tr className="border-b border-border text-left text-[11.5px] text-muted-foreground">
              <th className="w-8 py-2" />
              <th className="py-2 font-medium">Category</th>
              <th className="py-2 font-medium">Parent</th>
              <th className="py-2 font-medium">Bucket</th>
              <th className="py-2 text-right font-medium">Transactions</th>
              <th className="py-2 text-right font-medium">Rules</th>
              <th className="w-24 py-2" />
            </tr>
          </thead>
          <tbody>
            {tree.map(({ category: c, depth }) => {
              /* ALL THE SIBLINGS, NOT THE PAGE'S. The up and down arrows bound at
                 the ends of a LEVEL, so they have to see the level — reading the
                 page instead would disable the arrow on the last row of page one
                 and claim it was the last of its kind. The consequence is that
                 moving a parent past a boundary sends it to the next page, which
                 is the honest outcome: the order changed, and the page is a window
                 on the order rather than a container. */
              const siblings = siblingsOf(rows, c.parentId);
              const at = siblings.findIndex((r) => r.id === c.id);
              const parent = parentIn(rows, c);

              return (
              <tr key={c.id} className="group border-b border-border/60"
                data-slot="category-row" data-id={c.id} data-depth={depth}>
                <td className="py-1">
                  {/* Only drawn for the row the pointer is on. Sixty arrows down
                      the page is a texture, not an affordance. */}
                  <div className="flex flex-col opacity-0 transition-opacity
                    group-focus-within:opacity-100 group-hover:opacity-100">
                    <button type="button" aria-label={`Move ${c.name} up`}
                      disabled={at === 0 || pending}
                      onClick={() => move(c.id, -1)}
                      className="text-muted-foreground hover:text-foreground disabled:opacity-25">
                      <ChevronUp className="size-3" />
                    </button>
                    <button type="button" aria-label={`Move ${c.name} down`}
                      disabled={at === siblings.length - 1 || pending} onClick={() => move(c.id, 1)}
                      className="text-muted-foreground hover:text-foreground disabled:opacity-25">
                      <ChevronDown className="size-3" />
                    </button>
                  </div>
                </td>

                <td className="py-1 pr-3">
                  <div className="flex items-center gap-1.5" style={{ paddingLeft: depth * 18 }}>
                    {depth === 1 && (
                      <CornerDownRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                    )}
                    <Editable
                      slot="name" label={`Name of ${c.name}`} value={c.name} disabled={pending}
                      render={(done) => (
                        <input
                          defaultValue={c.name} autoFocus
                          className={`${field} w-full max-w-[240px]`}
                          aria-label={`Name of ${c.name}`}
                          onKeyDown={(e) => { if (e.key === "Escape") done(); }}
                          onBlur={(e) => {
                            done();
                            if (e.target.value.trim() && e.target.value !== c.name) {
                              start(async () => refresh(
                                await renameCategory(c.id, { name: e.target.value })));
                            }
                          }}
                        />
                      )}
                    />
                  </div>
                </td>

                <td className="py-1 pr-3">
                  <Editable
                    slot="parent" label={`Parent of ${c.name}`} disabled={pending}
                    value={parent?.name ?? null}
                    render={(done) => (
                      <select
                        autoFocus value={c.parentId ?? ""} className={field}
                        aria-label={`Parent of ${c.name}`}
                        onBlur={done}
                        onChange={(e) => { done(); changeParent(c.id, e.target.value || null); }}
                      >
                        <option value="">— top level —</option>
                        {/* Only moves that will succeed. Offering the rest and
                            refusing afterwards teaches the rule one failure at
                            a time. Computed on open, not for all thirty rows. */}
                        {legalParentsFor(rows, c.id)
                          .map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </select>
                    )}
                  />
                </td>

                <td className="py-1 pr-3">
                  {/* A SUBCATEGORY'S BUCKET IS ITS PARENT'S, so it is not a
                      control at all — a disabled dropdown invites a click that
                      does nothing. The mark carries the explanation instead. */}
                  {parent ? (
                    <span className="text-muted-foreground" data-slot="bucket"
                      title={`Follows ${parent.name}.`}>
                      {bucketLabel(c.bucket)}
                      <abbr className="ml-0.5 cursor-help text-[var(--chart-4)] no-underline"
                        title={`Follows ${parent.name}, because a subcategory shares its parent's bucket.`}
                      >*</abbr>
                    </span>
                  ) : (
                    <Editable
                      slot="bucket" label={`Bucket of ${c.name}`} value={bucketLabel(c.bucket)}
                      disabled={pending}
                      render={(done) => (
                        <select
                          autoFocus value={c.bucket} className={field}
                          aria-label={`Bucket of ${c.name}`}
                          onBlur={done}
                          onChange={(e) => { done(); changeBucket(c.id, e.target.value); }}
                        >
                          {BUCKET_OPTIONS.map((b) => (
                            <option key={b.value} value={b.value}>{b.label}</option>
                          ))}
                        </select>
                      )}
                    />
                  )}
                </td>

                <td className="py-1 pr-3 text-right tabular-nums text-muted-foreground">
                  {c.transactions.toLocaleString()}
                </td>
                <td className="py-1 pr-3 text-right tabular-nums text-muted-foreground">
                  {c.rules || "—"}
                </td>

                <td className="py-1">
                  <div className="flex justify-end gap-1 opacity-0 transition-opacity
                    group-focus-within:opacity-100 group-hover:opacity-100">
                    <Button variant="ghost" size="icon" disabled={pending}
                      aria-label={`Merge ${c.name} into another category`}
                      onClick={() => ask([c.id], rows.find((r) => r.id !== c.id)?.id ?? null)}>
                      <Merge className="size-3.5" />
                    </Button>
                    <Button variant="ghost" size="icon" disabled={pending}
                      aria-label={`Delete ${c.name}`} onClick={() => ask([c.id], null)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* ONLY WHERE THERE IS MORE THAN ONE PAGE. A pager under a table that fits
          is furniture, and this table fits for most readers — 31 parents is a lot
          of categories.

          THE ACCESSIBLE NAMES MATCH `DataTable`'s on purpose. Two pagers in one
          app answering to two different labels is the drift the design system
          exists to stop, and the browser suite already navigates by these. */}
      {pages > 1 && (
        <div className="flex items-center gap-3 text-[11.5px] text-muted-foreground">
          <button
            type="button" aria-label="Previous page" disabled={at === 0}
            onClick={() => setPage(at - 1)}
            className="rounded border border-border px-2 py-0.5 hover:bg-accent disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button" aria-label="Next page" disabled={at >= pages - 1}
            onClick={() => setPage(at + 1)}
            className="rounded border border-border px-2 py-0.5 hover:bg-accent disabled:opacity-40"
          >
            Next
          </button>
          {/* IN PARENTS, AND IT SAYS SO. "showing 1–10 of 31" beside a table
              drawing thirteen rows would be a figure contradicting the screen. */}
          <span className="tnum">
            {at * PARENTS_PER_PAGE + 1}–{Math.min((at + 1) * PARENTS_PER_PAGE, tops)}
            {" "}of {tops} top-level categories
          </span>
        </div>
      )}

      {confirming && (
        <ConfirmMerge
          state={confirming} rows={rows} pending={pending}
          onCancel={() => setConfirming(null)}
          onChangeTarget={(intoId) => ask(confirming.fromIds, intoId)}
          onConfirm={() => start(async () => {
            const r = await applyMerge(confirming.fromIds, confirming.intoId);
            setConfirming(null);
            refresh(r);
          })}
        />
      )}

      {moving && (
        <ConfirmBucketMove
          move={moving.move} pending={pending}
          onCancel={() => setMoving(null)} onConfirm={moving.apply}
        />
      )}

      {!adding ? (
        <Button size="sm" variant="secondary" className="w-fit" onClick={() => setAdding(true)}>
          <Plus className="size-3.5" /> New category
        </Button>
      ) : (
        <AddCategory
          rows={rows} pending={pending}
          onCancel={() => setAdding(false)}
          onAdd={(name, bucket, parentId) => start(async () => {
            const r = await addCategory(name, bucket, parentId);
            if (r.ok) setAdding(false);
            refresh(r);
          })}
        />
      )}

      {msg && (
        <p className={`text-[12px] ${msg.ok ? "text-[var(--pos)]" : "text-destructive"}`}>{msg.text}</p>
      )}
    </div>
  );
}

/**
 * The half that says what will happen, before the half that does it.
 *
 * A PARENT'S CHILDREN ARE THE CASE THE PROMISE DID NOT COVER. "Nothing is lost
 * by accident" was true of the transactions, the rules and the budget, and said
 * nothing at all about the Subcategories — which a delete promotes and a merge
 * re-parents, so a reader deleting a parent with four children under it could
 * not tell from this dialog whether it was about to remove one Category or
 * five. Both outcomes are fine; being unable to read which is not.
 *
 * EXPORTED FOR ITS TEST, deliberately. It opens only after a click and an
 * impact query, so no server render reaches it and khipu-private#70 asserted its picker's
 * props instead. What this ticket adds is prose rather than props, and prose is
 * only checkable as markup — see `__tests__/categories-merge-preview`.
 */
export function ConfirmMerge({
  state, rows, pending, onCancel, onConfirm, onChangeTarget,
}: {
  state: { fromIds: string[]; intoId: string | null; impact: CategoryImpact };
  rows: CategoryRow[];
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  onChangeTarget: (intoId: string | null) => void;
}) {
  const { impact, fromIds, intoId } = state;
  const names = impact.from.map((c) => c.name).join(", ") || "this category";

  const kids = impact.children;
  const one = kids.length === 1;
  /* The children that also change what their history COUNTS AS. Their bucket is
     a copy of the parent's, so merging into another Bucket re-buckets them —
     the same event the parent dropdown previews, and it has to read the same
     here as it does there. */
  const rebucketing = kids.filter((c) => c.bucket !== c.toBucket);

  return (
    <div data-slot="confirm-merge"
      className="flex flex-col gap-3 rounded-xl bg-surface-2 p-4">
      <p className="text-[13px] font-medium">Move the history of {names} where?</p>

      <label className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className="text-muted-foreground">Reassign to</span>
        {/* THE SIXTH PICKER, and the count of five in khipu-private#70 did not include it.
            Choosing where a merged category's history lands is choosing a
            Category, and it is the one that khipu-private#73 changes: with a hierarchy,
            merging a parent has to say what becomes of its children. */}
        <CategoryPicker
          className={field} value={intoId ?? ""} disabled={pending}
          onChange={(v) => onChangeTarget(v || null)}
          categories={rows.filter((r) => !fromIds.includes(r.id))}
          leading={[{ value: "", label: "Leave uncategorised" }]}
        />
      </label>

      <ul className="flex flex-col gap-1 text-[12px] text-muted-foreground">
        <li>
          <strong className="text-foreground tabular-nums">{impact.transactions.toLocaleString()}</strong>{" "}
          transactions move {impact.into ? `to ${impact.into.name}` : "to uncategorised"}.
        </li>
        <li>
          <strong className="text-foreground tabular-nums">{impact.rules}</strong>{" "}
          {impact.rules === 1 ? "rule follows" : "rules follow"} them
          {impact.into ? "" : ", and will stop assigning a category until you point them somewhere"}.
        </li>
        {/* THE SUBCATEGORIES SURVIVE, AND THAT IS THE SENTENCE. Their own
            history is named as a separate figure rather than added to the one
            above it: the parent's transactions RE-POINT at the destination,
            while the children's do not move category at all — the children do,
            and it goes with them. One total would make a delete claim more
            becomes uncategorised than does. */}
        {kids.length > 0 && (
          <li data-slot="merge-children">
            <strong className="text-foreground tabular-nums">{kids.length}</strong>{" "}
            {one ? "subcategory" : "subcategories"} — {kids.map((c) => c.name).join(", ")} —{" "}
            {one ? "moves" : "move"}{" "}
            {impact.childrenInto
              ? <>under <strong className="text-foreground">{impact.childrenInto.name}</strong></>
              : <>to top level and {one ? "keeps its" : "keep their"} own bucket</>}
            {" "}rather than being deleted. The history filed under {one ? "it" : "them"} (
            <strong className="text-foreground tabular-nums">
              {impact.childTransactions.toLocaleString()}
            </strong>{" "}
            {/* "The history … stays", not "the transactions … stay". The count is
                a parenthetical for exactly this reason: agreeing the verb with
                the FIGURE as well as with the number of children needs four
                agreements in one sentence, and the first draft got two of them
                wrong — "1 subcategory move to top level and keep their own
                bucket" shipped past a test that only looked for the word. */}
            {impact.childTransactions === 1 ? "transaction" : "transactions"}) stays where it is.
          </li>
        )}
        {rebucketing.map((c) => (
          <li key={c.id} data-slot="child-rebucket">
            <strong className="text-foreground">{c.name}</strong> moves from{" "}
            {bucketLabel(c.bucket)} to {bucketLabel(c.toBucket)}, so its{" "}
            <span className="tabular-nums">{c.transactions.toLocaleString()}</span>{" "}
            {c.transactions === 1 ? "transaction re-buckets" : "transactions re-bucket"} too.
          </li>
        ))}
        {impact.budgetsRemoved.map((b) => (
          <li key={b.name}>
            The <Money n={b.monthly} />/month budget on {b.name}{" "}
            {impact.budgetConflict
              ? `is dropped — ${impact.into?.name} already has one.`
              : impact.into ? `moves to ${impact.into.name}.` : "is removed."}
          </li>
        ))}
      </ul>

      {impact.warnings.map((w) => (
        <p key={w} className="flex items-start gap-1.5 text-[12px] text-[var(--chart-4)]">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden /> {w}
        </p>
      ))}

      {!impact.into && impact.transactions > 0 && (
        <p className="flex items-start gap-1.5 text-[12px] text-destructive">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
          Leaving {impact.transactions.toLocaleString()} transactions uncategorised removes them from
          every budget and trend. Pick a destination unless that is what you want.
        </p>
      )}

      <div className="flex gap-2">
        <Button size="sm" onClick={onConfirm}
          disabled={pending || impact.blocked}>
          {pending ? <><Loader2 className="size-3.5 animate-spin" /> Working…</> : "Do it"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={pending}>Cancel</Button>
      </div>
    </div>
  );
}


/**
 * The other half of a move that re-buckets history.
 *
 * SAME CONTRACT AS `ConfirmMerge`, for the same reason. Giving a Category a
 * parent in another Bucket, or changing a parent's Bucket under its children,
 * rewrites what past months COUNT AS — the fixed / variable split moves, and so
 * do the savings rate and the emergency runway that read it. Nothing on the
 * screen would say so afterwards, which is exactly the class of change that has
 * to be named before it happens rather than explained after.
 *
 * It is not shown when nothing re-buckets. Most moves are within one Bucket,
 * and a confirmation for an operation with no consequence is how readers learn
 * to dismiss the ones that have.
 */
function ConfirmBucketMove({
  move, pending, onCancel, onConfirm,
}: {
  move: BucketMove;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const many = move.moving.length > 1;

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-surface-2 p-4"
      data-slot="confirm-bucket-move">
      <p className="text-[13px] font-medium">
        This moves {many ? `${move.moving.length} categories` : move.moving[0]?.name} from{" "}
        {bucketLabel(move.from)} to {bucketLabel(move.to)}.
      </p>

      <ul className="flex flex-col gap-1 text-[12px] text-muted-foreground">
        {move.moving.map((m) => (
          <li key={m.id}>
            <strong className="text-foreground">{m.name}</strong>{" "}
            — <span className="tabular-nums">{m.transactions.toLocaleString()}</span>{" "}
            {m.transactions === 1 ? "transaction" : "transactions"}
          </li>
        ))}
      </ul>

      <p className="flex items-start gap-1.5 text-[12px] text-[var(--chart-4)]">
        <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
        Past months re-bucket, so the {bucketLabel(move.from).toLowerCase()} /{" "}
        {bucketLabel(move.to).toLowerCase()} split changes for history too — and with it the
        savings rate every month already showed.
      </p>

      <div className="flex gap-2">
        <Button size="sm" onClick={onConfirm} disabled={pending}>
          {pending ? <><Loader2 className="size-3.5 animate-spin" /> Working…</> : "Move them"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={pending}>Cancel</Button>
      </div>
    </div>
  );
}


/**
 * A new Category, optionally under a parent.
 *
 * CONTROLLED, BECAUSE THE BUCKET FOLLOWS THE PARENT. As two uncontrolled
 * selects this let a reader pick a parent in one Bucket and a Bucket of their
 * own, then silently discarded the second — the server takes the parent's, and
 * nothing said so. Creation is the exact moment khipu-private#71 names ("a Subcategory takes
 * its parent's Bucket on creation, and its Bucket control reflects that it is
 * not its own to set") and it was the one surface where the control reflected
 * nothing.
 *
 * A subcategory is created UNDER its parent rather than created and then moved,
 * because the move is the step that gets forgotten.
 */
function AddCategory({
  rows, pending, onAdd, onCancel,
}: {
  rows: CategoryRow[];
  pending: boolean;
  onAdd: (name: string, bucket: string, parentId: string | null) => void;
  onCancel: () => void;
}) {
  const [parentId, setParentId] = useState("");
  const [bucket, setBucket] = useState("variable");

  const parent = parentId ? rows.find((r) => r.id === parentId) ?? null : null;
  /* Asked, not decided here. A second answer to "who may take a child" is
     exactly what khipu-private#71's one-module rule forbids. */
  const canTake = rows.filter((r) => canTakeChildren(rows, r.id));

  return (
    <form
      data-slot="add-category"
      className="flex flex-wrap items-end gap-2"
      action={(fd) => onAdd(String(fd.get("name") ?? ""), bucket, parentId || null)}
    >
      <input name="name" required placeholder="Category name" className={field} autoFocus />

      <select
        value={parentId} disabled={pending} className={field} aria-label="Parent category"
        onChange={(e) => setParentId(e.target.value)}
      >
        <option value="">— top level —</option>
        {canTake.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>

      <select
        data-slot="new-bucket"
        value={parent ? parent.bucket : bucket}
        disabled={pending || Boolean(parent)}
        className={field}
        aria-label={parent ? `Bucket, set by ${parent.name}` : "Bucket"}
        onChange={(e) => setBucket(e.target.value)}
      >
        {BUCKET_OPTIONS.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
      </select>
      {parent && (
        <p className="w-full text-[11px] text-muted-foreground">
          Follows {parent.name}, because a subcategory shares its parent&apos;s bucket.
        </p>
      )}

      <Button size="sm" type="submit" disabled={pending}>Add</Button>
      <Button size="sm" type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
    </form>
  );
}
