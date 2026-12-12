"use client";
import { useState, type ReactNode } from "react";
import { ChevronDown, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CategoryPicker } from "@/components/category-picker";
import { CurrencyPicker } from "@/components/currency-picker";
import { DateInput } from "@/components/ui/date-input";
import { saveSubscription } from "@/app/subscriptions/actions";
import { CYCLES, CYCLE_ORDER, addCycle, addDays } from "@/lib/subscriptions/cadence";
import { MAX_NOTICE_DAYS } from "@/lib/subscriptions/deadlines";
import type { Subscription } from "@/lib/subscriptions";
import type { CurrencyOption } from "@/lib/money/currency";
import { Money } from "@/components/ui/money";
import { Dt } from "@/components/ui/date-text";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/ui/logo";
import { brandDomain } from "@/lib/subscriptions/brands";

/* ---------------------------------------------------------------------------
   Adding or editing a commitment by hand.

   THE FIRST VERSION OF THIS FORM HAD EIGHTEEN FIELDS ON ONE SCREEN, and it was
   wrong for a reason worth writing down: every one of them was genuinely useful,
   so nothing looked like it should go. But a form is not an inventory of what the
   feature can store, it is a request for someone's attention, and eighteen
   requests is a form nobody completes — which would have meant shipping the
   deadline feature and leaving it permanently empty.

   SIX FIELDS, AND EACH IS NEEDED FOR THE ROW TO EXIST AT ALL: what it is called,
   what type it is, what it costs, how often, when next, where to file it. That is
   the whole of what a person can answer without going to look something up.

   EVERYTHING ELSE IS BEHIND ONE DISCLOSURE, and the reader should usually never
   open it, because the assistant can read those terms off the provider's own
   published contract. The manual fields stay for the cases it cannot — a local
   gym, a private arrangement, terms that are not on the web. What used to be the
   price of entry is now the fallback.

   The notice period still shows its consequence as it is typed; that was the one
   good idea in the long version. A field labelled "notice (days)" is a chore, and
   the same field answering "then your last day to cancel is 4 March" is the only
   reason anyone would fill it in.
--------------------------------------------------------------------------- */

/** `parentId` so the picker can name a Subcategory after its parent. See `Cat`
 *  in `transactions/TransactionTable`, which is the same shape and says why. */
type Category = { id: string; name: string; bucket: string; parentId?: string | null };
type Account = { id: string; name: string; institution: string | null };

/* No "Bill". A utility or a rent payment recurs and is already reported in
   cashflow, and there is no decision to make about it — putting it here turned
   the page into a list of everything that leaves the account, which is not what
   it is for. `other` remains as the escape hatch, and rows already saved as a
   bill keep working; see `PRIMARY_KINDS` in the view. */
const KINDS = [
  { value: "subscription", label: "Subscription" },
  { value: "membership", label: "Membership" },
  { value: "insurance", label: "Insurance" },
  { value: "other", label: "Other" },
];

/** Contracts say "three months", not "90 days". */
const NOTICE_PRESETS = [
  { label: "None", days: 0 },
  { label: "14 days", days: 14 },
  { label: "1 month", days: 30 },
  { label: "3 months", days: 90 },
];

const input =
  "w-full rounded-lg border border-border bg-background px-2.5 py-2 text-[13px] " +
  "focus:border-[var(--brand)] focus:outline-none";

function Field({ label, hint, children, className }: {
  label: string; hint?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <label className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <span className="text-[11.5px] font-medium text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="text-[11px] leading-snug text-muted-foreground">{hint}</span>}
    </label>
  );
}

