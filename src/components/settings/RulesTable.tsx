"use client";
import { useState, useTransition } from "react";
import { AlertTriangle, Loader2, Plus, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CategoryPicker } from "@/components/category-picker";
import { DataTable } from "@/components/ui/data-table";
import { Editable } from "@/components/ui/editable";
import { Section } from "@/components/ui/section";
import {
  applyRulesToHistory, previewRuleDelete, removeRule, upsertRule, validatePattern,
} from "@/app/rules/actions";
import type { RuleImpact } from "@/lib/rules";
import { bucketLabel } from "@/lib/buckets";
import { useRefresh } from "@/lib/use-refresh";

/* ---------------------------------------------------------------------------
   The ruleset, and — at last — a way to change it.

   THIS TABLE USED TO BE READ-ONLY, and said so: "Edit with `npm run rules`,
   then `npm run rules -- apply`". That script offers `add` and `apply` and has
   never offered edit or delete, so the help text pointed at a route that did
   not exist. A pattern typed slightly wrong was permanent short of opening the
   database, and the only way round it was a second rule at a lower priority —
   which is how a ruleset of 141 becomes one nobody can read.

   A RULE IS A BULK EDIT OF HISTORY, not a setting. It files every transaction
   already imported, so saving one moves figures on every screen. That is why
   every write here reports how many transactions changed hands, and why delete
   shows what it will release BEFORE it releases it — the same two-step the
   categories table above keeps, for the same reason.

   THE PATTERN IS THE DANGEROUS FIELD. `matches()` catches a malformed regex and
   treats it as no match, deliberately, so one bad rule cannot break an import.
   In an editor that would mean a typo saving cleanly and matching nothing for
   ever, indistinguishable from a rule whose merchant has not turned up yet — so
   the pattern is checked as it is typed, and refused before it can be saved.
--------------------------------------------------------------------------- */

export type RuleRow = {
  id: number; priority: number; pattern: string;
  categoryId: string | null;
  category: string | null; bucket: string | null; marksInternal: boolean;
  /** `reader` | `model`, and whether the reader has confirmed it (ADR-0031). */
  author: string; confirmed: boolean;
};

export type PickerCategory = {
  id: string; name: string; bucket: string; parentId: string | null; sortOrder?: number;
};

type Draft = {
  id: number | null;
  pattern: string;
  categoryId: string;
  priority: string;
  marksInternal: boolean;
};

/** The value the category cell uses for "this was never spending". */
const INTERNAL = "\u0000internal";

const field =
  "rounded-lg border border-border bg-background px-2.5 py-1.5 text-[13px] " +
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

const blank = (): Draft =>
  ({ id: null, pattern: "", categoryId: "", priority: "100", marksInternal: false });

const of = (r: RuleRow): Draft => ({
  id: r.id, pattern: r.pattern, categoryId: r.categoryId ?? "",
  priority: String(r.priority), marksInternal: r.marksInternal,
});

