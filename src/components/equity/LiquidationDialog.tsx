"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { AmountEcho } from "@/components/ui/amount-echo";
import { Callout } from "@/components/ui/section";
import { CurrencyPicker } from "@/components/currency-picker";
import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import { removeLiquidation, saveLiquidation } from "@/app/equity/actions";
import { formatDate, money, unitCount } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { usePrivacy } from "@/components/ui/privacy";
import { useRefresh } from "@/lib/use-refresh";
import { grossPayout, vestingOf, type Assumption, type Grant } from "@/lib/equity";
import { amountOf } from "@/lib/money/parse";
import type { LinkCandidate } from "@/lib/equity-present";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   A payout, and the deposit it is traced to.

   THE LINK IS THE WHOLE FEATURE. A tender that paid €50,000 into a bank account
   is already in net worth as cash; recording it here as well would count one euro
   twice. Linked to the Transaction that settled it, the deposit leaves ordinary
   spending exactly as a property cost does — through the claimer khipu-private#47 generalised,
   not a second mechanism — and the realised total becomes the one figure in this
   section that traces to money which demonstrably arrived.

   AND IT IS OPTIONAL, WHICH MATTERS AS MUCH. The deposit may predate whatever the
   reader has imported; refusing an unlinked payout would make the honest answer
   unrecordable, which is how a record acquires a hole nobody can see. The screen
   says which ones are traced and which are the reader's word.

   UNITS AND AMOUNT ARE BOTH ASKED FOR because they answer different questions:
   how much of the grant is gone, and how much money arrived. A secondary at a
   discount is both, and neither can be derived from the other.
--------------------------------------------------------------------------- */

