"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { Empty, Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { INSTALMENT_KIND_LABEL as KIND_LABEL, INSTALMENT_STATE as STATE } from "@/lib/property/labels";
import type { InstalmentView } from "@/lib/property";
import { amountOf } from "@/lib/money/parse";
import { Dt } from "@/components/ui/date-text";
import {
  removeInstalment, saveInstalment, saveInstalmentSeries, setInstalmentPaid,
} from "@/app/property/loan-actions";

/* ---------------------------------------------------------------------------
   What is still owed to a seller.

   NOT DEBT, AND THE SCREEN HAS TO SAY SO. No lender, no interest, no security,
   often no title yet. It sits in its own section beside the loans rather than
   inside them, because a reader who sees it under "Loans" will reasonably assume
   somebody is charging interest.

   EVERY FIGURE IS THE CONTRACT ONE, AND INDEXED ROWS SAY SO. On a Brazilian
   off-plan purchase the instalments and the balloon move with a construction-cost
   index, so the number in the contract is not what will leave the account. The
   app keeps the contract figure — storing an estimate makes the balloon
   unforecastable — and labels the row rather than quietly implying precision.

   THE BALLOON IS THE POINT. It is the largest single number in the plan and it
   arrives at handover, years out. It gets its own line on the property, because
   discovering it late is the failure this whole section exists to prevent.

   PAGED, because a plan is thirty-six rows and counting; and rows accrue with the
   length of the contract rather than with anything a reader chooses.
--------------------------------------------------------------------------- */

