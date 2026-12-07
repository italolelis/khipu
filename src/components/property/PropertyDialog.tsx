"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import type { PropertyFormOptions } from "@/lib/property/options";
import type { PropertyView } from "@/lib/property";
import { saveProperty } from "@/app/property/actions";
import { amountOf } from "@/lib/money/parse";
import { AmountEcho } from "@/components/ui/amount-echo";
import { CurrencyPicker } from "@/components/currency-picker";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   Four fields, and everything else folded away.

   THE FORM IS THE FEATURE'S SURVIVAL CONDITION. The subscription terms form
   shipped with eighteen fields and nobody finished it, so the deadline feature
   — the whole point of that work — had nothing to compute from. A property has
   thirty-odd things worth knowing. Four of them have to be true before any of
   the rest can be attached to anything, so four are asked for and the remainder
   sits behind one disclosure.

   IT HARDCODES NO COUNTRY DATA. The country list, the regions and the currency
   default all arrive as props from the server, computed from the jurisdiction
   packs. Adding a country adds no code here — which is the same contract the
   tax settings form already keeps. Where a pack has no regions the picker is
   absent rather than empty: silence about figures, never about structure.

   AND THERE IS NO STATUS FIELD. building/held/sold is derived from the dates on
   the right of this form. Offering it would let the reader tell the app the flat
   is under construction while it collects rent.
--------------------------------------------------------------------------- */

/**
 * The subset of a property this form edits.
 *
 * PICKED FROM THE READ MODEL RATHER THAN RETYPED, so adding a field to the
 * property cannot leave a hand-copied duplicate here quietly disagreeing about
 * its type.
 */
export type PropertyDraft = Pick<
  PropertyView,
  "id" | "name" | "countryCode" | "region" | "currency" | "purchasePrice"
  | "contractDate" | "completionDate" | "handoverDate" | "address" | "areaSqm"
  | "use" | "note" | "landSharePct" | "landShareSource" | "ownershipShare"
>;

