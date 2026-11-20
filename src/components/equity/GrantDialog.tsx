"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/section";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { AmountEcho } from "@/components/ui/amount-echo";
import { CurrencyPicker } from "@/components/currency-picker";
import { amountOf } from "@/lib/money/parse";
import { saveGrant } from "@/app/equity/actions";
import {
  GRANT_STATES, INSTRUMENTS, hasStrike,
  type Grant, type GrantState, type InstrumentKind,
} from "@/lib/equity";
import type { EmployerRow } from "@/lib/equity-records";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   Five fields, and the sixth appears only where the plan has one.

   THE FORM IS THE FEATURE'S SURVIVAL CONDITION, twice learnt in this codebase:
   the first subscription terms form had eighteen fields, nobody finished it, and
   the deadline feature it existed to feed shipped with nothing to compute from. A
   plan document has twenty-odd terms. Five have to be true before any of the rest
   can attach to anything — whose it is, what instrument, how many Units, when,
   and in what currency — so five are asked for. The vesting schedule is its own
   form on its own reading.

   THE STRIKE FIELD IS ABSENT FOR AN RSU RATHER THAN OPTIONAL. An RSU becomes a
   share outright and has nothing to be measured against, so offering the field
   would invite a figure the instrument cannot carry — and a strike quietly riding
   along on an RSU makes every Scenario in khipu-private#50 wrong in the pessimistic direction.
   Read from `INSTRUMENTS`, not branched on here, so the rule lives with the
   instrument.

   A UNIT IS NOT A SHARE, and the label says "Units" everywhere for that reason.
--------------------------------------------------------------------------- */

/** The subset of a Grant this form edits, picked from the read model. */
export type GrantDraft = Pick<
  Grant, "id" | "employerId" | "kind" | "units" | "grantedOn" | "currency" | "strike"
  | "hurdle" | "note" | "vesting" | "stated" | "state" | "stateReason"
>;

