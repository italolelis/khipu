"use client";

import { useState, useTransition, type FormEvent } from "react";
import { completeFirstRunAction } from "@/app/profile/actions";
import { AuthCard } from "@/components/chrome/auth-card";
import { Button } from "@/components/ui/button";
import { Field, inputClass } from "@/components/ui/field";
import { PageTitle } from "@/components/ui/page";
import { Callout } from "@/components/ui/section";
import { useRefresh } from "@/lib/use-refresh";

/* ---------------------------------------------------------------------------
   The one short step after a first sign-in: which currency, and which country.
   khipu-private#307, from khipu-private#303 (stories 25 to 27).

   NOT A ROUTE, LIKE `CheckInbox`, AND SO NOT ON `TITLE_ROUTES` AND WITHOUT `Page`: it
   borrows `PageTitle` for the single h1 and draws no hero card. The dashboard layout draws this in place of the
   frame when `getFirstRun` says the person has never saved a profile. So WHERE THEY
   WERE HEADING IS THE URL THEY ARE ALREADY ON: answering refreshes the layout, which
   now finds a saved profile and draws the page they asked for. A `returnTo` hop would
   be a second way to land in the same place, and the first to be forgotten.

   PLAIN WORDS FOR A BEGINNER. "Which currency do you keep your money in?" and "Which
   country do you live in?", each with the reason in one sentence. No "residence",
   "jurisdiction" or "pack": those are Khipu's words, not theirs. "Somewhere else" is
   the honest third answer, and its line says what it means: Khipu then says nothing
   about tax rather than guess a country's rules.

   NOTHING IS PRESELECTED FOR THE COUNTRY, so pressing Continue is never an answer the
   person did not give. The currency starts blank for the same reason.

   THE STATES ARE PROPS (`initial`) so a test can render the refusal without a browser.
--------------------------------------------------------------------------- */

type Option = { code: string; name: string };

export function FirstRun({ currencies, countries, initial }: {
  currencies: ReadonlyArray<Option>;
  countries: ReadonlyArray<Option>;
  /** Start with a message showing, as after a refused save. Tests use this. */
  initial?: { problem?: string };
}) {
  const refresh = useRefresh();
  const [pending, start] = useTransition();
  const [currency, setCurrency] = useState("");
  const [country, setCountry] = useState("");
  const [problem, setProblem] = useState<string | null>(initial?.problem ?? null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (pending || !currency || !country) return;
    start(async () => {
      const r = await completeFirstRunAction({ currency, country });
      if (r.ok) refresh();
      else setProblem(r.message);
    });
  }

  return (
    <AuthCard>
      <div className="flex flex-col gap-6">
        <PageTitle description="Two quick questions, so the numbers make sense from the start.">
          Welcome to your Khipu
        </PageTitle>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field
            label="Which currency do you keep your money in?"
            hint="Everything is shown in this one. You can change it later in Settings."
          >
            <select
              name="currency" required className={inputClass}
              value={currency} onChange={(e) => setCurrency(e.target.value)}
            >
              <option value="" disabled>Choose a currency</option>
              {currencies.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.code})</option>)}
            </select>
          </Field>
          <Field
            label="Which country do you live in?"
            hint="Khipu uses it to know which tax rules apply to you."
          >
            <select
              name="country" required className={inputClass}
              value={country} onChange={(e) => setCountry(e.target.value)}
            >
              <option value="" disabled>Choose a country</option>
              {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
          </Field>
          {country === "XX" && (
            <Callout>
              If your country is not on the list, Khipu will not say anything about tax. It
              will not guess.
            </Callout>
          )}
          {problem && <Callout variant="warn">{problem}</Callout>}
          <Button type="submit" disabled={pending || !currency || !country}>
            {pending ? "Saving…" : "Continue"}
          </Button>
        </form>
      </div>
    </AuthCard>
  );
}