export function LiquidationDialog({
  grant, assumption, candidates, asOf, currencies, onClose, onSaved,
}: {
  grant: Grant;
  /** The employer's price on file. What makes the gross derivable at all. */
  assumption: Assumption | null;
  candidates: LinkCandidate[];
  asOf: string;
  /** What the currency picker offers. From `getCurrencyOptions`. */
  currencies: readonly CurrencyOption[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  /* A HINT AND AN <option> ARE PLAIN TEXT, which cannot hold a marker. With
     privacy on they keep their words and lose the amount; `Field`'s hint is a
     `string` by design (ui/field.tsx), so it is not widened for this. */
  const blurred = usePrivacy();
  const dateFormat = useDateFormat();
  const [units, setUnits] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(grant.currency);
  const [receivedOn, setReceivedOn] = useState("");
  /* TWO DATES, ONE OF THEM. An acquisition routinely settles part now and the
     rest months later, and until this existed the second half could not be
     recorded at all — the reader either invented a received date, which reports
     money they do not have, or left it out and lost a contractual receivable. */
  const [arrived, setArrived] = useState(true);
  const [dueOn, setDueOn] = useState("");
  /* THE GROSS THE READER MAY HAVE OVERRIDDEN. Empty means "use what was worked
     out", which is the state the form is in almost always — a letter that
     disagrees with the price on file is the exception, and it is theirs to win. */
  const [grossOverride, setGrossOverride] = useState("");
  const [transactionId, setTransactionId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useRefresh();

  const v = vestingOf(grant, asOf);

  /* DERIVED AS THE READER TYPES, from the price on the employer and the strike on
     the grant. `asOf` and the assumption are both arguments to the pure module,
     so this recomputes on every keystroke without touching a clock or the
     database. */
  const unitsTyped = amountOf(units) ?? 0;
  const derived = grossPayout(grant, assumption, unitsTyped);
  /* THE OVERRIDE IF THERE IS ONE, otherwise what was worked out. Sent as a string
     because the action parses money the same way every other form does — the
     comma-decimal bug this app has already been bitten by lives in one parser. */
  const grossToSend = grossOverride.trim()
    || (derived.gross !== null ? String(derived.gross) : "");

  async function run(action: () => Promise<{ ok: boolean; message: string }>) {
    setError(null);
    setPending(true);
    const r = await action();
    setPending(false);
    if (!r.ok) { setError(r.message); return false; }
    refresh();
    return true;
  }

  return (
    <Dialog
      label={`Liquidations for the grant from ${grant.employer}`}
      title="What was paid out"
      description={`${grant.employer} · ${unitCount(grant.units)} units. Recording a payout does not change your net worth — the money is already in your bank balance.`}
      error={error}
      busy={pending}
      submitLabel="Done"
      onCancel={onClose}
      onSubmit={() => { onSaved("Payouts saved."); onClose(); }}
    >
      {grant.liquidations.length > 0 && (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {grant.liquidations.map((l) => (
            <li key={l.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
              <span className="flex flex-col">
                <span>
                  {l.receivedOn
                    ? <Dt iso={l.receivedOn} />
                    : <>due {l.dueOn ? <Dt iso={l.dueOn} /> : "—"}</>}
                  {" · "}{l.amount !== null
                    ? <Money n={l.amount} currency={l.currency} />
                    : l.gross !== null
                      ? <><Money n={l.gross} currency={l.currency} /> gross</>
                      : "—"}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {unitCount(l.units)} units ·{" "}
                  {/* TRACED OR THE READER'S WORD, said on every row. The realised
                      total is only as good as this, and a reader deciding whether
                      to trust it needs to see which half is which. */}
                  {l.transactionId != null ? "traced to a deposit" : "no deposit linked"}
                </span>
              </span>
              <button
                type="button"
                aria-label={`Remove the payout dated ${formatDate(l.receivedOn ?? l.dueOn, dateFormat) || "unknown"}`}
                disabled={pending}
                onClick={() => void run(() => removeLiquidation(l.id))}
                className="ml-auto text-muted-foreground hover:text-destructive disabled:opacity-55"
              >
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {v.held !== null && (
        <Callout variant="info">
          {unitCount(v.held)} of the {unitCount(v.vested ?? 0)} vested units are still yours.
          Units recorded here stop being counted in any Scenario — they already became money.
        </Callout>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Units paid out" hint="How much of the grant is gone.">
          <NumberInput
            value={units}
            onValueChange={(v) => setUnits(v)}
          />
          <AmountEcho text={units} unit="units" />
        </Field>
        {/* ---------------------------------------------------------------
            THE GROSS IS WORKED OUT, NOT ASKED FOR.

            A settlement letter is one subtraction and one multiplication, and
            every term of it is already on file: the acquisition price on the
            employer, the strike on the grant, the units in the box beside this
            one. Asking the reader for the answer was asking them to be the
            calculator — on the figure in a payout they are most likely to
            mistype, because it has five digits and a comma in it.

            OVERWRITABLE, BECAUSE THE LETTER WINS. This has a share price somebody
            typed; they have the document. Same arrangement as a Suggested term.
        --------------------------------------------------------------- */}
        <Field
          label="Gross, before tax"
          hint={derived.gross !== null
            /* Field.hint is typed string; it cannot hold a ReactNode, so
               WithAmounts cannot be used here. Under privacy the amount is
               replaced with words (khipu-private#369, the blurred-gate pattern). */
            ? `Worked out: ${unitCount(unitsTyped)} × ${blurred ? "the price on file" : `${money(derived.perUnit, derived.currency, { decimals: true })} a unit`}. Overwrite it if your letter says otherwise.`
            : derived.withheld}
        >
          <NumberInput
            placeholder={derived.gross !== null ? String(derived.gross) : ""}
            value={grossOverride}
            onValueChange={(v) => setGrossOverride(v)}
          />
          <AmountEcho text={grossOverride} currency={currency || "EUR"} />
        </Field>
      </div>

      {arrived && (
        /* THE NET IS OBSERVED, AND USUALLY NOT TYPED AT ALL. Link the deposit
           below and the bank's own figure is what gets stored — see
           `addLiquidation`. This box is for a payout that arrived before the
           imports, or one settled across two transfers where only the reader
           knows how they split. */
        <Field
          label="Net that landed"
          hint="Leave it empty if you link the deposit below — the transaction already says what arrived."
        >
          <NumberInput
            value={amount}
            onValueChange={(v) => setAmount(v)}
          />
          <AmountEcho text={amount} currency={currency || "EUR"} />
        </Field>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Currency" hint="Converted at the rate on the day it arrived.">
          <CurrencyPicker
            className={inputClass} value={currency} currencies={currencies} onChange={setCurrency}
          />
        </Field>
        {arrived ? (
          <Field label="Received on" hint="When the money arrived, not when the deal was announced.">
            <DateInput
              value={receivedOn}
              onChange={(e) => setReceivedOn(e.target.value)}
            />
          </Field>
        ) : (
          <Field label="Due on" hint="When the settlement says it will be paid.">
            <DateInput
              value={dueOn}
              onChange={(e) => setDueOn(e.target.value)}
            />
          </Field>
        )}
      </div>

      {/* THE SWITCH IS A SENTENCE, NOT A STATUS FIELD. Which of the two dates is
          filled in already says whether the money arrived, and a third source of
          truth for one fact drifts — the argument `property_costs` settled when it
          chose two dates over a state. This only decides which date to ask for. */}
      <label className="flex items-center gap-2 text-[12.5px]">
        <input
          type="checkbox"
          checked={!arrived}
          onChange={(e) => { setArrived(!e.target.checked); setReceivedOn(""); setDueOn(""); }}
        />
        Agreed but not paid yet — it has a due date, not a received date
      </label>

      {/* NO DEPOSIT TO LINK TO MONEY THAT HAS NOT ARRIVED. Linking one would take
          a transaction out of ordinary spending to pay for something that has not
          happened, and the claim would sit there until somebody wondered where the
          money went. `addLiquidation` drops the link too — this hides the control
          that could not have worked. */}
      {arrived && (
      <Field
        label="The deposit that settled it"
        optional
        hint="Linked, the payment leaves your ordinary spending so the same euro is not counted twice."
      >
        <select
          className={inputClass}
          value={transactionId}
          onChange={(e) => setTransactionId(e.target.value)}
        >
          {/* OFFERED, NOT TYPED. An id from a form is a handle to any row until
              something checks it, and asking a reader for one would be asking them
              to read a database. Unlinked stays first because it is a legitimate
              answer, not a failure to find one. */}
          <option value="">Not linked — the deposit predates my imports</option>
          {candidates.map((c) => (
            <option key={c.id} value={String(c.id)}>
              {/* <option> cannot hold a React element, so <WithAmounts> cannot
                 be used. Under privacy the amount is omitted entirely; the date
                 and description remain readable (khipu-private#369, story 20). */}
              {formatDate(c.date, dateFormat)} · {blurred ? "" : `${money(c.amount, c.currency)} · `}{c.description}
            </option>
          ))}
        </select>
      </Field>
      )}

      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="self-start"
        /* NO LONGER GATED ON AN AMOUNT. The gross is derived and the net comes
           from the deposit, so a reader who has linked one has nothing left to
           type — which is the point. What is still required is the units and a
           date, because neither can be worked out from anything on file. */
        disabled={pending || !units.trim() || !(arrived ? receivedOn : dueOn)
          || (grossToSend === "" && !(arrived && transactionId))}
        onClick={async () => {
          const ok = await run(() => saveLiquidation(
            grant.id, units, amount, grossToSend, currency,
            arrived ? receivedOn : null, arrived ? null : dueOn,
            transactionId ? Number(transactionId) : null,
          ));
          if (!ok) return;
          setUnits(""); setAmount(""); setGrossOverride("");
          setReceivedOn(""); setDueOn(""); setTransactionId("");
        }}
      >
        <Plus className="size-3.5" />
        {arrived ? "Record this payout" : "Record what is owed"}
      </Button>
    </Dialog>
  );
}
