"use client";
import { useState, useTransition, type ReactNode } from "react";
import { CheckCircle2, Circle, Copy, Download, Landmark, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout, Section } from "@/components/ui/section";
import { Dt } from "@/components/ui/date-text";
import { inputClass } from "@/components/ui/field";
import {
  downloadApplicationPublicKey, generateApplicationKey, removeApplication, rotateApplicationKey,
  saveApplicationId, testApplication,
} from "@/app/sources/application-actions";
import { isoDay } from "@/lib/iso-day";
import { useRefresh } from "@/lib/use-refresh";
import { callAction } from "@/lib/call-action";
import { downloadText } from "@/lib/download-text";
import type { BankApplicationView } from "@/services/bank-application";

/* ---------------------------------------------------------------------------
   SETTINGS › PROVIDERS › BANK CONNECTIONS: THE READER'S OWN APPLICATION (#83,
   spec #73 stories 4 to 9, ADR-0016).

   THE ONE SURFACE THAT NAMES THE VENDOR, and a test holds it to that: everywhere
   else a reader meets this feature it is "your bank application", with a link
   back here. The vendor is named once because this card is where a reader has to
   go and do something in somebody else's console, and "the vendor" is not an
   instruction anyone can follow. The links go to the vendor's own documentation
   pages, which are the ones this repository's research verified; the console
   itself is reached from them.

   THREE STEPS IN THE ORDER THE CONSOLE ASKS FOR THEM: a key pair made here (the
   private half never leaves this machine and is never shown), the application
   registered over there with the public half and the redirect URL, then the
   application id pasted back and tested. Test sends the redirect URL shown on
   this card, so a typo in the whitelist is caught by the step that follows it.

   A BANK CANNOT BE READ UNTIL TEST PASSES, so the state is a badge in the title
   and not a footnote. A failed Test is a verdict (red, the vendor's own code in
   the sentence), not an error: the card keeps what was typed and says what to fix.

   NO KEY IN ANY PROP OR RESULT. `BankApplicationView` has no key field; the
   download comes back from an action as the PUBLIC half and becomes a file here.
--------------------------------------------------------------------------- */

const CONTROL_PANEL_GUIDE = "https://enablebanking.com/docs/api/control-panel/";
const LINKED_ACCOUNTS_GUIDE = "https://enablebanking.com/docs/api/linked-accounts/";
const PUBLIC_KEY_FILE = "khipu-bank-application-public.pem";

const BADGE = {
  none: "not set up", configured: "not tested", connected: "connected", error: "error",
} as const;

type Msg = { ok: boolean; text: string } | null;

