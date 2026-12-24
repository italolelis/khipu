"use client";

import { useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Empty, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { DataTable } from "@/components/ui/data-table";
import { PropertyDialog } from "@/components/property/PropertyDialog";
import { Money } from "@/components/ui/money";
import { useRefresh } from "@/lib/use-refresh";
import { STATUS_LABEL, STATUS_VARIANT, basisNote, outstandingNote } from "@/lib/property/labels";
import type { PropertyFormOptions } from "@/lib/property/options";
import type { PropertyRow } from "@/lib/property/present";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   Every property, behind the one figure the page exists to answer.

   THE HERO IS WHAT THEY ARE WORTH TO NET WORTH, and `basis` travels with it,
   because "what these cost" and "what they might fetch" are different claims
   and a screen that presents them identically is lying by omission. Where
   nothing is recorded it says so in words: a €0 hero on a page that computes
   nothing is a number the app cannot defend.

   THE TABLE IS CLIENT-PAGED ON PURPOSE. One row is a property bought, so it is
   bounded by human effort rather than by how long the reader has banked — the
   growth test in AGENTS.md, and the answer is the same as for Holdings and
   Rules. Costs and instalments will accrue per property, not here.
--------------------------------------------------------------------------- */

type Row = PropertyRow;

export function Property({ data, options, currencies }: {
  /* SLIM ROWS, not the full read model. See `toPropertyRow`. */
  data: {
    baseCurrency: string;
    properties: PropertyRow[];
    unconvertible: Array<{ id: number; name: string; currency: string; value: number }>;
  };
  options: PropertyFormOptions;
  /** What the dialog's currency picker offers. From `getCurrencyOptions`. */
  currencies: CurrencyOption[];
}) {
  const [adding, setAdding] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const refresh = useRefresh();

  const { baseCurrency, properties, unconvertible } = data;
  const counted = properties.filter((p) => p.baseValue != null);
  const total = counted.reduce((n, p) => n + (p.baseValue ?? 0), 0);
  /* EVERY TOTAL IS OVER THE SAME SET — the properties that could be converted.
     Summing debt across all of them while the value total excluded some would
     understate equity by exactly the debt of whatever was left out, and the
     callout would only have named the value as missing. */
  const debt = counted.reduce((n, p) => n + (p.baseDebt ?? 0), 0);
  const withConvertibleDebt = counted.filter((p) => p.baseDebt != null);
  const loansCounted = withConvertibleDebt.reduce((n, p) => n + p.loanCount, 0);
  const loansRecorded = properties.reduce((n, p) => n + p.loanCount, 0);
  const debtNote = outstandingNote({
    debt, loans: loansCounted, excluded: loansRecorded - loansCounted,
    hasDrawnLoan: withConvertibleDebt.some((p) => p.hasDrawnLoan),
    noLoans: loansRecorded > 0 ? "no recorded loans could be included in this total" : undefined,
  });
  /* At cost, not value: "equity at cost" has to mean the same thing here as it
     does on a property's own page, where it is `atCost − debt`. */
  const atCost = counted.reduce((n, p) => n + (p.baseAtCost ?? 0), 0);
  const anyValuation = counted.some((p) => p.valueBasis === "valuation");

  const announce = (message: string) => { setFlash(message); refresh(); };

  return (
    <>
      <Page
        hero={
          <Hero
            label="Property"
            /* THE NOTE WENT INSIDE THE BRANCH, and the type is what insisted.
                It read "Nothing recorded yet" under a dash — a caption describing
                the figure that is not there, which is the defect this whole audit
                is about. The reason replaces it and says what would bring a total
                back; the note survives untouched for the case where there is one. */
            {...(properties.length === 0
              ? { withheld: "nothing recorded yet — add a property and this becomes the total of what they are worth" }
              : {
                value: <Money n={total} currency={baseCurrency} />,
                note: anyValuation
                  ? "at cost, except where a valuation has been chosen"
                  : basisNote("cost"),
              })}
          >
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus className="size-3.5" />
              Add property
            </Button>
          </Hero>
        }
        notices={
          <>
            {unconvertible.length > 0 && (
              /* NO `title` HERE, DELIBERATELY. A titled Callout collapses its
                 body and starts closed, and the body is the list of names — the
                 acceptance criterion is that an excluded property is NAMED, and
                 a name behind a click is not named. */
              <Callout variant="warn">
                {unconvertible.map((u) => (
                  <p key={u.id}>
                    {u.name} holds <Money n={u.value} currency={u.currency} /> and no rate for {u.currency} is
                    available, so neither it nor anything borrowed against it is counted above —
                    rather than counted at par.
                  </p>
                ))}
              </Callout>
            )}
            {flash && <Callout variant="info">{flash}</Callout>}
          </>
        }
        stats={
          properties.length > 0 ? (
            <>
              <Stat label="Properties" value={String(properties.length)} />
              <Stat
                label="Outstanding"
                tone={debt > 0 ? "neg" : "muted"}
                {...(debt > 0
                  ? { value: <Money n={debt} currency={baseCurrency} />, note: debtNote }
                  : { withheld: debtNote })}
              />
              <Stat
                label="Equity at cost"
                value={<Money n={atCost - debt} currency={baseCurrency} />}
                note={anyValuation ? "at cost, which is not the figure above" : undefined}
              />
            </>
          ) : undefined
        }
      >
        {properties.length === 0 ? (
          <Section
            title="Record a purchase"
            description="Four fields create a property — a name, a country, what was paid and the date it was contracted. Costs, loans and instalments are added afterwards."
          >
            <Empty>
              Nothing here yet. Adding a property does not change any other figure until you
              record what it cost.
            </Empty>
          </Section>
        ) : (
          <Section title="Properties" description="One row per purchase. Open one to add its costs, loans and instalments.">
            <DataTable
              rows={properties}
              rowKey={(r) => String(r.id)}
              pageSize={25}
              initialSort={{ key: "value", dir: "desc" }}
              searchPlaceholder="Filter by name…"
              columns={[
                {
                  key: "name",
                  header: "Property",
                  search: (r: Row) => `${r.name} ${r.countryCode ?? ""}`,
                  sort: (r: Row) => r.name,
                  render: (r: Row) => (
                    <Link href={`/property/${r.id}`} className="font-medium hover:underline">
                      {r.name}
                    </Link>
                  ),
                },
                {
                  key: "where",
                  header: "Where",
                  secondary: true,
                  render: (r: Row) => (
                    <span className="text-muted-foreground">
                      {[r.countryCode, r.region].filter(Boolean).join(" · ") || "—"}
                    </span>
                  ),
                },
                {
                  key: "status",
                  header: "Status",
                  sort: (r: Row) => r.status,
                  render: (r: Row) => (
                    <span className="flex flex-wrap items-baseline gap-1.5">
                      <Badge variant={STATUS_VARIANT[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                      {/* The one thing on a property that wants acting on rather
                          than reading. It was only visible after opening it. */}
                      {r.overdue > 0 && (
                        <Badge variant="destructive">
                          {r.overdue} overdue
                        </Badge>
                      )}
                    </span>
                  ),
                },
                {
                  key: "atCost",
                  header: "At cost",
                  align: "right",
                  secondary: true,
                  sort: (r: Row) => r.atCost,
                  render: (r: Row) => <span className="tnum"><Money n={r.atCost} currency={r.currency} /></span>,
                },
                {
                  key: "debt",
                  header: "Outstanding",
                  align: "right",
                  secondary: true,
                  sort: (r: Row) => r.debt,
                  render: (r: Row) => (
                    <span className="tnum">{r.debt > 0 ? <Money n={r.debt} currency={r.currency} /> : "—"}</span>
                  ),
                },
                {
                  key: "value",
                  header: "Value",
                  align: "right",
                  sort: (r: Row) => r.baseValue ?? -1,
                  render: (r: Row) => (
                    /* A DASH RATHER THAN A CONVERTED GUESS. The callout above
                       names it; showing the local figure in a column headed by
                       the reporting currency would read as converted. */
                    <span className="tnum">
                      {r.baseValue == null ? "—" : <Money n={r.baseValue} currency={baseCurrency} />}
                    </span>
                  ),
                  total: (rows: Row[]) => (
                    <span className="tnum">
                      <Money n={rows.reduce((n, r) => n + (r.baseValue ?? 0), 0)} currency={baseCurrency} />
                    </span>
                  ),
                },
              ]}
            />
          </Section>
        )}
      </Page>

      {adding && (
        <PropertyDialog
          existing={null}
          options={options}
          currencies={currencies}
          onClose={() => setAdding(false)}
          onSaved={announce}
        />
      )}
    </>
  );
}
