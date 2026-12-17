"use client";
import { useEffect, useState, useTransition } from "react";
import { JOBS_FINISHED } from "@/lib/job-events";
import { CandlestickChart, Check, Loader2, Pencil } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { setSecuritySymbol } from "@/app/prices/actions";
import { DataTable } from "@/components/ui/data-table";
import { Dt } from "@/components/ui/date-text";
import { WithAmounts } from "@/components/ui/money";
import { TONE_TEXT } from "@/components/ui/tone";
import { useDeferredRead } from "@/lib/use-deferred-read";
import type { ClassConflict } from "@/domain/market";

export type SecurityView = {
  id: string; name: string; isin: string | null; symbol: string | null;
  currency: string | null; exchange: string | null; manualSymbol: boolean;
  resolveError: string | null;
  lastPrice?: number; lastPriceDate?: string; priceDays: number;
  wrongProvider?: boolean;
  classConflict: ClassConflict | null;
};

/** A price older than this is stale enough to say so. */
const STALE_DAYS = 5;

/* ---------------------------------------------------------------------------
   THE TABLE FETCHES ITSELF, AND THE PAGE USED TO HAND IT OVER.

   `/settings` cost 350 ms against 6 ms for `/account`, and this list was
   59 ms of it: a last close and a stored-day count per instrument, asked for
   one at a time. Batching that into one grouped read took it to 24 ms, which
   is as cheap as a `count(*)` over 202,307 closes gets — and every reader was
   still paying it to open Preferences, because the page cannot see which panel
   the hash named. This card is mounted only when Providers is open, so its own
   mount is the decision the server could not make (issue 188).

   THE ROWS ARE THE PANEL'S SUBSTANCE, SO THE WAIT IS SAID OUT LOUD rather than
   drawn as an empty table. `Empty` means "there is nothing here", which about a
   hundred instruments would make false.
--------------------------------------------------------------------------- */

/* NO REFRESH BUTTON, AND THERE WAS ONE. It ran a whole price sync inside a
   server action, so its reply waited for every instrument and re-rendered the
   page around it — and it was the second "fetch now" control in the app, three
   levels down, beside the Sync in the app bar that fetched everything except
   prices. Sync fetches prices now (`startSyncAll`), through the same job the
   automatic refresh uses. What stays here is what only this card can do:
   correct a listing the provider got wrong. */