export function PropertyDialog({ existing, options, currencies, onClose, onSaved }: {
  existing: PropertyDraft | null;
  options: PropertyFormOptions;
  /** What the currency picker offers. From `getCurrencyOptions`. */
  currencies: readonly CurrencyOption[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    name: existing?.name ?? "",
    countryCode: existing?.countryCode ?? "",
    region: existing?.region ?? "",
    currency: existing?.currency ?? "",
    purchasePrice: existing ? String(existing.purchasePrice) : "",
    contractDate: existing?.contractDate ?? "",
    completionDate: existing?.completionDate ?? "",
    handoverDate: existing?.handoverDate ?? "",
    address: existing?.address ?? "",
    areaSqm: existing?.areaSqm != null ? String(existing.areaSqm) : "",
    use: existing?.use ?? "investment",
    note: existing?.note ?? "",
    /* --- #48 --- */
    // Asked as a percentage and stored as a fraction, so "50" is half and a
    // reader is never asked to type 0.5.
    ownershipPct: existing ? String(Math.round(existing.ownershipShare * 10000) / 100) : "100",
    landSharePct: existing?.landSharePct != null ? String(existing.landSharePct) : "",
    landShareSource: existing?.landShareSource ?? "",
    /* --- end #48 --- */
  });
  const [more, setMore] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const regions = options.regionsByCode[form.countryCode] ?? [];
  /* Shown as the placeholder rather than written into state, so the reader can
     see what it will be without the field claiming they chose it. */
  const defaultCurrency = options.currencyByCode[form.countryCode] ?? "EUR";

  /* Changing country changes what the region list means, so a region chosen
     under the previous one has to go — otherwise a Bundesland silently rides
     along onto a Brazilian flat and prices its transfer duty. */
  const chooseCountry = (code: string) => setForm((f) => ({ ...f, countryCode: code, region: "" }));

  async function submit() {
    setError(null);
    setPending(true);
    const r = await saveProperty(existing?.id ?? null, {
      name: form.name,
      countryCode: form.countryCode,
      // Left as NaN when blank so the model refuses it by its own rule rather
      // than this form inventing a zero that would read as a free house.
      purchasePrice: amountOf(form.purchasePrice) ?? Number.NaN,
      contractDate: form.contractDate,
      currency: form.currency.trim() || undefined,
      region: form.region.trim() || null,
      completionDate: form.completionDate.trim() || null,
      handoverDate: form.handoverDate.trim() || null,
      address: form.address.trim() || null,
      areaSqm: amountOf(form.areaSqm),
      use: form.use,
      note: form.note.trim() || null,
      /* --- #48 --- */
      // NaN when blank or not a number, so the model refuses it in its own words
      // rather than this form quietly keeping the old share.
      ownershipShare: (amountOf(form.ownershipPct) ?? Number.NaN) / 100,
      landSharePct: amountOf(form.landSharePct),
      landShareSource: form.landShareSource || null,
      /* --- end #48 --- */
    });
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  }

  return (
    <Dialog
      label={existing ? `Edit ${existing.name}` : "Add a property"}
      title={existing ? existing.name : "Add a property"}
      description={"Four fields are enough. Costs, loans and instalments are added afterwards, to something that exists."}
      error={error}
      busy={pending}
      submitLabel={existing ? "Save" : "Add property"}
      onCancel={onClose}
      onSubmit={submit}
    >

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" className="sm:col-span-2">
            <input
              className={inputClass} value={form.name} disabled={pending}
              placeholder="Flat, city centre"
              onChange={(e) => set("name", e.target.value)}
            />
          </Field>

          <Field label="Country" hint="Decides the local names and rates, where they are known.">
            <select
              className={inputClass} value={form.countryCode} disabled={pending}
              onChange={(e) => chooseCountry(e.target.value)}
            >
              <option value="">Select a country…</option>
              {options.jurisdictions.map((j) => (
                <option key={j.code} value={j.code}>{j.name}</option>
              ))}
            </select>
          </Field>

          <Field label="Purchase price">
            <NumberInput value={form.purchasePrice} disabled={pending} placeholder="420000"
              onValueChange={(v) => set("purchasePrice", v)}
            />
            {/* 287.351 went in as two hundred and eighty-seven euros once. Now it is echoed. */}
            {/* IN THE CURRENCY IT WILL BE SAVED IN. A blank field means the
                country's, so a flat in Brazil echoed its price in euros. */}
            <AmountEcho text={form.purchasePrice} currency={form.currency || defaultCurrency} />
          </Field>

          <Field
            label="Contract date"
            hint="The binding contract, not completion or handover — holding periods run from this."
            className="sm:col-span-2"
          >
            <DateInput value={form.contractDate} disabled={pending}
              onChange={(e) => set("contractDate", e.target.value)}
            />
          </Field>
        </div>

        <button
          type="button"
          aria-expanded={more}
          onClick={() => setMore((v) => !v)}
          className="flex items-center gap-1.5 self-start text-[12.5px] font-medium text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={`size-3.5 transition-transform ${more ? "rotate-180" : ""}`} />
          {more ? "Fewer details" : "More details"}
        </button>

        {more && (
          <div className="grid gap-4 sm:grid-cols-2">
            {/* ABSENT, NOT EMPTY, where the pack has no regions. An empty
                dropdown invites the reader to type a region name by hand, and
                then nothing can match it to a duty rate. */}
            {regions.length > 0 && (
              <Field label="Region" hint="Transfer duty is set regionally here.">
                <select
                  className={inputClass} value={form.region} disabled={pending}
                  onChange={(e) => set("region", e.target.value)}
                >
                  <option value="">Not specified</option>
                  {regions.map((r) => (
                    <option key={r.code} value={r.code}>{r.name}</option>
                  ))}
                </select>
              </Field>
            )}

            <Field label="Currency" hint={`Defaults to ${defaultCurrency}.`}>
              <CurrencyPicker
                className={inputClass} value={form.currency} disabled={pending}
                currencies={currencies} unset={`The country's (${defaultCurrency})`}
                onChange={(c) => set("currency", c)}
              />
            </Field>

            <Field label="Use">
              <select
                className={inputClass} value={form.use} disabled={pending}
                onChange={(e) => set("use", e.target.value)}
              >
                <option value="investment">Investment</option>
                <option value="home">Home</option>
                <option value="mixed">Mixed</option>
              </select>
            </Field>

            <Field label="Area (m²)" hint="Some reliefs are capped per square metre.">
              <NumberInput value={form.areaSqm} disabled={pending} placeholder="78"
                onValueChange={(v) => set("areaSqm", v)}
              />
              <AmountEcho text={form.areaSqm} unit="m²" />
            </Field>

            <Field label="Completion date" hint="When the purchase completes.">
              <DateInput value={form.completionDate} disabled={pending}
                onChange={(e) => set("completionDate", e.target.value)}
              />
            </Field>

            <Field label="Handover date" hint="On an off-plan purchase, years after the contract.">
              <DateInput value={form.handoverDate} disabled={pending}
                onChange={(e) => set("handoverDate", e.target.value)}
              />
            </Field>

            {/* --- #48 --- */}
            <Field label="Ownership share (%)" hint="Your part of it. A flat owned half with a partner is 50; tax forms are filed per person.">
              <NumberInput value={form.ownershipPct} disabled={pending} placeholder="100"
                onValueChange={(v) => set("ownershipPct", v)}
              />
            </Field>

            <Field label="Land share (%)" hint="The part of the price that is land. Only the building depreciates.">
              <NumberInput value={form.landSharePct} disabled={pending} placeholder="20"
                onValueChange={(v) => set("landSharePct", v)}
              />
            </Field>

            <Field label="Land share source" hint="Where that share came from: the contract's allocation outranks an estimate.">
              <select
                className={inputClass} value={form.landShareSource} disabled={pending}
                onChange={(e) => set("landShareSource", e.target.value)}
              >
                <option value="">Not recorded</option>
                <option value="contract">The purchase contract</option>
                <option value="authority">A tax authority's method</option>
                <option value="valuation">A valuation</option>
                <option value="estimate">My estimate</option>
              </select>
            </Field>
            {/* --- end #48 --- */}

            <Field label="Address" className="sm:col-span-2">
              <input
                className={inputClass} value={form.address} disabled={pending}
                onChange={(e) => set("address", e.target.value)}
              />
            </Field>

            <Field label="Note" className="sm:col-span-2">
              <input
                className={inputClass} value={form.note} disabled={pending}
                onChange={(e) => set("note", e.target.value)}
              />
            </Field>
          </div>
        )}

    </Dialog>
  );
}