export function RulesTable({
  rules, txCount, categories, drift, driftFailed = false, onWrote,
}: {
  rules: RuleRow[];
  txCount: number;
  categories: PickerCategory[];
  /**
   * How many transactions currently disagree with the ruleset, or null while
   * that is still being worked out.
   *
   * NULLABLE SINCE khipu-private#188, BECAUSE THE PAGE NO LONGER KNOWS IT. Walking 150 rules
   * over 10,000 transactions cost 202 ms of a 350 ms configuration page, paid
   * on every visit whichever panel the reader opened — so it is fetched by the
   * panel that shows it, and arrives after the table does. Null is "not yet",
   * which draws nothing; a zero is an answer and draws nothing for a different
   * reason. `driftFailed` is the third state and is the one that has to speak.
   */
  drift: number | null;
  /** The check could not be made. Said out loud, because it is not a zero. */
  driftFailed?: boolean;
  /**
   * Called after any write that landed, so an owner of deferred figures can
   * re-read them.
   *
   * `useRefresh` RE-RUNS THE SERVER COMPONENTS AND NOT THIS FETCH. Every write
   * in this table moves the drift — re-applying history is nothing but moving
   * it — and a figure left over from before the click is the quiet kind of
   * wrong `use-refresh.ts` was written about.
   */
  onWrote?: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<{ id: number; impact: RuleImpact } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const refresh = useRefresh();

  const done = (r: { ok: boolean; message: string }) => {
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok) { setAdding(false); setConfirming(null); refresh(); onWrote?.(); }
  };

  const save = (id: number | null, patch: Partial<Draft>, base: Draft) =>
    start(async () => done(await upsertRule(id, {
      pattern: (patch.pattern ?? base.pattern).trim(),
      categoryId: (patch.categoryId ?? base.categoryId) || null,
      priority: Number(patch.priority ?? base.priority),
      marksInternal: patch.marksInternal ?? base.marksInternal,
    })));

  /* Ask first. `previewRuleDelete` is a read; nothing has changed yet. */
  const ask = (id: number) =>
    start(async () => setConfirming({ id, impact: await previewRuleDelete(id) }));

  return (
    <Section
      title="Categorisation rules"
      badges={
        <>
          <Badge variant="secondary">{rules.length}</Badge>
          <Badge variant="outline">{txCount.toLocaleString()} transactions</Badge>
        </>
      }
      description={
        <>
          A category set by hand is never overwritten by a rule. Rules are retroactive —
          saving one re-files every transaction already imported. Lowest priority number wins, but your rules always outrank the model's.
          Click any value to change it.
        </>
      }
      actions={
        <Button size="sm" variant="secondary" disabled={pending}
          onClick={() => { setMsg(null); setAdding(true); }}>
          <Plus className="size-3.5" /> New rule
        </Button>
      }
    >
      {/* THE DRIFT IS SHOWN RATHER THAN DISCOVERED. Applying the ruleset over
          history was the CLI's separate second step, so a rule added months ago
          may never have been run over the transactions it describes. Left
          unsaid, the next edit to any rule would sweep all of it up and report
          the total as that edit's doing. */}
      {/* THE CHECK ITSELF CAN FAIL, AND "NO BANNER" ALREADY MEANS "NOTHING IS
          ADRIFT". Two very different facts cannot share one blank space, which
          is AGENTS.md § A FIGURE THAT IS NOT THERE applied to a notice rather
          than to a tile: the reason names the condition. */}
      {driftFailed && (
        <p className="mb-3 text-[12.5px] text-muted-foreground" data-slot="rule-drift-failed">
          Khipu could not check whether your history matches these rules. Reload to try again.
        </p>
      )}

      {drift !== null && drift > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border
          border-[var(--chart-4)]/40 bg-surface-2 p-3" data-slot="rule-drift">
          <AlertTriangle className="size-4 shrink-0 text-[var(--chart-4)]" aria-hidden />
          <p className="flex-1 text-[12.5px]">
            <strong className="tabular-nums">{drift.toLocaleString()}</strong> transactions are
            filed differently from what these rules say. That happens when rules change and
            history is never re-run over.
          </p>
          <Button size="sm" variant="secondary" disabled={pending}
            onClick={() => start(async () => done(await applyRulesToHistory()))}>
            {pending
              ? <><Loader2 className="size-3.5 animate-spin" /> Working…</>
              : "Re-apply to history"}
          </Button>
        </div>
      )}

      {adding && (
        <NewRule
          categories={categories} pending={pending}
          onCancel={() => setAdding(false)}
          onCreate={(d) => save(null, {}, d)}
        />
      )}

      {confirming && (
        <ConfirmRuleDelete
          impact={confirming.impact} pending={pending}
          onCancel={() => setConfirming(null)}
          onConfirm={() => start(async () => done(await removeRule(confirming.id)))}
        />
      )}

      {msg && (
        <p className={`mb-2 text-[12px] ${msg.ok ? "text-[var(--pos)]" : "text-destructive"}`}>
          {msg.text}
        </p>
      )}

      <DataTable
        rows={rules}
        rowKey={(r) => String(r.id)}
        /* TEN, AND IT WAS TWENTY-FIVE, because this reading carries two tables and
           only one of them can be paged. Measured at 1440×900 the first time
           anything measured it — eight of the nine readings behind the settings
           rail were invisible to every length check in the suite — the reading was
           **4.1 screens**: a 1,474px category tree over a 1,358px rules table,
           against the 3.5-screen regression ceiling.

           THE TREE IS NOT THE LEVER, though it is the taller half. A tree cannot be
           paged: a child row without its parent above it says nothing about where it
           sits, which is the whole point of `flatten` in `CategoriesTable`. So the
           page size of the table that CAN be paged is the only honest one — the same
           lever `DEFAULT_PAGE_SIZE` records for Realised and Transactions, applied
           where two questions share a surface rather than one filling it.

           TEN RATHER THAN TWELVE because `PAGE_SIZES` has to offer it: a default the
           picker does not list renders a select with nothing selected, and the
           reader loses the control that gets them back to 25. Which they keep —
           25, 50 and 100 are all one press away. */
        pageSize={10}
        initialSort={{ key: "priority", dir: "asc" }}
        searchPlaceholder="Filter rules…"
        columns={[
          {
            key: "priority", header: "Priority", align: "right", sort: (r) => r.priority,
            render: (r) => (
              <Editable
                slot="priority" label={`Priority of ${r.pattern}`}
                value={String(r.priority)} disabled={pending}
                render={(close) => (
                  <input
                    type="number" autoFocus defaultValue={r.priority}
                    className={`${field} w-20 text-right`} aria-label={`Priority of ${r.pattern}`}
                    onKeyDown={(e) => { if (e.key === "Escape") close(); }}
                    onBlur={(e) => {
                      close();
                      if (Number(e.target.value) !== r.priority) {
                        save(r.id, { priority: e.target.value }, of(r));
                      }
                    }}
                  />
                )}
              />
            ),
          },
          {
            key: "pattern", header: "Pattern",
            sort: (r) => r.pattern, search: (r) => r.pattern,
            render: (r) => (
              <PatternCell rule={r} pending={pending}
                onSave={(pattern) => save(r.id, { pattern }, of(r))} />
            ),
          },
          {
            key: "category", header: "Files under",
            sort: (r) => r.category ?? "~", search: (r) => r.category ?? "internal",
            render: (r) => (
              <Editable
                slot="rule-category" label={`Category of ${r.pattern}`} disabled={pending}
                value={r.marksInternal ? "internal transfer" : r.category ?? "unassigned"}
                render={(close) => (
                  <CategoryPicker
                    value={r.marksInternal ? INTERNAL : r.categoryId ?? ""}
                    onChange={(v) => {
                      close();
                      save(r.id, {
                        marksInternal: v === INTERNAL,
                        categoryId: v === INTERNAL ? "" : v,
                      }, of(r));
                    }}
                    categories={categories}
                    /* THE THIRD ANSWER LIVES IN THE SAME CONTROL. A rule either
                       files a charge somewhere or says it was never spending at
                       all, and those are one question — a separate checkbox let
                       one rule appear to claim both. */
                    leading={[
                      { value: "", label: "— leave uncategorised —" },
                      { value: INTERNAL, label: "— internal transfer —" },
                    ]}
                    className={field} label={`Category of ${r.pattern}`}
                  />
                )}
              />
            ),
          },
          {
            key: "author", header: "Author", secondary: true, sort: (r) => r.author,
            /* Not editable: who wrote a rule is a fact, and the reader's outranks the model's. */
            render: (r) => (
              <span className="text-muted-foreground" data-slot="rule-author">
                {r.author === "model" ? (r.confirmed ? "Model, confirmed" : "Model, unconfirmed") : "You"}
              </span>
            ),
          },
          {
            key: "bucket", header: "Bucket", secondary: true, sort: (r) => r.bucket ?? "",
            /* Not editable, and not a control: a rule has no bucket of its own,
               it inherits whatever the category it files under has. */
            render: (r) => (
              <span className="text-muted-foreground">
                {r.bucket ? bucketLabel(r.bucket) : "—"}
              </span>
            ),
          },
          {
            key: "actions", header: "", align: "right",
            render: (r) => (
              <span className="flex justify-end" data-slot="rule-actions">
                <Button variant="ghost" size="icon" disabled={pending}
                  aria-label={`Delete the rule ${r.pattern}`} onClick={() => ask(r.id)}>
                  <Trash2 className="size-3.5" />
                </Button>
              </span>
            ),
          },
        ]}
      />
    </Section>
  );
}