function Step({ n, done, title, children }: { n: number; done: boolean; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden>
        {done ? <CheckCircle2 className="size-4 text-[var(--pos)]" /> : <Circle className="size-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-[13px] font-semibold"><span className="mr-1.5 tnum text-muted-foreground">{n}</span>{title}</h3>
        <div className="mt-1.5 flex flex-col gap-2 text-[12.5px] leading-relaxed text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

export function BankApplicationCard({ application, redirect }: {
  application: BankApplicationView;
  redirect: { url: string | null; https: boolean; reason: string | null };
}) {
  const [pending, start] = useTransition();
  const refresh = useRefresh();
  const [msg, setMsg] = useState<Msg>(null);
  const [copied, setCopied] = useState(false);
  const [appId, setAppId] = useState(application.appId ?? "");
  /* A refused removal offers to go ahead anyway, which is for a key that no longer opens. */
  const [forceRemove, setForceRemove] = useState(false);

  const { hasKey, state } = application;

  /* `callAction`, because Test and removal wait on the vendor and a dropped connection must not read as a failure. */
  const run = (fn: () => Promise<{ ok: boolean; message: string; publicKey?: string }>, then?: (r: { ok: boolean; publicKey?: string }) => void) =>
    start(async () => {
      const r = await callAction(fn);
      if (r.kind !== "done") { setMsg({ ok: false, text: r.message }); return; }
      setMsg({ ok: r.value.ok, text: r.value.message });
      then?.(r.value);
      /* PAIRED WITH THE ACTION, which no longer revalidates (AGENTS.md § Performance, rule 3). */
      refresh();
    });

  const download = (publicKey?: string) => { if (publicKey) downloadText(PUBLIC_KEY_FILE, publicKey); };

  const copy = async () => {
    if (!redirect.url) return;
    try { await navigator.clipboard.writeText(redirect.url); setCopied(true); } catch { setCopied(false); }
  };

  return (
    <Section
      icon={Landmark}
      title="Bank connections"
      badges={<Badge variant={state === "connected" ? "secondary" : "outline"}>{BADGE[state]}</Badge>}
      description={<>
        Reads your banks through Enable Banking, using an application only you hold, so nobody else&apos;s key opens
        your accounts. Three steps, once.
      </>}
    >
      {!redirect.https && redirect.reason && <Callout variant="warn">{redirect.reason}</Callout>}

      <ol className="flex flex-col gap-4">
        <Step n={1} done={hasKey} title="Make a key">
          {!hasKey ? (
            <>
              <p>The private half stays encrypted on this machine and is never shown. You download the public half.</p>
              <div>
                <Button type="button" size="sm" disabled={pending} onClick={() => run(generateApplicationKey, (r) => r.ok && download(r.publicKey))}>
                  {pending ? <Loader2 className="size-3.5 animate-spin" /> : null} Generate key
                </Button>
              </div>
            </>
          ) : (
            <>
              <p>
                Key made {application.keyAgeDays === 0 ? "today" : `${application.keyAgeDays} days ago`}
                {application.keyType ? ` (${application.keyType})` : ""}.
                {application.rotationSuggested && " Rotating is a suggestion at this age, never a requirement."}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={pending}
                  onClick={() => run(downloadApplicationPublicKey, (r) => r.ok && download(r.publicKey))}>
                  <Download className="size-3.5" aria-hidden /> Download public key
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={pending}
                  onClick={() => {
                    if (confirm("Rotate the key? Banks cannot be read until you upload the new public half and press Test.")) {
                      run(rotateApplicationKey, (r) => r.ok && download(r.publicKey));
                    }
                  }}>
                  <RefreshCw className="size-3.5" aria-hidden /> Rotate key
                </Button>
              </div>
            </>
          )}
        </Step>

        <Step n={2} done={state === "connected"} title="Register it in the Control Panel">
          <ul className="list-disc space-y-1 pl-4">
            <li>
              Create a production application (<a className="underline" href={CONTROL_PANEL_GUIDE} target="_blank" rel="noreferrer">Control Panel guide</a>).
            </li>
            <li>Upload the public key you downloaded.</li>
            <li>
              Add this redirect URL:{" "}
              {redirect.url ? (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px] text-foreground break-all">{redirect.url}</code>
                  <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[11.5px]" onClick={copy}>
                    <Copy className="size-3" aria-hidden /> {copied ? "Copied" : "Copy"}
                  </Button>
                </span>
              ) : "available once APP_BASE_URL is set."}
            </li>
            <li>
              Link the accounts you want read (<a className="underline" href={LINKED_ACCOUNTS_GUIDE} target="_blank" rel="noreferrer">linked accounts</a>).
              Until the application is approved, accounts you do not link come back empty.
            </li>
          </ul>
        </Step>

        <Step n={3} done={state === "connected"} title="Paste the application id, then Test">
          <form className="flex flex-wrap items-center gap-2" action={() => start(async () => {
            const saved = await callAction(() => saveApplicationId(appId));
            if (saved.kind !== "done") { setMsg({ ok: false, text: saved.message }); return; }
            if (!saved.value.ok) { setMsg({ ok: false, text: saved.value.message }); return; }
            refresh();
            const tested = await callAction(() => testApplication(undefined, redirect.url ?? undefined));
            setMsg(tested.kind === "done" ? { ok: tested.value.ok, text: tested.value.message } : { ok: false, text: tested.message });
            refresh();
          })}>
            <label className="sr-only" htmlFor="bank-application-id">Application id</label>
            <input id="bank-application-id" value={appId} onChange={(e) => setAppId(e.target.value)} disabled={!hasKey || pending}
              placeholder="Application id" autoComplete="off" spellCheck={false} className={`${inputClass} max-w-xs font-mono`} />
            <Button type="submit" size="sm" disabled={!hasKey || pending || !appId.trim()}>
              {pending ? <><Loader2 className="size-3.5 animate-spin" /> Testing…</> : "Save & test"}
            </Button>
          </form>
          {application.stateDetail && (
            <p className={state === "error" ? "text-[var(--neg)]" : state === "connected" ? "text-[var(--pos)]" : undefined}>
              {application.stateDetail}
              {application.lastTestedAt && <> Tested <Dt iso={isoDay(application.lastTestedAt)} />.</>}
            </p>
          )}
        </Step>
      </ol>

      {msg && <p role="status" className={`text-[12.5px] ${msg.ok ? "text-[var(--pos)]" : "text-[var(--neg)]"}`}>{msg.text}</p>}

      {state !== "none" && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button type="button" size="sm" variant="ghost" disabled={pending}
            onClick={() => {
              if (!confirm("Remove the application? Every bank session is ended. Imported accounts and transactions are kept.")) return;
              run(() => removeApplication(false), (r) => setForceRemove(!r.ok));
            }}>
            <Trash2 className="size-3.5" aria-hidden /> Remove application
          </Button>
          {forceRemove && (
            <Button type="button" size="sm" variant="ghost" disabled={pending}
              onClick={() => run(() => removeApplication(true), (r) => setForceRemove(!r.ok))}>
              Remove anyway
            </Button>
          )}
          <span className="text-[11.5px] text-muted-foreground">
            Your imported accounts and transactions are kept. Delete the application in the console too.
          </span>
        </div>
      )}
    </Section>
  );
}
