"use client";

/* ---------------------------------------------------------------------------
   Where the reader was resident for one ended Tax year (#46).

   PER YEAR, BECAUSE THE PROFILE IS NOW. The profile's residence answers for the
   open year only; an earlier year under today's country is the guess a Tax pack
   exists to refuse. So an ended year asks, once, and the answer is its own row.

   "I MOVED COUNTRY THAT YEAR" IS AN ANSWER, not a missing one: it is recorded,
   and the year then says it is not prepared rather than splitting it between two
   countries' forms.
--------------------------------------------------------------------------- */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/field";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";
import { recordTaxResidence } from "@/app/tax/actions";
import type { ResidenceChoice } from "@/services/tax";

export function ResidenceForm({ year, choices, current, moved }: {
  year: number;
  choices: ResidenceChoice[];
  current: string | null;
  moved: boolean;
}) {
  const refresh = useRefresh();
  const [country, setCountry] = useState(current ?? "");
  const [changed, setChanged] = useState(moved);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    setPending(true);
    setProblem(null);
    const r = await callAction(() => recordTaxResidence(year, country, changed));
    setPending(false);
    if (r.kind !== "done") setProblem(r.message);
    else if (!r.value.ok) setProblem(r.value.message);
    else refresh();
  };

  return (
    <form className="flex flex-col gap-3 text-[13px]" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="flex flex-col gap-1.5">
        <span className="text-[11.5px] font-medium text-muted-foreground">Resident in {year}</span>
        <select value={country} onChange={(e) => setCountry(e.target.value)} className={cn(inputClass, "sm:max-w-sm")}>
          <option value="" disabled>Choose a country</option>
          {choices.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={changed} onChange={(e) => setChanged(e.target.checked)} />
        I moved country during {year}
      </label>
      <Button type="submit" size="sm" className="w-fit" disabled={!country || pending}>Save residence</Button>
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </form>
  );
}
