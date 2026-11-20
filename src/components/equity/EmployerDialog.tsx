"use client";

import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { DateInput } from "@/components/ui/date-input";
import { saveEmployer } from "@/app/equity/actions";
import type { EmployerRow } from "@/lib/equity-records";

/* ---------------------------------------------------------------------------
   Who granted it.

   ITS OWN RECORD RATHER THAN A NAME TYPED ON EACH GRANT, and the hero is the
   reason. A career produces several grants from one company; a name typed four
   times is four chances to spell it differently, and the section would then
   report four employers to somebody who has worked at one.

   `where` IS FREE TEXT AND NOTHING COMPUTES FROM IT. A reader with grants from a
   German GmbH and its US parent needs to tell the two apart at a glance, which
   is all this is for. The moment anything reasons about jurisdiction it becomes
   a country code with a pack behind it, on the registry that already serves tax
   — silence about figures, never a guessed regime.
--------------------------------------------------------------------------- */

export type EmployerDraft = Pick<EmployerRow, "id" | "name" | "where" | "note" | "leftOn" | "website">;

export function EmployerDialog({ existing, onClose, onSaved }: {
  existing: EmployerDraft | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    name: existing?.name ?? "",
    where: existing?.where ?? "",
    note: existing?.note ?? "",
    leftOn: existing?.leftOn ?? "",
    website: existing?.website ?? "",
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof typeof form>(key: K, value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function submit() {
    setError(null);
    setPending(true);
    const r = await saveEmployer(existing?.id ?? null, {
      name: form.name,
      where: form.where.trim() || null,
      note: form.note.trim() || null,
      leftOn: form.leftOn.trim() || null,
      website: form.website.trim() || null,
    });
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  }

  return (
    <Dialog
      label={existing ? `Edit ${existing.name}` : "Add an employer"}
      title={existing ? existing.name : "Add an employer"}
      description="A company that granted you equity. Grants are recorded under it afterwards."
      error={error}
      busy={pending}
      submitLabel={existing ? "Save" : "Add employer"}
      onCancel={onClose}
      onSubmit={submit}
    >
      <Field label="Name">
        <input
          className={inputClass}
          placeholder="Acme GmbH"
          value={form.name}
          onChange={(e) => set("name", e.target.value)}
        />
      </Field>

      {/* THE LOGO, AND NOTHING ELSE COMES FROM IT. Fetched from this domain
          directly — never a third-party logo service, which would mean telling a
          company the reader has no relationship with where they have worked. */}
      <Field
        label="Website"
        optional
        hint="Only for the logo, fetched from that site and nowhere else. Paste the URL; the host is enough."
      >
        <input
          className={inputClass}
          placeholder="example.com"
          value={form.website}
          onChange={(e) => set("website", e.target.value)}
        />
      </Field>

      <Field label="Where" optional hint="Only so two entities of one group read apart.">
        <input
          className={inputClass}
          placeholder="City"
          value={form.where}
          onChange={(e) => set("where", e.target.value)}
        />
      </Field>

      {/* THE FIELD THAT WAS MISSING, AND WITHOUT IT EVERY FIGURE FOR A FORMER
          EMPLOYER WAS TOO BIG. A four-year schedule left after two went on vesting
          in this app for the two years the reader was not there — so a half-vested
          award read as nearly whole. Found in testing.

          IT IS ON THE EMPLOYER BECAUSE YOU LEAVE A COMPANY ONCE. Every grant under
          it stops on the same day. */}
      <Field
        optional
        label="Last day, if you have left"
        /* NOT ALWAYS THE LAST WORKING DAY, AND A REAL SETTLEMENT LETTER SHOWED IT. A German
           plan routinely stops vesting when notice is GIVEN rather than when
           employment ends, and the two can be months apart — when they are, a field
           holding the last day makes Khipu's count of units higher than the
           employer's. The hint asks
           for the date the plan uses, because that is the one the arithmetic
           needs and the reader is the only one who can read it off the plan. */
        hint="The date the plan stops vesting — often your last day, but many plans stop when notice is given. Anything unvested then is forfeited."
      >
        <DateInput
          value={form.leftOn}
          onChange={(e) => set("leftOn", e.target.value)}
        />
      </Field>

      <Field label="Note" optional>
        <input
          className={inputClass}
          value={form.note}
          onChange={(e) => set("note", e.target.value)}
        />
      </Field>
    </Dialog>
  );
}