/**
 * The pattern, which is the one field that can be wrong in a way nothing says.
 *
 * `matches()` catches a malformed regex and treats it as no match, on purpose,
 * so a single bad rule cannot break an import. Saved through a cell that did
 * the same, a typo would match nothing for ever and look exactly like a rule
 * whose merchant has not turned up yet — so it is checked as it is typed and
 * refuses to commit, rather than saving and going quiet.
 */
function PatternCell({
  rule, pending, onSave,
}: {
  rule: RuleRow;
  pending: boolean;
  onSave: (pattern: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);

  return (
    <Editable
      slot="pattern" label={`Pattern of ${rule.pattern}`} disabled={pending}
      value={rule.pattern}
      render={(close) => (
        <span className="flex flex-col gap-1">
          <input
            autoFocus defaultValue={rule.pattern}
            className={`${field} w-full min-w-[16rem] font-mono`}
            aria-label={`Pattern of ${rule.pattern}`}
            onKeyDown={(e) => { if (e.key === "Escape") { setError(null); close(); } }}
            onChange={(e) => void validatePattern(e.target.value).then(setError)}
            onBlur={(e) => {
              const next = e.target.value.trim();
              /* A bad pattern keeps the cell open. Closing it would discard the
                 edit silently, which is the same disappearance in a nicer coat. */
              if (error) return;
              close();
              if (next && next !== rule.pattern) onSave(next);
            }}
          />
          {error && (
            <span className="flex items-start gap-1.5 text-[11.5px] text-destructive"
              data-slot="pattern-error">
              <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden /> {error}
            </span>
          )}
        </span>
      )}
    />
  );
}

/**
 * A rule that does not exist yet, which is the one case a cell cannot serve.
 *
 * EDITING IS INLINE; CREATING IS NOT, and the asymmetry is the honest one. An
 * existing rule has a row to click into. A new one has nothing to click, and
 * cannot be saved a field at a time either — a rule with a pattern and no
 * category would file matches nowhere the moment the first field committed,
 * over the whole of history.
 */
function NewRule({
  categories, pending, onCreate, onCancel,
}: {
  categories: PickerCategory[];
  pending: boolean;
  onCreate: (d: Draft) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState(blank());
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  return (
    <div className="mb-3 flex flex-col gap-3 rounded-xl bg-surface-2 p-4"
      data-slot="new-rule">
      <p className="text-[13px] font-medium">New rule</p>

      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <label className="flex flex-col gap-1">
          <span className="text-[11.5px] text-muted-foreground">
            Pattern — a substring, or <code>/regex/i</code> between slashes
          </span>
          <input
            value={d.pattern} disabled={pending} autoFocus
            className={`${field} font-mono`} aria-label="Pattern"
            placeholder="rewe, or /rewe|lidl/i"
            onChange={(e) => {
              set("pattern", e.target.value);
              void validatePattern(e.target.value).then(setError);
            }}
          />
          {error && (
            <span className="flex items-start gap-1.5 text-[11.5px] text-destructive"
              data-slot="pattern-error">
              <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden /> {error}
            </span>
          )}
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11.5px] text-muted-foreground">Priority — lowest wins</span>
          <input
            type="number" value={d.priority} disabled={pending} className={field}
            aria-label="Priority" onChange={(e) => set("priority", e.target.value)}
          />
        </label>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-[11.5px] text-muted-foreground">Files matches under</span>
        <CategoryPicker
          value={d.marksInternal ? INTERNAL : d.categoryId} disabled={pending}
          onChange={(v) => {
            set("marksInternal", v === INTERNAL);
            set("categoryId", v === INTERNAL ? "" : v);
          }}
          categories={categories}
          leading={[
            { value: "", label: "— leave uncategorised —" },
            { value: INTERNAL, label: "— internal transfer —" },
          ]}
          className={field} label="Category for this rule"
        />
      </label>

      <div className="flex gap-2">
        <Button size="sm" disabled={pending || Boolean(error) || !d.pattern.trim()}
          onClick={() => onCreate(d)}>
          {pending ? <><Loader2 className="size-3.5 animate-spin" /> Working…</> : "Create and re-file"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={pending}>Cancel</Button>
      </div>
    </div>
  );
}

/** The half that says what will happen, before the half that does it. */
function ConfirmRuleDelete({
  impact, pending, onCancel, onConfirm,
}: {
  impact: RuleImpact;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="mb-3 flex flex-col gap-3 rounded-xl bg-surface-2 p-4"
      data-slot="confirm-rule-delete">
      <p className="text-[13px] font-medium">
        Delete <code className="font-mono">{impact.pattern}</code>?
      </p>

      <ul className="flex flex-col gap-1 text-[12px] text-muted-foreground">
        <li>
          <strong className="text-foreground tabular-nums">
            {impact.transactions.toLocaleString()}
          </strong>{" "}
          {impact.transactions === 1 ? "transaction is" : "transactions are"} filed by this rule
          {impact.marksInternal
            ? " as internal transfers"
            : impact.category ? ` under ${impact.category}` : ""}
          .
        </li>
        <li>
          {impact.transactions > 0
            ? "They are released when it goes — no other rule may match them, so they can end up uncategorised."
            : "Nothing is filed by it, so nothing moves."}
        </li>
      </ul>

      <div className="flex gap-2">
        <Button size="sm" variant="destructive" onClick={onConfirm} disabled={pending}>
          {pending ? <><Loader2 className="size-3.5 animate-spin" /> Working…</> : "Delete it"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={pending}>Cancel</Button>
      </div>
    </div>
  );
}
