"use client";
import { useCallback, useState, useTransition } from "react";
import { AlertCircle, CheckCircle2, Circle, Clock, Loader2, Plug, RefreshCw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  connectSource, disconnectSource, startSync, testSource,
  type ActionResult, type SyncRange,
} from "@/app/sources/actions";
import type { BackfillCost, CredentialField } from "@/lib/sources/types";
import { callAction } from "@/lib/call-action";
import { notifyJobsChanged } from "@/lib/job-events";
import { useRefresh } from "@/lib/use-refresh";
import { useSyncSettled } from "@/lib/use-sync-settled";
import { WithAmounts } from "@/components/ui/money";

export type ConnectionView = {
  fingerprint: string | null; status: string; statusDetail: string | null;
  lastTestedAt: number | null; lastSyncedAt: number | null;
} | null;

const field =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] " +
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

const ago = (t: number | null) =>
  t ? new Date(t * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "never";

/* How far back a sync reaches.
 *
 * "Recent" stays the default and stays first, because it is the right answer
 * almost every time: it is what the button already did, it is fast, and
 * re-importing an overlap is free — the (account, external id) index makes a
 * repeat a no-op rather than a duplicate. The other two exist for the day you
 * connect a source and want the history behind it, which previously meant
 * knowing that `npm run backfill` existed. */
const RANGES: Array<{ value: SyncRange; label: string }> = [
  { value: "recent", label: "Last 90 days" },
  { value: "ytd", label: `Since 1 Jan ${new Date().getFullYear()}` },
  { value: "year", label: "Last 12 months" },
  { value: "all", label: "Everything" },
];

export function SourceCard({
  id, name, description, setupHint, fields, connection, capabilities, backfill,
}: {
  id: string; name: string; description: string; setupHint: string;
  fields: CredentialField[]; connection: ConnectionView;
  capabilities: Record<string, boolean>;
  backfill?: BackfillCost;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [range, setRange] = useState<SyncRange>("recent");
  const [pending, start] = useTransition();
  const connected = connection?.status === "connected";
  const errored = connection?.status === "error";
  /* EXPIRED IS NOT BROKEN (#82): a permission that ended on its date or was withdrawn
     at the bank. Muted, never red, and the way back is connecting again. */
  const expired = connection?.status === "expired";

  /* "Syncing X…" is the reply from when the job started: take it back once X has
     stopped, and re-read the card so its "Last sync" line is the result. */
  const [syncingSince, setSyncingSince] = useState<number | null>(null);
  const refresh = useRefresh();
  const settled = useCallback(() => { setResult(null); setSyncingSince(null); refresh(); }, [refresh]);
  useSyncSettled(id, syncingSince, settled);

  /* A sync can outlive the connection — a full backfill has taken over two
     minutes and finished, with the browser having already given up. Without
     this the rejection reached the error overlay as "Failed to fetch", which
     is both alarming and untrue: the work completed. */
  const run = (fn: () => Promise<ActionResult>, sync = false) =>
    start(async () => {
      const r = await callAction(fn);
      setResult(r.kind === "done" ? r.value : { ok: false, message: r.message });
      // Only a sync that STARTED leaves a line to take back; any other reply clears the wait.
      setSyncingSince(sync && r.kind === "done" && r.value.ok ? Date.now() : null);
      notifyJobsChanged();
    });

  /* `data-record`: one card per Source, so the word budget in
     `tests/smoke.spec.ts` skips it — see `aboveFold` there. */
  return (
    <div data-record className="rounded-xl bg-surface-2">
      <div className="flex flex-wrap items-start gap-3 px-4 py-3.5">
        {connected ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[var(--pos)]" aria-hidden />
          : errored ? <AlertCircle className="mt-0.5 size-4 shrink-0 text-[var(--neg)]" aria-hidden />
          : expired ? <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          : <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-semibold">{name}</span>
            <Badge variant={connected ? "secondary" : "outline"}>
              {connected ? "connected" : errored ? "error" : expired ? "expired" : "not connected"}
            </Badge>
            {Object.entries(capabilities).filter(([, v]) => v).map(([k]) => (
              <Badge key={k} variant="outline" className="font-normal">{k}</Badge>
            ))}
          </div>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">{description}</p>

          {connection && (
            <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-0.5 text-[11.5px] text-muted-foreground">
              {connection.fingerprint && (
                <div><dt className="inline">Key </dt><dd className="inline font-mono">{connection.fingerprint}</dd></div>
              )}
              <div><dt className="inline">Tested </dt><dd className="inline">{ago(connection.lastTestedAt)}</dd></div>
              <div><dt className="inline">Synced </dt><dd className="inline">{ago(connection.lastSyncedAt)}</dd></div>
            </dl>
          )}
          {connected && range !== "recent" && backfill?.speed === "slow" && (
            <p className="mt-1 flex items-start gap-1.5 text-[11.5px] text-muted-foreground">
              <Clock className="mt-0.5 size-3 shrink-0" aria-hidden />
              {backfill.note ?? "A full pull from this source takes several minutes."}
            </p>
          )}
          {connection?.statusDetail && (
            <p className={`mt-1 text-[11.5px] ${errored ? "text-[var(--neg)]" : "text-muted-foreground"}`}>
              <WithAmounts text={connection.statusDetail} />
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap gap-1.5">
          {connected ? (
            <>
              <select
                value={range} disabled={pending} aria-label={`How far back to sync ${name}`}
                onChange={(e) => setRange(e.target.value as SyncRange)}
                className="rounded-lg border border-border bg-background px-2 py-1 text-[12px] disabled:opacity-55"
              >
                {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </select>
              <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => startSync(id, range), true)}>
                {pending ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />} Sync
              </Button>
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => testSource(id))}>Test</Button>
              <Button size="sm" variant="ghost" disabled={pending}
                onClick={() => { if (confirm(`Disconnect ${name}? Imported data is kept.`)) run(() => disconnectSource(id)); }}
                aria-label={`Disconnect ${name}`}>
                <Trash2 className="size-3.5" />
              </Button>
            </>
          ) : (
            <Button size="sm" variant={open ? "ghost" : "default"} onClick={() => setOpen((o) => !o)}>
              <Plug className="size-3.5" /> {open ? "Cancel" : "Connect"}
            </Button>
          )}
        </div>
      </div>

      {open && !connected && (
        <form
          className="flex flex-col gap-3 border-t border-border px-4 py-3.5"
          action={(fd) => run(() => connectSource(id, fd))}
        >
          <p className="text-[12px] leading-relaxed text-muted-foreground">{setupHint}</p>
          {fields.map((f) => (
            <label key={f.key} className="flex flex-col gap-1.5">
              <span className="text-[11.5px] font-medium text-muted-foreground">
                {f.label}{!f.required && " (optional)"}
              </span>
              {f.options ? (
                <select name={f.key} defaultValue={f.options[0]} required={f.required} className={field}>
                  {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : (
                <input
                  name={f.key} type={f.type === "secret" ? "password" : "text"}
                  placeholder={f.placeholder} required={f.required} className={field}
                  autoComplete="off" spellCheck={false}
                />
              )}
              {f.help && <span className="text-[11px] text-muted-foreground/80">{f.help}</span>}
            </label>
          ))}
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? <><Loader2 className="size-3.5 animate-spin" /> Verifying…</> : "Connect & verify"}
            </Button>
            <span className="text-[11.5px] text-muted-foreground">
              Verified before saving — a key that fails is never stored.
            </span>
          </div>
        </form>
      )}

      {result && (
        <p className={`border-t border-border px-4 py-2.5 text-[12.5px] ${result.ok ? "text-[var(--pos)]" : "text-[var(--neg)]"}`}>
          <WithAmounts text={result.message} />
        </p>
      )}
    </div>
  );
}
