"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { Landmark, Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout, Section } from "@/components/ui/section";
import { inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { connectBank, listBanksFor } from "@/app/sources/bank-actions";
import { callAction } from "@/lib/call-action";
import type { Bank } from "@/lib/aggregators/types";
import type { BankApplicationView } from "@/services/bank-application";
import type { BankConnectReadiness } from "@/services/bank-connections";
import {
  BANK_COUNTRIES, clampValidityDays, countryName, defaultCountry, filterBanks, maxValidityDays,
} from "./bank-model";

/* ---------------------------------------------------------------------------
   SOURCES › CONNECTIONS › CONNECT A BANK (#83, spec #73 stories 12 to 15).

   A COUNTRY, A SEARCHABLE LIST, A VALIDITY, AND A BUTTON THAT LEAVES. The reader
   signs in at their bank, not here; pressing Connect sends the browser to the
   bank's own page and the bank sends it back to the callback (#82), which shows
   its result on this screen once.

   COUNTRY DEFAULTS TO RESIDENCE and asks when there is none: guessing a country
   would list the wrong banks and look like a complete list. VALIDITY DEFAULTS TO
   THE BANK'S MAXIMUM, because a shorter permission only means renewing sooner, and
   it is clamped to that maximum the way the Operation clamps it, so the screen
   never promises a date the bank will not grant.

   BETA IS MARKED because the vendor marks it and a reader is trusting a connection
   the vendor itself is still proving.

   WITHOUT A WORKING APPLICATION OR AN HTTPS ADDRESS THERE IS NO LIST, and the
   panel says which is missing and where to fix it. A list that ends in a refusal
   after the reader chose a bank is the worse order. The application is named only
   as "your bank application". The Connections page draws the one card that names the
   vendor in this panel's place until the application works (#116); the link is for a
   caller that has no card to draw, and goes to where the same card lives in Settings.

   THE PICKER IS A PLAIN FUNCTION OF ITS PROPS (`BankPicker`) so a server render can
   draw its states; the panel owns the state and the fetch.
--------------------------------------------------------------------------- */

export function BankPicker({
  banks, query, selected, days, pending, onQuery, onSelect, onDays, onConnect,
}: {
  banks: Bank[]; query: string;
  /** The chosen bank's name, which is unique within a country. */
  selected: string | null;
  /** What the reader typed for validity. Empty means the bank's maximum. */
  days: string; pending: boolean;
  onQuery: (q: string) => void; onSelect: (name: string) => void; onDays: (d: string) => void; onConnect: () => void;
}) {
  const shown = useMemo(() => filterBanks(banks, query), [banks, query]);
  const chosen = banks.find((b) => b.name === selected) ?? null;
  const max = chosen ? maxValidityDays(chosen) : null;

  return (
    <div className="flex flex-col gap-3">
      <label className="relative block">
        <span className="sr-only">Search banks</span>
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input type="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Search banks"
          autoComplete="off" spellCheck={false} className={`${inputClass} pl-8`} />
      </label>

      <ul className="max-h-60 overflow-auto rounded-lg border border-border" role="radiogroup" aria-label="Banks">
        {shown.length === 0 && <li className="px-3 py-3 text-[12.5px] text-muted-foreground">No bank matches that search.</li>}
        {shown.map((b) => (
          <li key={b.sourceId} className="border-b border-border last:border-b-0">
            <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-[13px] hover:bg-surface-2">
              <input type="radio" name="bank" value={b.name} checked={b.name === selected} onChange={() => onSelect(b.name)} />
              <span className="min-w-0 flex-1 truncate">{b.name}</span>
              {b.beta && <Badge variant="outline">beta</Badge>}
            </label>
          </li>
        ))}
      </ul>

      {chosen && max !== null && (
        <label className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="font-medium text-muted-foreground">Valid for (days)</span>
          <NumberInput integer value={days} placeholder={String(max)} onValueChange={onDays} className="w-24" />
          <span className="text-muted-foreground">up to {max} days at this bank</span>
        </label>
      )}

      <div>
        <Button type="button" size="sm" disabled={!chosen || pending} onClick={onConnect}>
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {chosen ? `Connect ${chosen.name}` : "Connect"}
        </Button>
      </div>
    </div>
  );
}

export function ConnectBankPanel({ application, connect, residence }: {
  application: BankApplicationView;
  connect: BankConnectReadiness;
  residence: string | null;
}) {
  const [country, setCountry] = useState(defaultCountry(residence));
  const [banks, setBanks] = useState<Bank[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [days, setDays] = useState("");
  const [pending, start] = useTransition();

  const ready = application.state === "connected" && connect.available;

  /* The list for the chosen country. `cancelled` because a quick change of country must not let the
     slower earlier answer overwrite the later one. */
  useEffect(() => {
    if (!ready || !country) return;
    let cancelled = false;
    (async () => {
      const r = await callAction(() => listBanksFor(country));
      if (cancelled) return;
      if (r.kind !== "done") { setError(r.message); return; }
      if (!r.value.ok) { setError(r.value.message); return; }
      setBanks(r.value.banks ?? []);
    })();
    return () => { cancelled = true; };
  }, [ready, country]);

  /* THE RESET IS HERE AND NOT IN THE EFFECT: a state set synchronously in an effect is a second render for
     nothing, and the change of country is the event that makes the old list wrong. */
  const chooseCountry = (c: string) => {
    setCountry(c); setBanks(null); setError(null); setSelected(null); setDays(""); setQuery("");
  };

  const go = () => {
    const bank = banks?.find((b) => b.name === selected);
    if (!bank) return;
    start(async () => {
      const r = await callAction(() => connectBank({ name: bank.name, country: bank.country }, days.trim() ? clampValidityDays(days, bank) : undefined));
      if (r.kind !== "done") { setError(r.message); return; }
      if (r.value.ok && r.value.url) { window.location.assign(r.value.url); return; }
      setError(r.value.message);
    });
  };

  return (
    <Section icon={Landmark} title="Connect a bank"
      description={ready ? "You sign in at your bank, never here." : undefined}>
      {application.state !== "connected" ? (
        <Callout>
          Connecting a bank needs your bank application. Set it up under{" "}
          <Link href="/settings" className="underline">Providers, in Bank connections</Link>.
        </Callout>
      ) : !connect.available ? (
        <Callout variant="warn">{connect.reason ?? "Connecting a bank is not available here."}</Callout>
      ) : (
        <>
          <label className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className="font-medium text-muted-foreground">Country</span>
            <select value={country} onChange={(e) => chooseCountry(e.target.value)} className={`${inputClass} w-auto`}>
              {!country && <option value="">Choose a country</option>}
              {BANK_COUNTRIES.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
            </select>
          </label>

          {error && <p role="alert" className="text-[12.5px] text-[var(--neg)]">{error}</p>}

          {!country ? null : banks === null && !error ? (
            <p aria-busy="true" className="text-[12.5px] text-muted-foreground">Loading banks…</p>
          ) : banks ? (
            <BankPicker banks={banks} query={query} selected={selected} days={days} pending={pending}
              onQuery={setQuery} onSelect={(n) => { setSelected(n); setDays(""); }} onDays={setDays} onConnect={go} />
          ) : null}
        </>
      )}
    </Section>
  );
}
