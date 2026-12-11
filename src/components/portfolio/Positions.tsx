"use client";
import { useState, useTransition } from "react";
import { Check, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { Section } from "@/components/ui/section";
import { DataTable } from "@/components/ui/data-table";
import { setMarketValue } from "@/app/portfolio/actions";
import { setSecuritySymbol } from "@/app/prices/actions";
import { pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import { costOf, inferAssetClass, inferGeography, isCostUnknown, type PortfolioSummary } from "@/lib/portfolio";
import { TONE_TEXT } from "@/components/ui/tone";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   THE TABLE EVERYTHING ELSE IS DERIVED FROM.

   Lifted out of `views/Portfolio.tsx` when that route was split into readings, and
   split again when the readings were: this file was `Holdings`, which drew the
   allocation bar, the two findings and the positions table in one 2,498px scroll —
   the longest composed view on the longest route in the app.

   ALLOCATION AND THE FINDINGS LEFT; THE TABLE STAYED. They are their own reading
   now, and the argument the old version made for keeping them together was about
   ORDER rather than co-location. It was right about that and it is worth
   preserving: this view used to open on two collapsed warning cards that spent
   three hundred pixels saying two lines, so a reader met their portfolio as a list
   of complaints about it and had to scroll past both to find out what they owned.
   The shape of the money is what a reader wants at a glance and it comes first —
   one rail row earlier, rather than one screen higher.

   `Findings` LEFT WITH THE BAR. It is a statement about the SHAPE of the portfolio
   — concentration and overlap — and not about any row, so it lives in
   `Allocation.tsx` beside the thing it qualifies rather than being exported from
   here to a reading that does not render this file.

   Nothing is computed differently. The same `analysePortfolio` summary the hero is
   built from is handed down whole, so a figure in this view and the figure above it
   cannot disagree.
--------------------------------------------------------------------------- */

export function Positions({ summary, currency, accountNames }: {
  summary: PortfolioSummary; currency: string;
  /** `accountId` → the broker's own name, for the per-row answer. */
  accountNames: Map<string, string>;
}) {
  const broker = (id?: string) => (id ? accountNames.get(id) ?? id : "—");
  return (
    <>
      <Section
        title="Positions"
        description="Click a market value to edit it. Saved values persist and drive every figure on this route — the hero, the allocation bar and the concentration pair."
      >
        <DataTable
          rows={summary.positions}
          rowKey={(p) => String(p.id ?? p.name)}
          /* The app's default, not a number chosen here: a row on this table is the
             same height as a row on the other two paged screens, so it pages the
             same way. See `page-size.ts` for where 25 came from. */
          pageSize={DEFAULT_PAGE_SIZE}
          initialSort={{ key: "weight", dir: "desc" }}
          searchPlaceholder="Filter positions…"
          columns={[
            {
              key: "name", header: "Position",
              sort: (p) => p.name, search: (p) => `${p.name} ${p.isin ?? ""}`,
              render: (p) => (
                <div>
                  <div className="max-w-[18rem] truncate" title={p.name}>{p.name}</div>
                  <div className="text-[10.5px] text-muted-foreground">
                    {inferGeography(p)}{p.isin ? ` · ${p.isin}` : ""}
                  </div>
                </div>
              ),
            },
            {
              key: "class", header: "Class", secondary: true,
              sort: (p) => inferAssetClass(p), search: (p) => inferAssetClass(p),
              render: (p) => <span className="text-muted-foreground">{inferAssetClass(p)}</span>,
            },
            /* WHERE IT IS HELD, per row. The composition bar on Allocation answers
               this for the portfolio; a reader looking at one line wants it for
               that line, and four of these instruments are held at both brokers,
               so the name is the only thing telling the two rows apart. Sortable
               and searchable, so "show me everything at Trade Republic" is a
               click or a word rather than a filter this table does not have. */
            {
              key: "broker", header: "Broker", secondary: true,
              sort: (p) => broker(p.accountId), search: (p) => broker(p.accountId),
              render: (p) => (
                <span className="text-muted-foreground">{broker(p.accountId)}</span>
              ),
            },
            {
              key: "shares", header: "Shares", align: "right", secondary: true,
              sort: (p) => p.shares ?? 0,
              render: (p) => (
                <span className="text-muted-foreground">
                  {p.shares?.toLocaleString(undefined, { maximumFractionDigits: 4 }) ?? "—"}
                </span>
              ),
            },
            {
              key: "cost", header: "Cost", align: "right", secondary: true,
              sort: costOf,
              /* A COST NOT DERIVED IS NOT A COST: the carried market value would read as one. The total
                 counts only the costs that are known, so it agrees with the rows above it. */
              render: (p) => isCostUnknown(p)
                ? <span className="text-muted-foreground" title="The cost of these units cannot be derived from the imported history">not derivable</span>
                : <span className="text-muted-foreground"><Money n={costOf(p)} currency={currency} /></span>,
              total: (rows) => rows.length > 0 && rows.every(isCostUnknown)
                ? <span className="text-muted-foreground">not derivable</span>
                : <Money n={rows.filter((p) => !isCostUnknown(p)).reduce((s, p) => s + costOf(p), 0)} currency={currency} />,
            },
            {
              key: "mv", header: "Market value", align: "right",
              sort: (p) => p.marketValue ?? 0,
              render: (p) => (
                <MarketValueCell
                  id={p.id} value={p.marketValue} currency={currency}
                  isin={p.isin} symbol={p.symbol}
                />
              ),
              total: (rows) => <Money n={rows.reduce((s, p) => s + p.effective, 0)} currency={currency} />,
            },
            {
              key: "gain", header: "Gain", align: "right",
              sort: (p) => p.gain ?? 0,
              render: (p) => (
                <span className={cn("font-semibold",
                  p.gain === undefined ? "text-muted-foreground"
                    : p.gain >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]")}>
                  {p.gain === undefined ? "—" : <><Money n={p.gain} currency={currency} /> ({pct(p.gainPct ?? 0, 0)})</>}
                </span>
              ),
            },
            {
              key: "weight", header: "Weight", align: "right",
              sort: (p) => p.weight,
              render: (p) => pct(p.weight),
              total: (rows) => pct(rows.reduce((s, p) => s + p.weight, 0), 0),
            },
          ]}
        />
      </Section>
    </>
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

  if (!id) return <span className="text-muted-foreground">—</span>;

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
          className="w-24 rounded border border-border bg-background px-1.5 py-0.5 text-right text-[12px] tnum"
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
      {value !== undefined
        ? <span className="font-semibold"><Money n={value} currency={currency} /></span>
        : <span className={TONE_TEXT.warn}>set value</span>}
      {saved
        ? <Check className="size-3 text-[var(--pos)]" />
        : <Pencil className="size-3 opacity-0 transition-opacity group-hover:opacity-60" />}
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
            className="w-28 rounded border border-border bg-background px-1.5 py-0.5 text-right text-[12px]"
            placeholder="EXS1.DE" autoCapitalize="characters" spellCheck={false}
          />
          <Button size="sm" variant="ghost" disabled={pending || !draft.trim()} onClick={commit}>
            <Check className="size-3.5" />
          </Button>
        </span>
        {error && <span className={cn("max-w-[16rem] text-[10.5px]", TONE_TEXT.neg)}>{error}</span>}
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

/* ---------------------------------------------------------------------------
   BOTH FINDINGS, IN ONE LINE.

   These were two `Section`s, each collapsed by default. A collapsed `Section`
   is still a card: header padding, a title row, a chevron — about a hundred and
   fifty pixels to say "Same instrument, two brokers · 4". Two of them opened
   this view, so three hundred pixels of the first screen went to two sentences
   and the reader scrolled past both to reach their own portfolio.

   `Callout` WITH A `title` IS THE PRIMITIVE THAT ALREADY EXISTS FOR THIS, and
   it is documented for exactly this shape: the claim stays visible, the
   reasoning folds. A quarter of the height, no new component, and the same
   disclosure behaviour the pricing caveat above the fold already uses.

   ONE CALLOUT RATHER THAN TWO. Both say the same kind of thing — a position
   here is not as diversified as it looks — and the same argument the value
   chart's warnings make applies: a reader who skips the first amber strip skips
   the second. The counts are in the title so the summary survives the fold,
   which is the rule `Section`'s own docs state for collapsed cards.
--------------------------------------------------------------------------- */