export function PropertyInstalments({ propertyId, currency, instalments, onFlash }: {
  propertyId: number;
  currency: string;
  instalments: InstalmentView[];
  onFlash: (message: string) => void;
}) {
  const [adding, setAdding] = useState<"one" | "series" | null>(null);
  /* A DIALOG, NOT `window.prompt`. The loans work shipped a prompt for exactly
     this shape of thing and the review was right about it: a prompt takes a
     free-text date where every other date in this app is a `type="date"` input,
     so it accepts "june" and hands it to the server to refuse. Now that the
     overlay is a primitive there is no reason left to skip it. */
  const [paying, setPaying] = useState<InstalmentView | null>(null);
  const [pending, setPending] = useState(false);
  /* CONFIRMED, AND `r.ok` RESPECTED. The first version fired on click and ignored
     the result — verbatim the bug already recorded twelve lines into
     PropertyDetail: "a refusal looked like a success and a double click sent two
     deletes". Writing the comment there did not stop me repeating it here. */
  const [removing, setRemoving] = useState<InstalmentView | null>(null);

  const run = async (fn: () => Promise<{ ok: boolean; message: string }>) => {
    setPending(true);
    const r = await fn();
    setPending(false);
    onFlash(r.message);
    return r.ok;
  };

  /* TWO FIGURES, NAMED SEPARATELY, because one word cannot carry both. The first
     version summed everything unpaid and called it "still owed" at one figure
     directly under a stat tile reading a different one, because the read model's
     `instalmentsOutstanding` deliberately counts only what is still AHEAD. Two
     right numbers for one word on one screen is the failure docs/concepts/design.md names, and
     it had already been caught once on this feature with "Equity at cost".

     They are different problems, too: money still to come is a plan, and an
     instalment whose date has passed unpaid is something to act on today. */
  const sum = (state: InstalmentView["state"]) => instalments
    .filter((i) => i.state === state)
    .reduce((n, i) => n + i.baseAmount, 0);
  const ahead = sum("due");
  const overdue = sum("overdue");

  return (
    <>
      <Section
        title="Instalment plan"
        description="Owed directly to the seller — no lender, no interest, no security. Every figure is the contract one."
        actions={
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setAdding("series")}>
              <Plus className="size-3.5" />
              Add a run
            </Button>
            <Button variant="outline" size="sm" onClick={() => setAdding("one")}>
              <Plus className="size-3.5" />
              Add one
            </Button>
          </div>
        }
      >
        {instalments.length === 0 ? (
          <Empty>
            No plan recorded. This is for a purchase paid to the seller in stages, which is usual
            on an off-plan flat and unusual otherwise.
          </Empty>
        ) : (
          <>
            <p className="text-[12px] text-muted-foreground">
              <Money n={ahead} currency={currency} /> still to come at contract values
              {overdue > 0 && (
                <>
                  {" · "}
                  <span className="text-[var(--neg)]">
                    <Money n={overdue} currency={currency} /> past its date and unpaid
                  </span>
                </>
              )}
              {instalments.some((i) => i.indexed) && (
                <> · indexed rows will settle higher than shown</>
              )}
            </p>
            <DataTable
              rows={instalments}
              rowKey={(i) => String(i.id)}
              pageSize={12}
              initialSort={{ key: "dueOn", dir: "asc" }}
              searchPlaceholder="Filter instalments…"
              columns={[
                {
                  key: "dueOn",
                  header: "Due",
                  sort: (i) => i.dueOn,
                  search: (i) => `${i.dueOn} ${i.kind} ${i.note ?? ""}`,
                  render: (i) => <Dt iso={i.dueOn} />,
                },
                {
                  key: "kind",
                  header: "What",
                  sort: (i) => i.kind,
                  render: (i) => (
                    <span className="flex flex-wrap items-baseline gap-1.5">
                      {KIND_LABEL[i.kind]}
                      {/* LABELLED WHEREVER IT IS SHOWN. A contract figure that
                          will move is not the amount that will be paid, and a
                          row that does not say so implies a precision the
                          contract never had. */}
                      {i.indexed && (
                        <Badge variant="outline">contract figure · {i.indexCode}</Badge>
                      )}
                    </span>
                  ),
                },
                {
                  key: "state",
                  header: "State",
                  sort: (i) => i.state,
                  render: (i) => (
                    <Badge variant={STATE[i.state].variant}>{STATE[i.state].label}</Badge>
                  ),
                },
                {
                  key: "amount",
                  header: "Contract",
                  align: "right",
                  sort: (i) => i.baseAmount,
                  render: (i) => <span className="tnum"><Money n={i.baseAmount} currency={i.currency} /></span>,
                  total: (rows) => (
                    <span className="tnum">
                      <Money n={rows.reduce((n, i) => n + i.baseAmount, 0)} currency={currency} />
                    </span>
                  ),
                },
                {
                  key: "paid",
                  header: "Paid",
                  align: "right",
                  secondary: true,
                  sort: (i) => i.paidAmount ?? -1,
                  render: (i) => (
                    /* SHOWN BESIDE THE CONTRACT FIGURE RATHER THAN INSTEAD OF IT.
                       The gap is what the index actually did, which no stored
                       estimate could have told anybody. */
                    <span className="tnum">
                      {i.paidAmount != null ? <Money n={i.paidAmount} currency={i.currency} /> : "—"}
                    </span>
                  ),
                },
                {
                  key: "act",
                  header: "",
                  align: "right",
                  render: (i) => (
                    <span className="flex items-center justify-end gap-1.5">
                      <Button
                        variant="ghost" size="xs" disabled={pending}
                        onClick={() => (i.state === "paid"
                          ? void run(() => setInstalmentPaid(i.id, null, null))
                          : setPaying(i))}
                      >
                        {i.state === "paid" ? "Unpay" : "Mark paid"}
                      </Button>
                      <button
                        type="button"
                        aria-label={`Remove the instalment due ${i.dueOn}`}
                        disabled={pending}
                        onClick={() => setRemoving(i)}
                        className="text-muted-foreground hover:text-destructive disabled:opacity-55"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </span>
                  ),
                },
              ]}
            />
          </>
        )}
      </Section>

      {removing && (
        <Dialog
          label={`Remove the instalment due ${removing.dueOn}`}
          title={`Remove the ${KIND_LABEL[removing.kind].toLowerCase()} due ${removing.dueOn}?`}
          description={<><Money n={removing.baseAmount} currency={removing.currency} /> at contract values. This removes the row; it does not record it as paid.</>}
          busy={pending}
          submitLabel="Remove it"
          onCancel={() => setRemoving(null)}
          onSubmit={() => void run(() => removeInstalment(removing.id))
            .then((ok) => { if (ok) setRemoving(null); })}
        >
          <></>
        </Dialog>
      )}

      {paying && (
        <PaidDialog
          instalment={paying}
          onClose={() => setPaying(null)}
          onSaved={onFlash}
        />
      )}

      {adding && (
        <InstalmentDialog
          propertyId={propertyId}
          currency={currency}
          mode={adding}
          onClose={() => setAdding(null)}
          onSaved={onFlash}
        />
      )}
    </>
  );
}

/**
 * One instalment, or a run of them.
 *
 * A RUN IS THE NORMAL CASE. "Thirty-six monthly payments of X from Y" is one line
 * of a contract; entering it as thirty-six forms is a plan nobody finishes, which
 * is the same failure the four-field property form exists to avoid.
 */
