"use client";
import { useCallback, useState, useTransition } from "react";
import { AlertCircle, CheckCircle2, Circle, Clock, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/section";
import { TONE_TEXT } from "@/components/ui/tone";
import { Dt, WithDates } from "@/components/ui/date-text";
import { startSync } from "@/app/sources/actions";
import { confirmKeyRevoked, connectBank, disconnectBank, switchBank } from "@/app/sources/bank-actions";
import { useRefresh } from "@/lib/use-refresh";
import { callAction } from "@/lib/call-action";
import { notifyJobsChanged } from "@/lib/job-events";
import { useSyncSettled } from "@/lib/use-sync-settled";
import { BANK_STATE_LABEL, comparisonLines, sendsLines } from "./bank-model";
import type { BankConnectionView } from "@/services/bank-connections";
import { isoDay } from "@/lib/iso-day";

/* ---------------------------------------------------------------------------
   ONE BANK CONNECTED THROUGH YOUR BANK APPLICATION (#83, spec #73 stories 12 to
   16, 22 and 38).

   A RECORD, so `data-record`: one row per bank the READER has, which the word
   budget does not count (a budget the reader can break by connecting a fourth
   bank measures their data, not the page; the same argument as `SourceCard`).

   EVERY SENTENCE IS THE SERVICE'S. The row view is built in `bank-connections.ts`
   with the words already in it (the 14-day notice, the expired detail, the gap
   sentences), so the row draws what it is handed and cannot disagree with the
   Operation about, say, how many days are left.

   EXPIRED IS MUTED, NEVER RED. A permission that ended on its date is the system
   working: the row says everything imported is kept and offers the way back. Red
   is for `error`, which is something to look at.

   NO SYNC FOR AN ENDED PERMISSION, because the Operation refuses it before it
   claims a job; offering a button that can only be refused is a dead control.

   RENEWAL IS CONNECTING THE SAME BANK AGAIN (ADR-0016): the Consent is replaced
   under the same Connection and accounts reattach by IBAN, so nothing doubles. It
   needs the bank's country as well as its name, which the row carries when the
   Source was minted for it and the reader's country picker supplies otherwise.

   THE bunq SWITCH (#86) IS TWO SMALL BLOCKS ON THE ROW, NOT A SCREEN. While the API still reads, the
   conditions sit beside the one button that switches, each with its sentence (words, not only
   colour: "Met" or "Not yet"), and the button is disabled until every one holds. The row's view
   is only a view: the Operation reads the conditions itself and refuses naming each failing one.
   Once retired, what remains is the reminder to revoke the key in the bunq app, a warn Callout with
   the one button that ends it, which stays for as long as the reader has not pressed it.

   NOTHING DISPLAYED FROM THE SOURCE KEY. The name is the vendor's own spelling,
   stored on connect; the minted key never reaches this file's output.
--------------------------------------------------------------------------- */

const ago = (t: number | null) =>
  t ? new Date(t * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "never";

export function BankRow({ row, canConnect, fallbackCountry }: {
  row: BankConnectionView;
  /** A Consent can be started here: the application works and the address is https. */
  canConnect: boolean;
  /** The country picker's, for a bank whose Source did not mint one (bunq). May be empty. */
  fallbackCountry: string;
}) {
  const [pending, start] = useTransition();
  const refresh = useRefresh();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [offerForce, setOfferForce] = useState(false);
  const { state } = row;
  const connected = state === "connected";
  const errored = state === "error";
  const expired = state === "expired";
  const country = row.country ?? fallbackCountry;
  /* Renewal is the answer to a notice or an ended permission, and to nothing else. */
  const renewable = expired || row.renewalNotice !== null;

  /* "Syncing X…" is the reply from when the job started: take it back once X has
     stopped (`useSyncSettled`), and re-read the row so "Synced" moves. */
  const [syncingSince, setSyncingSince] = useState<number | null>(null);
  const settled = useCallback(() => { setMsg(null); setSyncingSince(null); refresh(); }, [refresh]);
  useSyncSettled(row.sourceId, syncingSince, settled);

  const run = (fn: () => Promise<{ ok: boolean; message: string }>, then?: (ok: boolean) => void, sync = false) =>
    start(async () => {
      const r = await callAction(fn);
      // Only a sync that STARTED leaves a line to take back; any other reply clears the wait.
      setSyncingSince(sync && r.kind === "done" && r.value.ok ? Date.now() : null);
      if (r.kind !== "done") { setMsg({ ok: false, text: r.message }); return; }
      setMsg({ ok: r.value.ok, text: r.value.message });
      then?.(r.value.ok);
      /* PAIRED WITH THE ACTION, which no longer revalidates (AGENTS.md § Performance, rule 3). */
      if (r.value.ok) refresh();
      notifyJobsChanged();
    });

  const renew = () => {
    if (!country) { setMsg({ ok: false, text: "Choose this bank's country under Connect a bank, then connect it again." }); return; }
    start(async () => {
      const r = await callAction(() => connectBank({ name: row.bankName, country }));
      if (r.kind !== "done") { setMsg({ ok: false, text: r.message }); return; }
      if (r.value.ok && r.value.url) { window.location.assign(r.value.url); return; }
      setMsg({ ok: false, text: r.value.message });
    });
  };

  const sw = row.switch;
  const lines = sendsLines(row.sends);
  const accounts = row.accounts === 1 ? "1 account" : `${row.accounts} accounts`;

  return (
    <div data-record className="rounded-xl bg-surface-2">
      <div className="flex flex-wrap items-start gap-3 px-4 py-3.5">
        {connected ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[var(--pos)]" aria-hidden />
          : errored ? <AlertCircle className="mt-0.5 size-4 shrink-0 text-[var(--neg)]" aria-hidden />
          : expired ? <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          : <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-semibold">{row.bankName}</span>
            <Badge variant={connected ? "secondary" : "outline"}>{BANK_STATE_LABEL[state]}</Badge>
          </div>

          <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-0.5 text-[11.5px] text-muted-foreground">
            {row.renewBy !== null && (
              <div><dt className="inline">{expired ? "Ended " : "Renew by "}</dt><dd className="inline"><Dt iso={isoDay(row.renewBy)} /></dd></div>
            )}
            <div><dt className="inline">Synced </dt><dd className="inline">{ago(row.lastSyncedAt)}</dd></div>
            <div><dd className="inline">{accounts}</dd></div>
          </dl>

          {row.stateDetail && (
            <p className={`mt-1 text-[11.5px] ${errored ? "text-[var(--neg)]" : "text-muted-foreground"}`}>
              <WithDates text={row.stateDetail} />
            </p>
          )}
          {renewable && !canConnect && (
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              Renewing needs your bank application working and this address on https; see Bank connections.
            </p>
          )}
        </div>

        {/* BELOW THE TEXT ON A PHONE (`max-sm:basis-full`): beside it, the buttons left the sentence a column of
            one word per line, which is how the first capture of this row read. */}
        <div className="flex shrink-0 flex-wrap gap-1.5 max-sm:basis-full">
          {!expired && (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => startSync(row.sourceId, "recent"), undefined, true)}>
              {pending ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />} Sync
            </Button>
          )}
          {renewable && canConnect && (
            <Button size="sm" variant={expired ? "default" : "outline"} disabled={pending} onClick={renew}>Renew</Button>
          )}
          <Button size="sm" variant="ghost" disabled={pending} aria-label={`Disconnect ${row.bankName}`}
            onClick={() => {
              if (confirm(`Disconnect ${row.bankName}? Its session is ended. Imported data is kept.`)) {
                run(() => disconnectBank(row.sourceId, false), (ok) => setOfferForce(!ok));
              }
            }}>
            <Trash2 className="size-3.5" />
          </Button>
          {offerForce && (
            <Button size="sm" variant="ghost" disabled={pending}
              onClick={() => run(() => disconnectBank(row.sourceId, true), (ok) => setOfferForce(!ok))}>
              Disconnect anyway
            </Button>
          )}
        </div>
      </div>

      {/* FULL WIDTH, NOT INSIDE THE NARROW COLUMN: a notice is a sentence, and squeezed beside the buttons it
          wrapped a word to a line on a phone. */}
      {row.renewalNotice && (
        <div className="px-4 pb-3">
          <Callout variant="warn"><WithDates text={row.renewalNotice} /></Callout>
        </div>
      )}

      {/* A BANK ALSO READ THROUGH ITS OWN API (bunq, during its trial): the comparison is the point of
          this connection for now, so its verdict is the summary line and is not folded away. Words, not
          only colour: a passed verdict starts "Passed". */}
      {row.comparison && (
        <details open className="border-t border-border px-4 py-2.5">
          <summary className="cursor-pointer text-[12px] font-medium">
            Compared with {row.bankName}&apos;s own API <span className="font-normal text-muted-foreground">· <WithDates text={row.comparison.summary} /></span>
          </summary>
          <ul className="mt-1.5 flex flex-col gap-1 text-[12px] leading-relaxed text-muted-foreground">
            {comparisonLines(row.comparison).map((l) => (
              <li key={l.key} className={l.tone === "gap" ? TONE_TEXT.warn : undefined}><WithDates text={l.text} /></li>
            ))}
          </ul>
        </details>
      )}

      {sw?.phase === "trial" && (
        <details open className="border-t border-border px-4 py-2.5">
          <summary className="cursor-pointer text-[12px] font-medium">
            Switch {row.bankName} to this connection <span className="font-normal text-muted-foreground">· {sw.canSwitch ? "all conditions hold" : `${sw.conditions.filter((c) => !c.met).length} of ${sw.conditions.length} not yet met`}</span>
          </summary>
          <ul className="mt-1.5 flex flex-col gap-1 text-[12px] leading-relaxed text-muted-foreground">
            {sw.conditions.map((c) => (
              <li key={c.key} className={c.met ? undefined : TONE_TEXT.warn}>
                {c.met ? "Met" : "Not yet"}: {c.label}. <WithDates text={c.detail} />
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button size="sm" disabled={pending || !sw.canSwitch}
              onClick={() => {
                if (confirm(`Switch ${row.bankName} to this connection? Its API route is retired from today and keeps what it imported. This cannot be undone.`)) {
                  run(() => switchBank(row.sourceId));
                }
              }}>
              Switch {row.bankName}
            </Button>
          </div>
        </details>
      )}

      {sw?.phase === "retired" && !sw.keyRevoked && (
        <div className="flex flex-wrap items-center gap-3 px-4 pb-3">
          <div className="min-w-0 flex-1">
            <Callout variant="warn">
              Revoke the API key in the {row.bankName} app. {row.bankName}&apos;s API route is retired{sw.lastDay ? <> since <Dt iso={sw.lastDay} /></> : null}, but the key can still make payments until you revoke it there.
            </Callout>
          </div>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => confirmKeyRevoked(row.sourceId))}>
            I revoked it
          </Button>
        </div>
      )}

      <details className="border-t border-border px-4 py-2.5">
        <summary className="cursor-pointer text-[12px] font-medium">What your bank sends</summary>
        <ul className="mt-1.5 flex flex-col gap-1 text-[12px] leading-relaxed text-muted-foreground">
          {lines.map((l) => <li key={l.key}><WithDates text={l.text} /></li>)}
        </ul>
      </details>

      {msg && (
        <p role="status" className={`border-t border-border px-4 py-2.5 text-[12.5px] ${msg.ok ? "text-[var(--pos)]" : "text-[var(--neg)]"}`}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