export function SubscriptionDialog({
  existing, categories, accounts, currencies, onClose, onSaved,
}: {
  existing: Subscription | null;
  categories: Category[];
  accounts: Account[];
  currencies: readonly CurrencyOption[];
  onClose: () => void;
  onSaved: (message: string, row?: Subscription) => void;
}) {
  /* A PLAIN BOOLEAN, NOT `useTransition`, and the difference is the whole bug.
   *
   * `router.refresh()` is transition-aware: called from inside a transition, the
   * transition does not settle until the refreshed server tree has arrived — and
   * React defers EVERY state update in that transition until it does, including
   * the `onClose()` that dismisses this dialog. In dev, where a server action is
   * ~2s and a dashboard re-render another ~2s, that is several seconds of a
   * greyed-out button on an open dialog with no indication anything is happening.
   * The write had already succeeded.
   *
   * With a plain flag the pending state covers exactly the server action, the
   * dialog closes the moment it returns, and the refresh lands afterwards in its
   * own time. */
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* Open when editing something that already HAS terms. Otherwise editing would
     be a form that silently hides half of what it is about to save. */
  const [more, setMore] = useState(
    Boolean(existing && (existing.noticeDays > 0 || existing.minTermMonths || existing.trialEndsOn)),
  );

  const [form, setForm] = useState({
    name: existing?.name ?? "",
    kind: existing?.kind ?? "subscription",
    amount: existing?.effectiveAmount != null ? String(existing.effectiveAmount) : "",
    currency: existing?.currency ?? "EUR",
    cycle: (existing?.cycle ?? "monthly") as string,
    anchorOn: existing?.anchorOn ?? "",
    categoryId: existing?.categoryId ?? "",
    // Behind the disclosure.
    startedOn: existing?.startedOn ?? "",
    accountId: existing?.accountId ?? "",
    noticeDays: String(existing?.noticeDays ?? 0),
    minTermMonths: existing?.minTermMonths != null ? String(existing.minTermMonths) : "",
    cancelAtTermOnly: existing?.cancelAtTermOnly ?? false,
    rollover: existing?.rollover ?? "monthly",
    trialEndsOn: existing?.trialEndsOn ?? "",
    trialAmount: existing?.trialAmount != null ? String(existing.trialAmount) : "",
    annualPrice: existing?.annualPrice != null ? String(existing.annualPrice) : "",
    reference: existing?.reference ?? "",
    domain: existing?.domain ?? "",
    note: existing?.note ?? "",
  });

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const amount = Number(form.amount) || 0;
  const cycle = form.cycle as keyof typeof CYCLES;
  const spec = CYCLES[cycle] ?? CYCLES.monthly;
  const perYear = amount * spec.perYear;
  const noticeDays = Number(form.noticeDays) || 0;

  /* ONLY WHERE A CHARGE CAN ACTUALLY LAND. The picker offered all thirty-one
     categories, income included — so a phone contract could be filed under
     Salary or Kindergeld, which is not a mistake anyone should be able to make
     from a dropdown. Investment is out for the same reason detection excludes
     it: a savings plan is not a subscription, and offering it here invites
     filing one as something to cancel.
     A category already saved is kept in the list whatever its bucket, because
     silently dropping the reader's own choice on edit is worse than showing an
     odd option. */
  const spendCategories = categories.filter(
    (c) => c.bucket === "fixed" || c.bucket === "variable" || c.id === existing?.categoryId,
  );
  const nextCharge = form.anchorOn ? addCycle(form.anchorOn, cycle) : null;
  /* NO DEADLINE FROM A NOTICE NO CONTRACT HAS, the same reading `nextDecision` gives a
     row stored before the bound: a billion days is a date `toISOString` throws on, and
     the throw took down this dialog, which is the one place the value can be fixed. */
  const decideBy = nextCharge && noticeDays > 0 && noticeDays <= MAX_NOTICE_DAYS
    ? addDays(nextCharge, -noticeDays) : null;

  const submit = async () => {
    setError(null);
    setPending(true);
    const r = await saveSubscription(existing?.id ?? null, {
      name: form.name,
      kind: form.kind,
      amount: form.amount === "" ? null : Number(form.amount),
      currency: form.currency,
      cycle: form.cycle,
      anchorOn: form.anchorOn || null,
      startedOn: form.startedOn || null,
      categoryId: form.categoryId || null,
      accountId: form.accountId || null,
      noticeDays,
      minTermMonths: form.minTermMonths === "" ? null : Number(form.minTermMonths),
      cancelAtTermOnly: form.cancelAtTermOnly,
      rollover: form.rollover,
      trialEndsOn: form.trialEndsOn || null,
      trialAmount: form.trialAmount === "" ? null : Number(form.trialAmount),
      annualPrice: form.annualPrice === "" ? null : Number(form.annualPrice),
      reference: form.reference || null,
      domain: form.domain.trim().toLowerCase()
        .replace(/^https?:\/\//, "").replace(/\/.*$/, "") || null,
      note: form.note || null,
    });
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    // The server's own computed row, so the list can show it without waiting for
    // the whole dashboard to re-render. See `saveSubscription`.
    onSaved(r.message, r.row);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/50 p-4">
      <div
        role="dialog" aria-modal aria-label={existing ? "Edit commitment" : "Add a commitment"}
        className="flex max-h-[90vh] w-full max-w-lg flex-col gap-5 overflow-y-auto rounded-2xl border border-border bg-popover p-6 shadow-xl"
      >
        <div className="flex items-center gap-3">
          <Logo name={form.name || "?"} domain={form.domain || brandDomain(form.name)} size={32} />
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold">
              {existing ? existing.name : "Add a commitment"}
            </h2>
            <p className="text-[12px] text-muted-foreground">
              {existing?.observed
                ? `${existing.observed.charges} charges attached — the amount and dates come from those.`
                : "Six things. The contract terms can be looked up for you afterwards."}
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
            <Field label="Name">
              <input
                className={input} value={form.name} disabled={pending} autoFocus
                placeholder="Netflix, the gym, car insurance…"
                onChange={(e) => set("name", e.target.value)}
              />
            </Field>
            <Field label="Type">
              <select className={input} value={form.kind} disabled={pending}
                onChange={(e) => set("kind", e.target.value)}>
                {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </Field>
          </div>

          {/* 7rem, not the 5rem a three-letter box needed: the closed picker
              shows "EUR — Euro", and the code still leads where a long name clips. */}
          <div className="grid grid-cols-[1fr_7rem_1fr] gap-3">
            <Field label="Amount">
              <input
                type="number" min={0} step="0.01" className={`${input} text-right tnum`}
                value={form.amount} disabled={pending} placeholder="0.00"
                onChange={(e) => set("amount", e.target.value)}
              />
            </Field>
            <Field label="Currency">
              <CurrencyPicker
                className={input} value={form.currency} disabled={pending}
                currencies={currencies} onChange={(c) => set("currency", c)}
              />
            </Field>
            <Field label="Billed">
              <select className={input} value={form.cycle} disabled={pending}
                onChange={(e) => set("cycle", e.target.value)}>
                {CYCLE_ORDER.map((c) => <option key={c} value={c}>{CYCLES[c].label}</option>)}
              </select>
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Next charge" hint="Or the last one — either anchors the rhythm.">
              <DateInput className={input} value={form.anchorOn} disabled={pending}
                onChange={(e) => set("anchorOn", e.target.value)} />
            </Field>
            <Field label="Category">
              {/* Grouped, because twenty in one flat list is a list nobody
                  reads to the bottom of. This is the only picker that asks for
                  it, and the grouping now lives in the component rather than in
                  this file's own map over buckets. */}
              <CategoryPicker
                className={input} value={form.categoryId} disabled={pending}
                onChange={(v) => set("categoryId", v)}
                categories={spendCategories} groupByBucket
                leading={[{ value: "", label: "Uncategorised" }]}
              />
            </Field>
          </div>

          {/* The one figure worth showing back. An annual cost derived from a
              monthly price is what changes someone's mind about keeping it. */}
          {amount > 0 && (
            <p className="text-[12.5px] leading-relaxed text-muted-foreground">
              <span className="font-medium text-foreground tnum"><Money n={perYear} currency={form.currency} /></span>{" "}
              a year
              {nextCharge && <> · next charge <Dt iso={nextCharge} /></>}
              {decideBy && (
                <> · last day to stop it{" "}
                  <span className="font-medium text-foreground"><Dt iso={decideBy} /></span>
                </>
              )}
            </p>
          )}
        </div>

        {/* ---- everything else, which the assistant can usually fill in ---- */}
        <div className="rounded-xl bg-surface-2">
          <button
            type="button" onClick={() => setMore((v) => !v)} aria-expanded={more}
            className="flex w-full items-center gap-2 px-4 py-3 text-left"
          >
            <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform",
              more && "rotate-180")} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block text-[12.5px] font-medium">Contract terms and extras</span>
              <span className="block text-[11.5px] text-muted-foreground">
                Notice period, minimum term, trial dates, yearly price
              </span>
            </span>
          </button>

          {more && (
            <div className="flex flex-col gap-4 border-t border-border px-4 py-4">
              <p className="flex items-start gap-2 text-[11.5px] leading-relaxed text-muted-foreground">
                <Sparkles className="mt-0.5 size-3.5 shrink-0 text-[var(--chart-7)]" aria-hidden />
                <span>
                  You usually do not need these. Save first, then press{" "}
                  <strong className="font-medium text-foreground">Look up terms</strong> on the row and
                  the assistant reads them off the provider&rsquo;s published contract for you to
                  check. Fill them in here when it cannot — a local gym, a private arrangement.
                </span>
              </p>

              <Field label="Notice period">
                <div className="flex flex-wrap items-center gap-1.5">
                  {NOTICE_PRESETS.map((p) => (
                    <Button
                      key={p.label} type="button" size="sm"
                      variant={noticeDays === p.days ? "secondary" : "ghost"}
                      disabled={pending} onClick={() => set("noticeDays", String(p.days))}
                    >
                      {p.label}
                    </Button>
                  ))}
                  <input
                    type="number" min={0} step={1} className={`${input} w-20 text-right tnum`}
                    value={form.noticeDays} disabled={pending} aria-label="Notice period in days"
                    onChange={(e) => set("noticeDays", e.target.value)}
                  />
                  <span className="text-[11.5px] text-muted-foreground">days</span>
                </div>
              </Field>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Minimum term" hint="Months. Blank if you can leave any time.">
                  <input
                    type="number" min={0} step={1} className={`${input} text-right tnum`}
                    value={form.minTermMonths} disabled={pending} placeholder="—"
                    onChange={(e) => set("minTermMonths", e.target.value)}
                  />
                </Field>
                <Field label="Started" hint="What the term is counted from.">
                  <DateInput className={input} value={form.startedOn} disabled={pending}
                    onChange={(e) => set("startedOn", e.target.value)} />
                </Field>
              </div>

              <label className="flex items-start gap-2 text-[12.5px]">
                <input
                  type="checkbox" className="mt-0.5 size-3.5 accent-[var(--brand)]"
                  checked={form.cancelAtTermOnly} disabled={pending}
                  onChange={(e) => set("cancelAtTermOnly", e.target.checked)}
                />
                <span>
                  Can only be cancelled at the end of the term
                  <span className="block text-[11px] text-muted-foreground">
                    Not at the next billing date. Moves the deadline, usually earlier.
                  </span>
                </span>
              </label>

              {/* Only once there is a term to roll over FROM. Asking what happens
                  after a minimum term that does not exist is a question with no
                  meaning, and a form full of those is why nobody finishes one. */}
              {form.cancelAtTermOnly && form.minTermMonths && (
                <Field
                  label="When the term runs out"
                  hint={
                    form.rollover === "monthly"
                      ? "The usual case, and required by German law since 2022 — after the first term it cannot lock you in again."
                      : form.rollover === "term"
                        ? "The deadline then repeats every term, and missing one costs a whole further term."
                        : "It simply stops, and nothing renews."
                  }
                >
                  <select className={input} value={form.rollover} disabled={pending}
                    onChange={(e) => set("rollover", e.target.value)}>
                    <option value="monthly">It rolls on — cancel any month with notice</option>
                    <option value="term">It renews for another full term</option>
                    <option value="none">It ends</option>
                  </select>
                </Field>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Trial ends" hint="When it starts costing full price.">
                  <DateInput className={input} value={form.trialEndsOn} disabled={pending}
                    onChange={(e) => set("trialEndsOn", e.target.value)} />
                </Field>
                <Field label="Cost during the trial" hint="Usually zero.">
                  <input
                    type="number" min={0} step="0.01" className={`${input} text-right tnum`}
                    value={form.trialAmount} disabled={pending} placeholder="0.00"
                    onChange={(e) => set("trialAmount", e.target.value)}
                  />
                </Field>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="Price if billed yearly"
                  hint={
                    form.annualPrice && amount > 0 && cycle !== "yearly"
                      ? <><Money n={perYear - Number(form.annualPrice)} currency={form.currency} /> a year saved</>
                      : "No price list is shipped — a stale one would claim savings that are gone."
                  }
                >
                  <input
                    type="number" min={0} step="0.01" className={`${input} text-right tnum`}
                    value={form.annualPrice} disabled={pending} placeholder="—"
                    onChange={(e) => set("annualPrice", e.target.value)}
                  />
                </Field>
                <Field label="Website" hint="For the logo, fetched from that site only.">
                  <input className={input} value={form.domain} disabled={pending}
                    placeholder="example.com" onChange={(e) => set("domain", e.target.value)} />
                </Field>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Charged to">
                  <select className={input} value={form.accountId} disabled={pending}
                    onChange={(e) => set("accountId", e.target.value)}>
                    <option value="">Not recorded</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}{a.institution ? ` · ${a.institution}` : ""}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Customer number" hint="Quoted if you cancel.">
                  <input className={input} value={form.reference} disabled={pending}
                    onChange={(e) => set("reference", e.target.value)} />
                </Field>
              </div>

              <Field label="Note">
                <input className={input} value={form.note} disabled={pending}
                  onChange={(e) => set("note", e.target.value)} />
              </Field>
            </div>
          )}
        </div>

        {error && <p className="text-[12.5px] text-destructive">{error}</p>}

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={pending}>Cancel</Button>
          <Button size="sm" onClick={submit} disabled={pending || !form.name.trim()}>
            {/* A disabled button alone reads as "not allowed", not as "working".
                Whatever the latency, the reader should be able to tell which. */}
            {pending && <Loader2 className="size-3.5 animate-spin" />}
            {pending ? "Saving…" : existing ? "Save" : "Add"}
          </Button>
        </div>
      </div>
    </div>
  );
}