export function GrantDialog({
  existing, employers, currencies, openVesting = false,
  onClose, onSaved,
}: {
  existing: GrantDraft | null;
  employers: EmployerRow[];
  /** What the currency picker offers. From `getCurrencyOptions`. */
  currencies: readonly CurrencyOption[];
  /** Opens with the vesting group already unfolded, for the Vesting reading's own control. */
  openVesting?: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    employerId: String(existing?.employerId ?? employers[0]?.id ?? ""),
    kind: (existing?.kind ?? "vsop") as InstrumentKind,
    units: existing ? String(existing.units) : "",
    grantedOn: existing?.grantedOn ?? "",
    currency: existing?.currency ?? "EUR",
    strike: existing?.strike != null ? String(existing.strike) : "",
    hurdle: existing?.hurdle != null ? String(existing.hurdle) : "",
    state: (existing?.state ?? "live") as GrantState,
    stateReason: existing?.stateReason ?? "",
    note: existing?.note ?? "",
    vestingStart: existing?.vesting?.start ?? "",
    cliffMonths: existing?.vesting ? String(existing.vesting.cliffMonths) : "",
    vestingMonths: existing?.vesting ? String(existing.vesting.totalMonths) : "",
    intervalMonths: String(existing?.vesting?.intervalMonths ?? 1),
  });
  const [vesting, setVesting] = useState(openVesting);

  /* ---------------------------------------------------------------------------
     THREE QUESTIONS, ASKED ONE AT A TIME.

     The form asked fourteen at once and the owner's verdict was that it "feels
     poor" — which is fair: a wall of inputs makes the reader work out for
     themselves which parts belong together and how far there is to go. They are
     not fourteen questions. They are three: who gave it and what kind of thing it
     is, what the award consists of, and how it vests.

     EDITING IS NOT STEPPED. Somebody who came to fix one typo should not be
     walked through a tour of a form they already filled in — they know where the
     field is. The steps are for the first time.
  --------------------------------------------------------------------------- */
  const STEPS = ["The plan", "The award", "Vesting"] as const;
  const [step, setStep] = useState(0);
  const stepped = !existing;
  const on = (n: number) => !stepped || step === n;
  const hasStated = (existing?.stated.length ?? 0) > 0;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const strikeApplies = hasStrike(form.kind);

  /* VESTING TERMS ARE ALL FOUR OR NONE, and a reader routinely has three to hand.
     The start date lives in the award letter rather than the plan, so a reader
     could fill in a cliff and a period, press save — and have both silently
     discarded, because `submit` only sends the terms when a
     start date is present. Said out loud instead: the one missing field is
     named, and nothing is thrown away without a word. */
  const partialVesting = !hasStated
    && !form.vestingStart.trim()
    && Boolean(form.cliffMonths.trim() || form.vestingMonths.trim());

  async function submit() {
    setError(null);
    if (partialVesting) {
      setError(
        "A vesting schedule needs its start date — the cliff and the period alone cannot "
        + "place it on a calendar. Add it, or clear the other two and set the schedule later.",
      );
      return;
    }
    setPending(true);
    const r = await saveGrant(existing?.id ?? null, {
      employerId: Number(form.employerId),
      kind: form.kind,
      /* NaN WHEN BLANK, so the model refuses it by its own rule rather than this
         form inventing a zero — which would read as a grant of nothing. */
      units: amountOf(form.units) ?? Number.NaN,
      grantedOn: form.grantedOn,
      currency: form.currency,
      /* AN RSU'S STRIKE IS CLEARED RATHER THAN CARRIED. Switching a grant from
         VSOP to RSU hides the field, and a value left in state behind a hidden
         field is the classic way a form saves something nobody can see.

         AND BLANK IS NOT THE SAME AS UNREADABLE. `?? null` on both would file
         "abuot 1.50" as "the plan states no strike" — the more generous of two
         different claims, invented by the app, and unfalsifiable afterwards.
         Blank is null; anything typed that will not parse becomes NaN so the
         model refuses it, exactly as the units field already does. */
      strike: !strikeApplies || form.strike.trim() === ""
        ? null
        : amountOf(form.strike) ?? Number.NaN,
      // Same rule as the strike: blank is null, unreadable is NaN and refused.
      hurdle: !strikeApplies || form.hurdle.trim() === ""
        ? null
        : amountOf(form.hurdle) ?? Number.NaN,
      note: form.note.trim() || null,
      state: form.state,
      stateReason: form.stateReason.trim() || null,
      /* ALL FOUR OR NONE, AND `null` IS A REAL ANSWER. Sending the terms only
         when a start date is present means clearing that field is how a reader
         removes a schedule — which is also how they free the grant up for typed
         tranches. A partial set would read back as no terms and silently lose
         the two numbers they did fill in, so the model refuses it instead. */
      ...(hasStated ? {} : {
        vesting: form.vestingStart.trim()
          ? {
            start: form.vestingStart,
            cliffMonths: Number(form.cliffMonths || 0),
            totalMonths: Number(form.vestingMonths),
            intervalMonths: Number(form.intervalMonths || 1),
          }
          : null,
      }),
    });
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  }

  return (
    <Dialog
      label={existing ? "Edit this grant" : "Record a grant"}
      title={existing ? "Edit this grant" : "Record a grant"}
      description="What the plan document says. Nothing here is added to your net worth."
      error={error}
      busy={pending}
      submitLabel={existing ? "Save" : "Record grant"}
      onCancel={onClose}
      onSubmit={submit}
      steps={stepped
        ? {
          titles: [...STEPS],
          current: step,
          onBack: () => setStep((n) => Math.max(0, n - 1)),
          onNext: () => setStep((n) => Math.min(STEPS.length - 1, n + 1)),
          /* THE STEP HAS TO BE ANSWERED BEFORE IT CAN BE LEFT, and only the two
             fields the record cannot exist without are required. Vesting is the
             last step precisely because it is optional — a grant is worth
             recording before its schedule is, which is the lesson the
             subscription form paid for. */
          canAdvance: step === 0
            ? Boolean(form.employerId)
            : Boolean(form.units.trim() && form.grantedOn),
        }
        : undefined}
    >
      {on(0) && (<>
      <Field label="Employer">
        <select
          className={inputClass}
          value={form.employerId}
          onChange={(e) => set("employerId", e.target.value)}
        >
          {employers.map((e) => (
            <option key={e.id} value={String(e.id)}>{e.name}</option>
          ))}
        </select>
      </Field>

      <Field
        label="Instrument"
        hint={INSTRUMENTS.find((i) => i.key === form.kind)!.blurb}
      >
        <select
          className={inputClass}
          value={form.kind}
          onChange={(e) => set("kind", e.target.value as InstrumentKind)}
        >
          {INSTRUMENTS.map((i) => (
            <option key={i.key} value={i.key}>{i.label}</option>
          ))}
        </select>
      </Field>
      </>)}

      {on(1) && (<>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Units" hint="Units, not shares — a VSOP never becomes one.">
          <NumberInput
            placeholder="10000"
            value={form.units}
            onValueChange={(v) => set("units", v)}
          />
          {/* NO CURRENCY, because a unit count is not money — the echo renders it
              as a plain quantity. It exists here for the same reason it does on a
              purchase price: "1.500" is fifteen hundred to a German reader and one
              and a half to an American, and a grant of 1.5 units is a real enough
              shape that the parser's decision has to be visible. */}
          <AmountEcho text={form.units} unit="units" />
        </Field>

        <Field label="Granted on" hint="The date of the award, not of any vesting.">
          <DateInput
            value={form.grantedOn}
            onChange={(e) => set("grantedOn", e.target.value)}
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Currency" hint="The plan's, which is often not yours.">
          <CurrencyPicker
            className={inputClass} value={form.currency} currencies={currencies}
            onChange={(c) => set("currency", c)}
          />
        </Field>

        {strikeApplies && (
          <Field
            label="Strike"
            optional
            hint="What a unit must beat before it is worth anything. Leave blank if the plan states none."
          >
            <NumberInput
              value={form.strike}
              onValueChange={(v) => set("strike", v)}
            />
            {/* THE ECHO MATTERS MORE HERE THAN ON THE UNITS, and it was missing.
                A strike is the one figure on this form with sub-euro precision,
                and `parseAmount` resolves three digits after a separator in favour
                of GROUPING — so "0,125" is read as 125, a thousandfold error on
                the number khipu-private#50 subtracts from a share price. It is flagged
                `ambiguous`, which is exactly what the echo colours; without one
                the reader had no way to see the decision being made for them. */}
            <AmountEcho text={form.strike} currency={form.currency || "EUR"} />
          </Field>
        )}
      </div>

      {strikeApplies && (
        <Field
          label="Hurdle, per unit"
          optional
          hint="An exit price the plan must reach before it pays anything at all. Per unit, like the strike — divide a company-wide hurdle by the share count yourself, because we will not guess your denominator."
        >
          <NumberInput
            value={form.hurdle}
            onValueChange={(v) => set("hurdle", v)}
          />
          <AmountEcho text={form.hurdle} currency={form.currency || "EUR"} />
        </Field>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="What became of it"
          hint={GRANT_STATES.find((x) => x.key === form.state)!.blurb}
        >
          {/* SET BY HAND, AND THERE IS NO OTHER WAY. No feed will ever report a
              bad-leaver forfeiture, and there is no arrangement of dates from
              which "the plan was wound up" could be derived — so this is the one
              field in the section taken purely on the reader's word. */}
          <select
            className={inputClass}
            value={form.state}
            onChange={(e) => set("state", e.target.value as GrantState)}
          >
            {GRANT_STATES.map((x) => (
              <option key={x.key} value={x.key}>{x.label}</option>
            ))}
          </select>
        </Field>
        <Field
          label="Why"
          optional
          hint="Separate from the outcome — 'cancelled' is what happened, 'bad leaver' is why."
        >
          <input
            className={inputClass}
            placeholder="bad leaver"
            value={form.stateReason}
            onChange={(e) => set("stateReason", e.target.value)}
          />
        </Field>
      </div>

      <Field label="Note" optional hint="Anything the fields above cannot hold.">
        <input
          className={inputClass}
          value={form.note}
          onChange={(e) => set("note", e.target.value)}
        />
      </Field>
      </>)}

      {on(2) && (<>

      {/* ---------------------------------------------------------------------
          VESTING, BEHIND ONE DISCLOSURE, and folded away because a grant is
          worth recording before its schedule is. The subscription terms form is
          the lesson this repo has already paid for: eighteen fields on one screen
          and nobody finished it, so the feature it fed shipped empty. Five fields
          create a grant; these four make it answer a different question.

          FOUR NUMBERS AND A DATE COVER ALMOST EVERY PLAN. Anything they cannot
          describe is typed as tranches on the Vesting reading instead, which is
          why there is no fifth parameter here for the awkward cases.
      --------------------------------------------------------------------- */}
      {hasStated ? (
        <Callout variant="info">
          This grant&rsquo;s schedule is typed by hand on the Vesting reading. A grant has
          terms or typed tranches, never both — remove the tranches to set terms here.
        </Callout>
      ) : (
        <>
          {/* THE DISCLOSURE ONLY EXISTS WHEN THERE IS SOMETHING TO DISCLOSE. On
              the stepped path this IS the step, so folding it away would leave a
              screen whose entire content is a button saying "vesting". When
              editing, the fold stays: the reader came for one field and the other
              four should not be in the way. */}
          {!stepped && (
            <button
              type="button"
              onClick={() => setVesting((v) => !v)}
              className="flex items-center gap-1 self-start text-[12px] text-muted-foreground hover:text-foreground"
            >
              <ChevronDown className={`size-3.5 transition-transform ${vesting ? "rotate-180" : ""}`} />
              Vesting {form.vestingStart ? "· set" : "· not set"}
            </button>
          )}

          {/* AND IT SAYS THE STEP IS SKIPPABLE. Four empty boxes with a "Record
              grant" button under them read as required; the sentence is what
              turns them into an offer. */}
          {stepped && (
            <p className="text-[12px] text-muted-foreground">
              Optional — leave these empty and the grant is recorded without a schedule.
              You can set them later, or type awkward tranches by hand on the Vesting reading.
            </p>
          )}

          {(vesting || stepped) && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Vesting starts" hint="Often the grant date, and routinely not.">
                <DateInput
                  value={form.vestingStart}
                  onChange={(e) => set("vestingStart", e.target.value)}
                />
              </Field>
              <Field label="Cliff, in months" hint="Zero where the plan has no cliff.">
                <NumberInput
            integer
                  placeholder="12"
                  value={form.cliffMonths}
                  onValueChange={(v) => set("cliffMonths", v)}
                />
              </Field>
              <Field label="Vesting period, in months" hint="Start to fully vested.">
                <NumberInput
            integer
                  placeholder="48"
                  value={form.vestingMonths}
                  onValueChange={(v) => set("vestingMonths", v)}
                />
              </Field>
              <Field label="Vests every" hint="Months between tranches after the cliff.">
                <select
                  className={inputClass}
                  value={form.intervalMonths}
                  onChange={(e) => set("intervalMonths", e.target.value)}
                >
                  <option value="1">Month</option>
                  <option value="3">Quarter</option>
                  <option value="6">Half-year</option>
                  <option value="12">Year</option>
                </select>
              </Field>
            </div>
          )}
        </>
      )}
      </>)}
    </Dialog>
  );
}