function InstalmentDialog({ propertyId, currency, mode, onClose, onSaved }: {
  propertyId: number;
  currency: string;
  mode: "one" | "series";
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    kind: mode === "series" ? "instalment" : "handover",
    dueOn: "",
    baseAmount: "",
    indexCode: "",
    count: "12",
    everyMonths: "1",
    note: "",
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  async function submit() {
    setError(null);
    setPending(true);
    const shared = {
      propertyId,
      kind: form.kind as "deposit" | "instalment" | "top-up" | "handover",
      baseAmount: amountOf(form.baseAmount) ?? Number.NaN,
      currency,
      indexCode: form.indexCode.trim() || null,
      note: form.note.trim() || null,
    };
    const r = mode === "series"
      ? await saveInstalmentSeries({
        ...shared,
        count: amountOf(form.count) ?? Number.NaN,
        everyMonths: amountOf(form.everyMonths) ?? Number.NaN,
        firstDueOn: form.dueOn,
      })
      : await saveInstalment(null, { ...shared, dueOn: form.dueOn });
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  }

  return (
    <Dialog
      label={mode === "series" ? "Add a run of instalments" : "Add an instalment"}
      title={mode === "series" ? "Add a run of instalments" : "Add an instalment"}
      description="The figure to enter is the one in the contract. Where it is index-linked, name the index and the app will keep saying so rather than implying the amount is settled."
      error={error}
      busy={pending}
      submitLabel={mode === "series" ? "Add the run" : "Add it"}
      onCancel={onClose}
      onSubmit={submit}
      submitDisabled={!form.dueOn || form.baseAmount.trim() === ""}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="What kind">
          <select
            className={inputClass} value={form.kind} disabled={pending}
            onChange={(e) => set("kind", e.target.value)}
          >
            <option value="deposit">Deposit</option>
            <option value="instalment">Instalment</option>
            <option value="top-up">Top-up</option>
            <option value="handover">Handover balloon</option>
          </select>
        </Field>

        <Field label={mode === "series" ? "First one due" : "Due"}>
          <DateInput value={form.dueOn} disabled={pending}
            onChange={(e) => set("dueOn", e.target.value)}
          />
        </Field>

        <Field label={`Contract amount (${currency})`} hint="Each one, not the total.">
          <NumberInput value={form.baseAmount} disabled={pending}
            onValueChange={(v) => set("baseAmount", v)}
          />
        </Field>

        <Field
          label="Index"
          hint="INCC, IPCA, TR — leave empty if the figure is fixed."
        >
          <input
            className={inputClass} value={form.indexCode} disabled={pending}
            onChange={(e) => set("indexCode", e.target.value.toUpperCase())}
          />
        </Field>

        {mode === "series" && (
          <>
            <Field label="How many">
              <NumberInput
            integer value={form.count} disabled={pending}
                onValueChange={(v) => set("count", v)}
              />
            </Field>
            <Field label="Every how many months">
              <NumberInput
            integer value={form.everyMonths}
                disabled={pending}
                onValueChange={(v) => set("everyMonths", v)}
              />
            </Field>
          </>
        )}

        <Field label="Note" className="sm:col-span-2">
          <input
            className={inputClass} value={form.note} disabled={pending}
            onChange={(e) => set("note", e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

/**
 * Recording that one was settled, and for how much.
 *
 * THE CONTRACT FIGURE IS THE DEFAULT AND NOT THE ANSWER. It is usually right —
 * but only usually, which is the entire reason both numbers are kept. On an
 * indexed row it is reliably wrong, and the dialog says which case the reader is
 * in rather than making them remember.
 */
function PaidDialog({ instalment, onClose, onSaved }: {
  instalment: InstalmentView;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [paidOn, setPaidOn] = useState("");
  const [amount, setAmount] = useState(String(instalment.baseAmount));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    setPending(true);
    const r = await setInstalmentPaid(instalment.id, paidOn, Number(amount));
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  }

  return (
    <Dialog
      label={`Mark the instalment due ${instalment.dueOn} paid`}
      title={`${KIND_LABEL[instalment.kind]} due ${instalment.dueOn}`}
      description={instalment.indexed
        ? <>The contract says <Money n={instalment.baseAmount} currency={instalment.currency} />, and an indexed instalment settles higher. Both are kept — the difference is what the index actually did.</>
        : "The contract figure is offered below. Change it if the payment differed; both are kept."}
      error={error}
      busy={pending}
      submitLabel="Record it"
      onCancel={onClose}
      onSubmit={submit}
      submitDisabled={!paidOn || amount.trim() === ""}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date paid">
          <DateInput value={paidOn} disabled={pending}
                 onChange={(e) => setPaidOn(e.target.value)} />
        </Field>
        <Field label={`Amount actually paid (${instalment.currency})`}>
          <NumberInput value={amount} disabled={pending}
            onValueChange={(v) => setAmount(v)}
          />
        </Field>
      </div>
    </Dialog>
  );
}
