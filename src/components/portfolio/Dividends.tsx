"use client";
import Link from "next/link";
import { CalendarDays, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { StatRow } from "@/components/ui/page";
import { DataTable } from "@/components/ui/data-table";
import { money, pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { usePrivacy } from "@/components/ui/privacy";
import type { DividendSummary } from "@/lib/dividends";
import { cn } from "@/lib/utils";
import { Dt } from "@/components/ui/date-text";

const CONF: Record<string, string> = {
  high: "var(--pos)", medium: "var(--chart-4)", low: "var(--muted-foreground)",
};

export function Dividends({ d, currency }: { d: DividendSummary; currency: string }) {
  /* A TOOLTIP CANNOT HOLD A MARKER, so the calendar's per-payer amounts are dropped
     from it while privacy is on and the payers stay (khipu-private#369). */
  const blurred = usePrivacy();
  /* THE EMPTY STATE LIVES IN HERE, not in the caller.
     This returned `null`, which was invisible while Portfolio was one long
     scroll and is a blank screen now that Income is a view a reader clicks. The
     caller could test `payers.length` itself — and then two files would own the
     same rule, which is how the transaction table's empty state ended up
     outside it and took the "Add transaction" button with it. Same fix as
     there: the component that knows it has nothing says so.

     AND IT SAYS WHICH KIND OF NOTHING. Three quarters of this portfolio is
     accumulating funds that distribute by design, so zero can be the truth;
     a broker export with no transaction history looks identical and is a gap
     in the data. The screen may not pick one silently. */
  if (!d.payers.length) {
    return (
      <Empty>
        No dividends recorded. Accumulating funds distribute nothing, so this can be a true
        zero rather than missing data — but a broker export without transaction history would
        look the same, so check that trades have been imported.
      </Empty>
    );
  }
  const peak = Math.max(...d.calendar.map((c) => c.expected), 1);
  const monthName = (m: string) =>
    new Date(`${m}-01`).toLocaleDateString("en-US", { month: "short" });

  return (
    <div className="flex flex-col gap-5">
      <StatRow>
        <Stat label="Received, all time" value={<Money n={d.totalReceived} currency={currency} />}
          note={`${d.payers.length} payers`} />
        <Stat label="Trailing 12 months" value={<Money n={d.trailing12} currency={currency} />} />
        <Stat label="Projected next 12m" value={<Money n={d.projected12} currency={currency} />} tone="pos"
          note="held positions only" />
        {d.yieldOnValue === undefined
          ? <Stat
              label="Yield on value"
              withheld="the portfolio has no priced value to divide into — a yield needs a denominator, and an unpriced holding cannot supply one"
            />
          : <Stat label="Yield on value" value={pct(d.yieldOnValue, 2)}
              note="projected ÷ portfolio value" />}
      </StatRow>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2.5">
            <CalendarDays className="size-4 text-[var(--chart-5)]" aria-hidden />
            <CardTitle>Expected over the next 12 months</CardTitle>
          </div>
          <p className="text-[12.5px] leading-relaxed text-muted-foreground">
            Projected from your own payment rhythm, using the <strong>median</strong> recent
            payment rather than the mean — a broker settling a backlog in one go would otherwise
            drag the whole forecast up. Sold positions are excluded.
          </p>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-12">
            {d.calendar.map((c) => (
              <div key={c.month} className="flex flex-col items-center gap-1"
                title={c.items.map((i) => blurred ? i.payer : `${i.payer}: ${money(i.amount, currency, { decimals: true })}`).join("\n") || "nothing expected"}>
                <div className="flex h-24 w-full items-end">
                  <div className="w-full rounded-t transition-[height]"
                    style={{
                      height: `${Math.max((c.expected / peak) * 100, c.expected > 0 ? 4 : 0)}%`,
                      background: "var(--chart-5)",
                    }} />
                </div>
                <span className="text-[10px] text-muted-foreground">{monthName(c.month)}</span>
                <span className="text-[10px] font-semibold tnum">
                  {c.expected > 0 ? Math.round(c.expected) : "—"}
                </span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2.5">
            <TrendingUp className="size-4 text-[var(--chart-2)]" aria-hidden />
            <CardTitle>Payers</CardTitle>
            {/* ONE ROW HERE IS AN INSTRUMENT, NOT A PAYMENT. This table
                aggregates every dividend ever received into one row per payer,
                which is the right shape for "who pays me" and no help at all for
                "when did that €38 arrive". The payments themselves had nowhere
                to be seen; they are the unbounded set, so they live in the
                server-paged transactions table rather than a second one here. */}
            <Link
              href="/transactions?kind=dividend"
              className="ml-auto text-[11.5px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              See every payment
            </Link>
          </div>
          {/* THE BASIS, said where the figures are. Cash received, net of tax
              withheld where the broker reports it: Degiro books that tax as its
              own line and it is subtracted, Trading 212 reports the amount
              already net. A reversal cancels the payment it reverses. */}
          <p className="text-[12.5px] leading-relaxed text-muted-foreground">
            Net of tax withheld where the broker reports it.
            {d.unconverted
              ? ` ${d.unconverted} payment${d.unconverted === 1 ? "" : "s"} in a currency with no published rate on the day ${d.unconverted === 1 ? "is" : "are"} not counted.`
              : ""}
          </p>
        </CardHeader>
        <CardContent>
          <DataTable
            rows={d.payers}
            rowKey={(p) => p.name}
            pageSize={10}
            initialSort={{ key: "total", dir: "desc" }}
            searchPlaceholder="Filter payers…"
            empty="No dividends recorded yet."
            columns={[
              {
                key: "name", header: "Payer",
                sort: (p) => p.name, search: (p) => p.name,
                render: (p) => (
                  <div className={cn(!p.open && "opacity-55")}>
                    <div className="max-w-[16rem] truncate font-medium" title={p.name}>{p.name}</div>
                    {!p.open && <Badge variant="outline" className="mt-0.5">position sold</Badge>}
                    {p.outliers.length > 0 && (
                      <div className="mt-0.5 text-[10.5px] text-[var(--chart-4)]">
                        {p.outliers.length} payment{p.outliers.length === 1 ? "" : "s"} far above the
                        median — looks like a settled backlog, excluded from the run-rate
                      </div>
                    )}
                  </div>
                ),
              },
              {
                key: "cadence", header: "Cadence", secondary: true,
                sort: (p) => p.medianGapDays,
                render: (p) => (
                  <span className="text-muted-foreground">
                    {p.cadence}
                    {p.medianGapDays > 0 && <span className="text-[10.5px]"> · ~{p.medianGapDays}d</span>}
                  </span>
                ),
              },
              {
                key: "count", header: "Payments", align: "right", secondary: true,
                sort: (p) => p.count,
                render: (p) => <span className="text-muted-foreground">{p.count}</span>,
                total: (rows) => rows.reduce((s, p) => s + p.count, 0).toLocaleString(),
              },
              {
                key: "typical", header: "Typical", align: "right",
                sort: (p) => p.recentAverage,
                render: (p) => <Money n={p.recentAverage} currency={currency} />,
              },
              {
                key: "total", header: "Received", align: "right",
                sort: (p) => p.total,
                render: (p) => <span className="font-semibold"><Money n={p.total} currency={currency} /></span>,
                total: (rows) => <Money n={rows.reduce((s, p) => s + p.total, 0)} currency={currency} />,
              },
              {
                key: "next", header: "Next", secondary: true,
                sort: (p) => p.nextExpected ?? "9999",
                render: (p) => p.nextExpected ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="tnum"><Dt iso={p.nextExpected} /></span>
                    <span className="size-1.5 rounded-full" style={{ background: CONF[p.confidence] }}
                      title={`${p.confidence} confidence`} />
                  </span>
                ) : <span className="text-muted-foreground">—</span>,
              },
            ]}
          />
        </CardContent>
      </Card>
    </div>
  );
}
