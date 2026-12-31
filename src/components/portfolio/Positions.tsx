"use client";
import { useState, useTransition } from "react";
import { Check, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { Section } from "@/components/ui/section";
import { DataTable, type Column } from "@/components/ui/data-table";
import { setMarketValue } from "@/app/portfolio/actions";
import { setSecuritySymbol } from "@/app/prices/actions";
import { pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import { costOf, inferAssetClass, inferGeography, type PortfolioSummary, type Position } from "@/lib/portfolio";
import { TONE_TEXT } from "@/components/ui/tone";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   THE TABLE EVERYTHING ELSE IS DERIVED FROM.

   FIVE COLUMNS, AND THE REST BEHIND ONE BUTTON. It had nine: the same row answered what a
   thing is, where it is held, how many, at what cost, and what share of the whole it is,
   and on a laptop none of them had room. What the reader came with is "what is it, what
   did I pay, what is it worth"; the other four are one press away and searchable either
   way, so "bunq" finds what is held there whether or not the column is showing.

   Nothing is computed differently. The same `analysePortfolio` summary the hero is
   built from is handed down whole, so a figure in this view and the figure above it
   cannot disagree.
--------------------------------------------------------------------------- */

export function Positions({ summary, currency, accountNames }: {
  summary: PortfolioSummary; currency: string;
  /** `accountId` → the broker's own name, for the per-row answer. */
  accountNames: Map<string, string>;
}) {
  const [all, setAll] = useState(false);
  const broker = (id?: string) => (id ? accountNames.get(id) ?? id : "–");
  const quiet = "text-muted-foreground";
  const columns: Column<Position>[] = [
    {
      key: "name", header: "Name", sort: (p) => p.name,
      search: (p) => [p.name, p.isin, inferAssetClass(p), inferGeography(p), broker(p.accountId)].join(" "),
      render: (p) => (
        <div>
          {/* CUT ON A WIDE SCREEN, WRAPPED ON A PHONE: two classes of one fund differ only in
             their last word, and a phone's column cut both to "Vanguard FTSE All-…". */}
          <div className="max-w-[24rem] font-medium text-pretty sm:truncate" title={p.name}>{p.name}</div>
          {all && <div className="text-sm text-muted-foreground">{inferGeography(p)}{p.isin ? ` · ${p.isin}` : ""}</div>}
        </div>
      ),
    },
    {
      key: "class", header: "Kind", secondary: true, sort: (p) => inferAssetClass(p),
      render: (p) => <span className={quiet}>{inferAssetClass(p)}</span>,
    },
    /* WHERE IT IS HELD, per row. An instrument held at two brokers is two rows with one
       name, and this is the only thing telling them apart. */
    ...(all ? [{
      key: "broker", header: "Broker", secondary: true, sort: (p) => broker(p.accountId),
      render: (p) => <span className={quiet}>{broker(p.accountId)}</span>,
    }, {
      key: "shares", header: "Shares", align: "right", secondary: true, sort: (p) => p.shares ?? 0,
      render: (p) => (
        <span className={quiet}>{p.shares?.toLocaleString(undefined, { maximumFractionDigits: 4 }) ?? "–"}</span>
      ),
    }] satisfies Column<Position>[] : []),
    {
      key: "cost", header: "Paid in", align: "right", secondary: true, sort: costOf,
      render: (p) => <span className={quiet}><Money n={costOf(p)} currency={currency} /></span>,
      total: (rows) => <Money n={rows.reduce((s, p) => s + costOf(p), 0)} currency={currency} />,
    },
    {
      key: "mv", header: "Worth", align: "right", sort: (p) => p.marketValue ?? 0,
      render: (p) => (
        <MarketValueCell id={p.id} value={p.marketValue} currency={currency} isin={p.isin} symbol={p.symbol} />
      ),
      total: (rows) => <Money n={rows.reduce((s, p) => s + p.effective, 0)} currency={currency} />,
    },
    {
      key: "gain", header: "Gain", align: "right", sort: (p) => p.gain ?? 0,
      render: (p) => p.gain === undefined
        ? <span className={quiet}>–</span>
        : (
          <span className={cn("font-medium whitespace-nowrap", TONE_TEXT[p.gain >= 0 ? "pos" : "neg"])}>
            <Money n={p.gain} currency={currency} signed />
            {all && ` (${pct(p.gainPct ?? 0, 0)})`}
          </span>
        ),
    },
    ...(all ? [{
      key: "weight", header: "Share", align: "right", secondary: true, sort: (p) => p.weight,
      render: (p) => pct(p.weight),
      total: (rows) => pct(rows.reduce((s, p) => s + p.weight, 0), 0),
    }] satisfies Column<Position>[] : []),
  ];

  return (
    <Section title="Positions" description="Select an amount under Worth to type your own."
      actions={
        <Button size="sm" variant="outline" aria-pressed={all} onClick={() => setAll((v) => !v)} className="max-sm:hidden">
          {all ? "Fewer columns" : "All columns"}
        </Button>
      }>
      <DataTable
        rows={summary.positions}
        rowKey={(p) => String(p.id ?? p.name)}
        /* The app's default, not a number chosen here: a row on this table is the
           same height as a row on the other two paged screens, so it pages the
           same way. See `page-size.ts` for where 25 came from. */
        pageSize={DEFAULT_PAGE_SIZE}
        initialSort={{ key: "mv", dir: "desc" }}
        searchPlaceholder="Search positions"
        columns={columns}
      />
    </Section>
  );
}

function MarketValueCell({
  id, value, currency, isin, symbol,
}: {
  id?: number; value?: number; currency: string;
  isin?: string;
  /** The ticker this instrument resolved to. Absent means it never has. */
  symbol?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value?.toString() ?? "");
  const [pending, start] = useTransition();
  const [saved, setSaved] = useState(false);

  if (!id) return <span className="text-muted-foreground">–</span>;

  const commit = () => start(async () => {
    const n = draft.trim() === "" ? null : Number(draft.replace(",", "."));
    await setMarketValue(id, n);
    setEditing(false); setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  });

  if (editing) {
    return (
      <span className="inline-flex items-center gap-1">
        <NumberInput
          autoFocus value={draft}
          onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditing(false); }}
          className="w-24 rounded border border-border bg-background px-1.5 py-0.5 text-right text-sm tnum"
          placeholder="0.00"
          onValueChange={(v) => setDraft(v)}
        />
        <Button size="sm" variant="ghost" disabled={pending} onClick={commit}>
          <Check className="size-3.5" />
        </Button>
      </span>
    );
  }

  /* AN UNPRICEABLE POSITION IS OFFERED THE PERMANENT FIX, NOT THE MONTHLY ONE.
     A holding with no market value used to get one prompt — "set value" — for
     two entirely different situations. If the instrument has a ticker, it is
     simply waiting for the next sync and typing a figure is reasonable. If it
     has none, no sync will ever price it, and a hand-typed figure is a number
     the reader has to remember to retype for as long as they hold it. Giving a
     ticker fixes it once and the position prices itself from then on. */
  if (value === undefined && !symbol && isin) {
    return <TickerCell isin={isin} />;
  }

  return (
    <button onClick={() => setEditing(true)}
      className="group inline-flex items-center gap-1.5 tnum hover:underline">
      {/* THE PENCIL IS BEFORE THE FIGURE, so the hidden one does not push the column off the edge
          its heading and its total stand on. */}
      {saved
        ? <Check className="size-3 text-[var(--pos)]" />
        : <Pencil className="size-3 opacity-0 transition-opacity group-hover:opacity-60" />}
      {value !== undefined
        ? <span className="font-semibold"><Money n={value} currency={currency} /></span>
        : <span className={TONE_TEXT.warn}>set value</span>}
    </button>
  );
}