export function MarketDataCard() {
  /* RE-READ AFTER ANYTHING THAT MOVES A PRICE OR A SYMBOL. A sync writes closes
     and a correction rewrites a listing; both used to be invisible until the
     next navigation, because neither `revalidatePath` nor a prop redraw reaches
     a figure the page no longer computes. */
  const { value, error, reload } = useDeferredRead<{ securities: SecurityView[] }>(
    "/internal/securities",
  );
  const securities = value?.securities;

  /* A SYNC FINISHING ELSEWHERE re-reads the table — the closes and listings it
     shows are what a price job writes. */
  useEffect(() => {
    window.addEventListener(JOBS_FINISHED, reload);
    return () => window.removeEventListener(JOBS_FINISHED, reload);
  }, [reload]);

  const priced = securities?.filter((x) => x.symbol && x.priceDays > 0 && !x.wrongProvider).length ?? 0;
  const today = Date.now();

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2.5">
          <CandlestickChart className="size-4 text-[var(--chart-5)]" aria-hidden />
          <CardTitle>Market data</CardTitle>
          {securities && (
            <Badge variant="outline">{priced}/{securities.length} priced</Badge>
          )}
        </div>
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          Daily closes from Yahoo Finance — no key needed. Instruments are matched to a listing
          via openFIGI, preferring the <strong>euro line on Xetra</strong> so no currency
          conversion is dragged into your returns. FX, where it is needed, comes from the ECB.
          Closes refresh on their own each trading day; <strong>Sync</strong> in the top bar
          fetches them now.
        </p>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {/* THREE STATES, SAID APART. An empty table would read as "you hold
            nothing", which is the confidently-wrong shape this project exists
            to avoid — AGENTS.md § A FIGURE THAT IS NOT THERE: the reason names
            the condition.

            AND THE FAILURE IS SAID EVEN WHEN A TABLE IS ALREADY ON SCREEN. It
            used to be drawn only in place of the rows, so a re-read that failed
            after a price sync left the PRE-SYNC table up with nothing to say it
            was stale — a figure that is no longer true and does not admit it,
            which is the exact failure `use-refresh.ts` was written about. */}
        {error && (
          <p className={`text-[12.5px] ${TONE_TEXT.warn}`} data-slot="securities-failed">
            Khipu could not read your instruments just now, so anything below is from before.
            Reload to try again.
          </p>
        )}
        {!securities && !error && (
          /* `aria-busy` is what the smoke suite waits on before it counts words:
             while this line stands, the AI card below sits above the fold, and
             the count measured the fetch's timing instead of the page (khipu-private#226). */
          <p className="text-[12.5px] text-muted-foreground" data-slot="securities-pending"
            role="status" aria-busy="true">
            Loading your instruments…
          </p>
        )}

        {securities && <DataTable
          rows={securities}
          rowKey={(sec) => sec.id}
          pageSize={10}
          initialSort={{ key: "days", dir: "desc" }}
          searchPlaceholder="Filter instruments…"
          columns={[
            {
              key: "name", header: "Instrument",
              sort: (sec) => sec.name, search: (sec) => `${sec.name} ${sec.isin ?? ""} ${sec.symbol ?? ""}`,
              render: (sec) => (
                <div>
                  <div className="max-w-[20rem] truncate" title={sec.name}>{sec.name}</div>
                  <div className="text-[10.5px] text-muted-foreground">
                    {sec.isin ?? "no ISIN"}{sec.exchange ? ` · ${sec.exchange}` : ""}
                  </div>
                  {sec.resolveError && (
                    <div className={`text-[10.5px] ${TONE_TEXT.warn}`}>{sec.resolveError}</div>
                  )}
                  {/* SAID, NOT SETTLED (ADR-0041): the listing is shared and routes
                      on the first class it was filed under; this reader's import
                      says another, and only the reader can tell which is right. */}
                  {sec.classConflict && (
                    <div className={`text-[10.5px] ${TONE_TEXT.warn}`}>
                      Your import calls this {sec.classConflict.mine}; it is priced as {sec.classConflict.routed}.
                    </div>
                  )}
                  {sec.wrongProvider && (
                    <div className="text-[10.5px] text-[var(--chart-4)]">
                      A coin, matched by a provider that does not price coins. Its price is not this coin's.
                    </div>
                  )}
                </div>
              ),
            },
            {
              key: "symbol", header: "Symbol", sort: (sec) => sec.symbol ?? "~",
              render: (sec) => (
                <SymbolCell id={sec.id} symbol={sec.symbol} manual={sec.manualSymbol}
                  onSaved={reload} />
              ),
            },
            {
              key: "price", header: "Last close", align: "right",
              sort: (sec) => sec.lastPriceDate ?? "",
              render: (sec) => {
                const ageDays = sec.lastPriceDate
                  ? Math.floor((today - Date.parse(sec.lastPriceDate)) / 86_400_000) : undefined;
                const stale = ageDays !== undefined && ageDays > STALE_DAYS;
                return sec.lastPrice != null ? (
                  <>
                    <span className="font-semibold"><WithAmounts text={`${sec.lastPrice.toFixed(2)} ${sec.currency}`} /></span>
                    <div className={`text-[10.5px] ${stale ? "text-[var(--chart-4)]" : "text-muted-foreground"}`}>
                      <Dt iso={sec.lastPriceDate} />{stale ? ` · ${ageDays}d old` : ""}
                    </div>
                  </>
                ) : <span className="text-muted-foreground">—</span>;
              },
            },
            {
              key: "days", header: "History", align: "right", secondary: true,
              sort: (sec) => sec.priceDays,
              render: (sec) => (
                <span className="text-muted-foreground">
                  {sec.priceDays ? `${sec.priceDays.toLocaleString()}d` : "—"}
                </span>
              ),
              total: (rows) => `${rows.reduce((n, x) => n + x.priceDays, 0).toLocaleString()}d`,
            },
          ]}
        />}

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Click a symbol to correct it — useful when a fund resolves to a thin secondary listing.
          A symbol is verified against the provider before it is saved, and a manual choice is
          never overwritten by a later sync.
        </p>
      </CardContent>
    </Card>
  );
}

function SymbolCell({ id, symbol, manual, onSaved }: {
  id: string; symbol: string | null; manual: boolean;
  /** Re-read the list: the row's own symbol, and its price, have just changed. */
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(symbol ?? "");
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);

  const commit = () => start(async () => {
    const r = await setSecuritySymbol(id, draft);
    if (r.ok) { setEditing(false); setErr(null); onSaved(); } else setErr(r.message);
  });

  if (editing) {
    return (
      <span className="inline-flex flex-col gap-1">
        <span className="inline-flex items-center gap-1">
          <input
            autoFocus value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditing(false); }}
            placeholder="VWCE.DE" spellCheck={false}
            className="w-28 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11.5px]"
          />
          <Button size="sm" variant="ghost" disabled={pending} onClick={commit}>
            {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
          </Button>
        </span>
        {err && <span className="text-[10.5px] text-[var(--neg)]">{err}</span>}
      </span>
    );
  }

  return (
    <button onClick={() => setEditing(true)}
      className="group inline-flex items-center gap-1.5 font-mono text-[11.5px] hover:underline">
      {symbol ?? <span className="text-[var(--chart-4)]">set symbol</span>}
      {manual && <Badge variant="outline" className="font-sans text-[9px]">manual</Badge>}
      <Pencil className="size-3 opacity-0 transition-opacity group-hover:opacity-60" />
    </button>
  );
}
