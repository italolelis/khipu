"use client";

/* ---------------------------------------------------------------------------
   THE YEAR'S OCCUPATION, ON THE EMPLOYMENT READING (#61, ADR-0037): what the reader
   did for a living in THIS Tax year, which the Work expense proposal reads.

   THE PROFILE'S OCCUPATION IS AN OFFER, NOT THE YEAR'S. It prefills the box and the
   box says so, because a proposal for 2022 prepared under today's job is the guess the
   confirmation exists to refuse. Confirming stores the value on the year; typing a
   different one and confirming changes this year alone and never the profile, which
   is edited in Settings. A later profile edit cannot move a confirmed year.

   A FILED YEAR SHOWS WHAT IT WAS PREPARED UNDER, from the snapshot, and what has been
   confirmed since is shown beside it and never over it. When nothing was confirmed at
   the time it says that, rather than showing the profile's value as though it had been.

   A BLANK BOX TAKES THE CONFIRMATION BACK, through the same Operation, so the year is
   unconfirmed again and not confirmed as nothing.
--------------------------------------------------------------------------- */

import Link from "next/link";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { callAction } from "@/lib/call-action";
import { OCCUPATION_MAX } from "@/lib/profile-cards";
import { useRefresh } from "@/lib/use-refresh";
import { confirmTaxOccupation } from "@/app/tax/actions";
import type { PackFiling } from "@/lib/tax/pack";

export function TaxOccupation({ year, occupation, filing }: {
  year: number;
  occupation: { confirmed: string | null; profile: string | null };
  filing: PackFiling | null;
}) {
  const refresh = useRefresh();
  const { confirmed, profile } = occupation;
  const [value, setValue] = useState(confirmed ?? profile ?? "");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const trimmed = value.trim();
  /* Nothing to send when the box already says what is stored; an unconfirmed year's offer still needs confirming. */
  const unchanged = confirmed !== null ? trimmed === confirmed : trimmed === "";

  const save = async () => {
    setPending(true);
    setProblem(null);
    const r = await callAction(() => confirmTaxOccupation(year, trimmed === "" ? null : trimmed));
    setPending(false);
    if (r.kind !== "done") setProblem(r.message);
    else if (!r.value.ok) setProblem(r.value.message);
    else refresh();
  };

  const status = confirmed !== null
    ? `Confirmed for ${year}.${profile !== null && profile !== confirmed ? ` Your profile says ${profile}.` : ""}`
    : profile !== null
      ? `From your profile, not confirmed for ${year} yet.`
      : "No occupation is set.";

  return (
    <Section
      title="Occupation"
      description={`What you did for a living in ${year}. Khipu reads it when it looks for work expenses.`}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-[14rem] flex-1 flex-col gap-1.5">
            <span className="text-[11.5px] font-medium text-muted-foreground">{`Occupation in ${year}`}</span>
            <input
              type="text" value={value} maxLength={OCCUPATION_MAX} disabled={pending}
              onChange={(e) => setValue(e.target.value)}
              placeholder="Software engineer, nurse, teacher…"
              className="h-9 rounded-md border border-border bg-background px-2.5 text-[13px]"
            />
          </label>
          <Button size="sm" disabled={pending || unchanged} onClick={() => void save()}>
            {pending ? <Loader2 className="size-3 animate-spin" /> : null}
            {confirmed !== null && trimmed === "" ? "Take back" : `Confirm for ${year}`}
          </Button>
        </div>
        <p className="text-[12px] text-muted-foreground">{status}</p>
        {confirmed === null && profile === null && (
          <p className="text-[12px] text-muted-foreground">
            Say it here for {year} alone, or set it once for every year in{" "}
            <Link href="/settings" className="underline">Settings</Link>.
          </p>
        )}
        {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
        {filing && (
          <p className="text-[12px] text-muted-foreground">
            {filing.occupation !== null
              ? `Prepared under ${filing.occupation}.`
              : "No occupation was confirmed when it was filed."}
            {confirmed !== null && confirmed !== filing.occupation ? ` Confirmed since: ${confirmed}.` : ""}
          </p>
        )}
      </div>
    </Section>
  );
}
