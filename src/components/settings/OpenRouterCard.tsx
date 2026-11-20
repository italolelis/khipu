"use client";
import { useState, useTransition } from "react";
import { Brain, CheckCircle2, Circle, Eye, KeyRound, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { connectOpenRouter, saveAiModels } from "@/app/ai/actions";
import { WithAmounts } from "@/components/ui/money";
import { useDeferredRead } from "@/lib/use-deferred-read";
import type { ConnectionView } from "./SourceCard";

const field = "w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/**
 * The key field, for a first key and for a replacement.
 *
 * ONE FORM FOR BOTH, because both are the same Operation: `connectOpenRouter`
 * checks the key with OpenRouter BEFORE it writes, so a replacement that is
 * refused leaves the working key stored and the card connected. That is what
 * makes offering "Replace key" on a connected card safe, and the replace mode
 * says so. It used to be drawn only while the card read "not connected", so a
 * saved key could be neither rotated nor corrected from the UI.
 *
 * The mode is a prop rather than the card's state so a server render can draw
 * both — `openrouter-card.test.tsx`.
 */
export function OpenRouterKeyForm({
  mode, pending, onSubmit, onCancel,
}: {
  mode: "connect" | "replace"; pending: boolean;
  onSubmit: (fd: FormData) => void; onCancel?: () => void;
}) {
  const replacing = mode === "replace";
  return (
    <form className="flex flex-col gap-3" action={onSubmit}>
      <p className="text-[12px] text-muted-foreground">
        Key from <span className="font-mono">openrouter.ai/keys</span>. Encrypted at rest,
        never returned to the browser.
        {replacing && " It is checked before it is saved: if OpenRouter refuses it, your current key stays."}
      </p>
      <label className="flex flex-col gap-1.5">
        <span className="text-[11.5px] font-medium text-muted-foreground">
          {replacing ? "New API key" : "API key"}
        </span>
        <input name="apiKey" type="password" required autoComplete="off" spellCheck={false}
          placeholder="sk-or-v1-…" className={field} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending} className="w-fit">
          {pending
            ? <><Loader2 className="size-3.5 animate-spin" /> Verifying…</>
            : replacing ? "Replace & verify" : "Connect & verify"}
        </Button>
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>Cancel</Button>
        )}
      </div>
    </form>
  );
}

export function OpenRouterCard({
  connection, categoriseModels, adviseModels, spend,
}: {
  connection: ConnectionView; categoriseModels: string; adviseModels: string;
  spend: { calls: number; totalUsd: number };
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showSnap, setShowSnap] = useState(false);
  const [replacing, setReplacing] = useState(false);
  /* ITS OWN TRANSITION, because the replace form sits beside "Save models":
     sharing `pending` would read "Verifying…" under a key nobody sent while
     only the models were being saved. */
  const [verifying, startKey] = useTransition();
  const connected = connection?.status === "connected";

  const submitKey = (fd: FormData) => startKey(async () => {
    const r = await connectOpenRouter(fd);
    setMsg({ ok: r.ok, text: r.message });
    // Fold only on success: a refused key leaves the field open to try again.
    if (r.ok) setReplacing(false);
  });

  /* BUILT WHEN IT IS ASKED FOR, AND IT USED TO BE BUILT EVERY TIME. The text is
     the whole read model — `getFinanceData`, net worth, the month's cashflow,
     the runway — and it sat in a prop behind a disclosure that starts closed,
     so every visit to any settings panel paid for a string almost nobody
     unfolds (khipu-private#188). `enabled` is the toggle itself, so the cost lands on the
     click that wants it and never before. */
  const preview = useDeferredRead<{ snapshot: string }>("/internal/ai/snapshot", showSnap);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2.5">
          <Brain className="size-4 text-[var(--chart-7)]" aria-hidden />
          <CardTitle>AI — OpenRouter</CardTitle>
          {connected
            ? <Badge variant="secondary"><CheckCircle2 className="mr-1 size-3" />connected</Badge>
            : <Badge variant="outline"><Circle className="mr-1 size-3" />not connected</Badge>}
          {spend.calls > 0 && (
            <Badge variant="outline">{spend.calls} calls · <span data-privacy-exempt="ai-spend">${spend.totalUsd.toFixed(4)}</span></Badge>
          )}
        </div>
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          Powers rule suggestions for the uncategorised tail, and the insights analysis.
          The model <strong className="text-foreground">proposes rules — it never assigns
          categories directly</strong>, so your aggregates stay deterministic and auditable.
        </p>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {!connected ? (
          <OpenRouterKeyForm mode="connect" pending={verifying} onSubmit={submitKey} />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11.5px] text-muted-foreground">
              <span>Key <span className="font-mono">{connection?.fingerprint}</span></span>
              {connection?.statusDetail && <span>{connection.statusDetail}</span>}
              {!replacing && (
                <Button type="button" size="sm" variant="link" className="h-auto p-0 text-[11.5px]"
                  onClick={() => { setMsg(null); setReplacing(true); }}>
                  <KeyRound className="size-3.5" aria-hidden /> Replace key
                </Button>
              )}
            </div>

            {replacing && (
              <OpenRouterKeyForm mode="replace" pending={verifying} onSubmit={submitKey}
                onCancel={() => { setMsg(null); setReplacing(false); }} />
            )}

            <form className="flex flex-col gap-3" action={(fd) => start(async () => {
              const r = await saveAiModels(fd);
              setMsg({ ok: r.ok, text: r.message });
            })}>
              <label className="flex flex-col gap-1.5">
                <span className="text-[11.5px] font-medium text-muted-foreground">
                  Categorisation models — first is preferred, rest are fallbacks
                </span>
                <input name="categoriseModels" defaultValue={categoriseModels} className={field} />
                <span className="text-[11px] text-muted-foreground/80">
                  High volume, cheap classification. Must support structured outputs.
                </span>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[11.5px] font-medium text-muted-foreground">Advice models</span>
                <input name="adviseModels" defaultValue={adviseModels} className={field} />
                <span className="text-[11px] text-muted-foreground/80">
                  Low volume, wants the strongest reasoning you are willing to pay for. Writes
                  the plan and the holdings review in one call.
                </span>
              </label>
              <Button type="submit" size="sm" variant="outline" disabled={pending} className="w-fit">
                Save models
              </Button>
            </form>
          </>
        )}

        {msg && (
          <p className={`text-[12.5px] ${msg.ok ? "text-[var(--pos)]" : "text-[var(--neg)]"}`}>{msg.text}</p>
        )}

        <div className="rounded-lg border border-dashed border-border px-3.5 py-3">
          <button onClick={() => setShowSnap((v) => !v)}
            className="flex items-center gap-1.5 text-[12.5px] font-medium hover:underline">
            <Eye className="size-3.5" /> {showSnap ? "Hide" : "Show"} exactly what gets sent
          </button>
          <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
            Rule suggestions send merchant strings only. The insights analysis sends the brief
            below — computed findings, aggregate figures, your account names with balances and
            your holdings by name. No merchant names, no individual transactions, no IBANs.
          </p>
          {showSnap && (
            /* THREE STATES AND THEY ARE SAID APART. An empty box would read as
               "nothing is sent", which is the one thing this disclosure must
               never imply by accident — AGENTS.md § A FIGURE THAT IS NOT THERE:
               the reason names the condition. */
            <pre className="mt-2.5 max-h-72 overflow-auto rounded bg-surface-2 p-3 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap">
              {preview.error
                ? "Khipu could not build the preview just now. Reload to try again."
                : preview.value ? <WithAmounts text={preview.value.snapshot} /> : "Building the preview…"}
            </pre>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