/**
 * Give an instrument a ticker, from the table.
 *
 * The mapping is verified before it is stored — `setSymbol` fetches against the
 * symbol and refuses one that returns nothing, because a plausible-looking
 * ticker for the wrong listing prices the position in the wrong currency and
 * every figure above it inherits that silently.
 */
function TickerCell({ isin }: { isin: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const commit = () => start(async () => {
    setError(null);
    const r = await setSecuritySymbol(isin.toUpperCase(), draft.trim());
    if (r.ok) { setEditing(false); setDraft(""); } else { setError(r.message); }
  });

  if (editing) {
    return (
      <span className="inline-flex flex-col items-end gap-1">
        <span className="inline-flex items-center gap-1">
          <input
            autoFocus value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") { setEditing(false); setError(null); }
            }}
            className="w-28 rounded border border-border bg-background px-1.5 py-0.5 text-right text-sm"
            placeholder="EXS1.DE" autoCapitalize="characters" spellCheck={false}
          />
          <Button size="sm" variant="ghost" disabled={pending || !draft.trim()} onClick={commit}>
            <Check className="size-3.5" />
          </Button>
        </span>
        {error && <span className={cn("max-w-[16rem] text-sm", TONE_TEXT.neg)}>{error}</span>}
      </span>
    );
  }

  return (
    <button onClick={() => setEditing(true)}
      className="group inline-flex items-center gap-1.5 hover:underline"
      title={`No ticker resolved for ${isin}, so nothing can price this position. `
        + "Give it one — the exchange-qualified symbol, like EXS1.DE — and it prices itself "
        + "from the next refresh on."}>
      <span className={TONE_TEXT.warn}>set ticker</span>
      <Pencil className="size-3 opacity-0 transition-opacity group-hover:opacity-60" />
    </button>
  );
}
