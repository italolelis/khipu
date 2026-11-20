"use client";

import Link from "next/link";
import { CalendarClock, ScrollText, Sigma } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Dt } from "@/components/ui/date-text";
import { ViewSwitch } from "@/components/ui/view-switch";
import { pct, unitCount } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { cn } from "@/lib/utils";
import {
  VESTING_LABELS, hasEnded, instrumentLabel, ownershipOf, priceSourceLabel, stateLabel,
  vestingOf,
} from "@/lib/equity";
import type { EquityPresentation, ScenarioRow } from "@/lib/equity-present";

/* ---------------------------------------------------------------------------
   One table, one row per grant, three sets of columns.

   THREE READINGS WERE THREE TABLES OF THE SAME SIX ROWS. Grants, Vesting and
   Scenario each rendered one row per grant with a different four columns beside
   it — so a reader comparing what had vested against what it was worth had to
   navigate, and the identity column was written three times and drifted three
   ways: "Employer" in one, "Grant" in the others. The owner: "I don't need
   multiple tables to represent the grants. You can have the different views in
   the same table and we toggle between them."

   THE ROWS NEVER CHANGE, WHICH IS THE WHOLE POINT. Sorting, filtering and paging
   survive the toggle because it is the same table; switching from Vesting to
   Scenario keeps the reader on the grant they were looking at instead of
   returning them to the top of a new one.

   THE IDENTITY COLUMN IS ALWAYS THERE AND IS DEFINED ONCE. It was the drift.

   `secondary` IS STILL DOING ITS JOB. A narrow screen drops the context columns
   and keeps the figure the reading is named after, which is why each set has
   exactly one column that is not secondary.
--------------------------------------------------------------------------- */

export type GrantsView = "award" | "vesting" | "scenario";

export const GRANT_VIEWS = [
  { key: "award", label: "The award", icon: ScrollText },
  { key: "vesting", label: "Vesting", icon: CalendarClock },
  { key: "scenario", label: "Scenario", icon: Sigma },
] as const satisfies ReadonlyArray<{ key: GrantsView; label: string; icon: unknown }>;

/** The assumption, said in one line, for printing beside a figure. */
const assumptionLine = (a: { sharePrice: number; currency: string; source: string }) => (
  <><Money n={a.sharePrice} currency={a.currency} decimals /> a share · {priceSourceLabel(a.source as never).toLowerCase()}</>
);

export function GrantsTable({ data, asOf, view, onView, actions }: {
  data: EquityPresentation;
  /** Today, resolved once on the server — the pure module takes it as an argument. */
  asOf: string;
  view: GrantsView;
  onView: (v: GrantsView) => void;
  /** Per-row controls, which belong to the page rather than to the table. */
  actions: (row: ScenarioRow) => React.ReactNode;
}) {
  const { rows, employers, baseCurrency } = data;

  /* THE ONE COLUMN EVERY READING NEEDS, written once. Three copies of it is how
     the same thing came to be headed "Employer" on one screen and "Grant" on the
     next two. */
  const identity: Column<ScenarioRow> = {
    key: "grant",
    header: "Grant",
    search: (r) => `${r.grant.employer} ${instrumentLabel(r.grant.kind)} ${r.grant.note ?? ""}`,
    sort: (r) => r.grant.employer,
    /* A GRANT THAT IS OVER READS AS LIVE UNLESS SOMETHING SAYS OTHERWISE, and a
       word at the end of a muted second line is not enough — the eye finds rows
       by their first line. The name dims and the state is a badge, so a reader
       scanning six rows can see at once which two still matter. Dimmed rather
       than hidden: the grants that came to nothing are exactly what this section
       exists to keep. */
    render: (r) => {
      const over = hasEnded(r.grant.state);
      return (
        <span className={cn("flex flex-col", over && "opacity-60")}>
          <span className="flex items-center gap-1.5">
            <Link href={`/equity/${r.grant.id}`} className="font-medium hover:underline">
              {r.grant.employer}
            </Link>
            {over && <Badge>{stateLabel(r.grant.state).toLowerCase()}</Badge>}
          </span>
          <span className="text-[11.5px] text-muted-foreground">
            {instrumentLabel(r.grant.kind)} · {unitCount(r.grant.units)} units
          </span>
        </span>
      );
    },
  };

  const award: Array<Column<ScenarioRow>> = [
    {
      key: "granted", header: "Granted", secondary: true,
      sort: (r) => r.grant.grantedOn,
      render: (r) => <Dt iso={r.grant.grantedOn} />,
    },
    {
      key: "strike", header: "Strike", align: "right", secondary: true,
      sort: (r) => r.grant.strike ?? -1,
      render: (r) => (
        <span className="tnum text-muted-foreground">
          {r.grant.strike == null
            ? "none"
            : <Money n={r.grant.strike} currency={r.grant.currency} decimals />}
        </span>
      ),
    },
    {
      key: "units", header: "Units", align: "right",
      sort: (r) => r.grant.units,
      render: (r) => <span className="tnum">{unitCount(r.grant.units)}</span>,
      total: (rs) => (
        <span className="tnum">{unitCount(rs.reduce((n, r) => n + r.grant.units, 0))}</span>
      ),
    },
  ];

  const vesting: Array<Column<ScenarioRow>> = [
    {
      key: "vested", header: VESTING_LABELS.vested, align: "right",
      sort: (r) => vestingOf(r.grant, asOf).vested ?? -1,
      /* A DASH, AND IT IS NOT A ZERO. A grant with no schedule has an unknown
         vested count, and printing nought would say nothing has vested when the
         truth is that nobody has said. */
      render: (r) => {
        const v = vestingOf(r.grant, asOf);
        return (
          <span className="flex flex-col items-end">
            <span className="tnum">{v.vested == null ? "—" : unitCount(v.vested)}</span>
            <span className="text-[11px] text-muted-foreground tnum">
              {v.proportion == null ? "" : `${Math.round(v.proportion)}%`}
            </span>
          </span>
        );
      },
    },
    {
      key: "rest", header: VESTING_LABELS.unvested, align: "right", secondary: true,
      sort: (r) => vestingOf(r.grant, asOf).unvested ?? -1,
      render: (r) => {
        const v = vestingOf(r.grant, asOf);
        /* FORFEITED IS NOT UNVESTED, and a leaver must not be shown a figure
           labelled "if you stay" for a job they have left. */
        if (v.forfeited != null && v.forfeited > 0) {
          return (
            <span className="flex flex-col items-end">
              <span className="tnum text-muted-foreground">{unitCount(v.forfeited)}</span>
              <span className="text-[11px] text-muted-foreground">forfeited on leaving</span>
            </span>
          );
        }
        return (
          <span className="tnum text-muted-foreground">
            {v.unvested == null ? "—" : unitCount(v.unvested)}
          </span>
        );
      },
    },
    {
      key: "next", header: "Next", secondary: true,
      sort: (r) => vestingOf(r.grant, asOf).next?.vestsOn ?? "9999",
      render: (r) => {
        const v = vestingOf(r.grant, asOf);
        if (v.source === "none") return <span className="text-muted-foreground">no schedule</span>;
        if (!v.next) return <Badge>fully vested</Badge>;
        return (
          <span className="flex flex-col">
            <Dt iso={v.next.vestsOn} />
            <span className="text-[11.5px] text-muted-foreground tnum">
              {unitCount(v.next.units)} units
              {v.cliff && v.cliff > asOf && v.next.vestsOn === v.cliff ? " · cliff" : ""}
            </span>
          </span>
        );
      },
    },
  ];

  const scenario: Array<Column<ScenarioRow>> = [
    {
      key: "assumption", header: "Assumption", secondary: true,
      render: (r) => {
        const e = employers.find((x) => x.id === r.grant.employerId);
        /* PRINTED ON EVERY ROW, not once above the table. Four grants from three
           employers are three different guesses, and one caption at the top
           would describe whichever was written first. */
        return e?.assumption
          ? (
            <span className="flex flex-col text-[11.5px] text-muted-foreground">
              <span>{assumptionLine(e.assumption)}</span>
              <span>as at <Dt iso={e.assumption.on} /></span>
            </span>
          )
          : <span className="text-muted-foreground">no price on file</span>;
      },
    },
    {
      key: "ownership", header: "Of the company", align: "right", secondary: true,
      sort: (r) => {
        const e = employers.find((x) => x.id === r.grant.employerId);
        return ownershipOf(r.grant.units, e?.assumption?.fullyDilutedShares) ?? -1;
      },
      render: (r) => {
        const e = employers.find((x) => x.id === r.grant.employerId);
        const own = ownershipOf(r.grant.units, e?.assumption?.fullyDilutedShares);
        return <span className="tnum text-muted-foreground">{own == null ? "—" : pct(own, 3)}</span>;
      },
    },
    {
      key: "value", header: "Scenario value", align: "right",
      sort: (r) => r.baseValue ?? -1,
      render: (r) => {
        /* A NOUGHT WITH A REASON. A cancelled grant and a live grant under water
           both print €0, and only one is worth the reader's attention. */
        if (r.scenario.endedWithNothing) {
          return (
            <span className="flex flex-col items-end">
              <span className="tnum"><Money n={0} currency={baseCurrency} /></span>
              <span className="text-[11px] text-muted-foreground">
                {stateLabel(r.grant.state).toLowerCase()}
                {r.grant.stateReason ? ` — ${r.grant.stateReason}` : ""}
              </span>
            </span>
          );
        }
        if (r.baseValue === null) {
          /* WITHHELD WITH ITS OWN REASON, from whatever decided to withhold it.
             A dash here would make "nobody priced it" and "it already paid out"
             the same answer. */
          return (
            <span className="text-[11.5px] text-muted-foreground">
              {r.scenario.withheld ?? "no rate on the price's date"}
            </span>
          );
        }
        return <span className="tnum"><Money n={r.baseValue} currency={baseCurrency} /></span>;
      },
      total: (rs) => {
        const priced = rs.filter((r) => r.baseValue !== null);
        if (!priced.length) return null;
        return (
          <span className="tnum">
            <Money n={priced.reduce((n, r) => n + r.baseValue!, 0)} currency={baseCurrency} />
          </span>
        );
      },
    },
  ];

  const byView: Record<GrantsView, Array<Column<ScenarioRow>>> = { award, vesting, scenario };

  return (
    <DataTable
      rows={rows}
      rowKey={(r) => String(r.grant.id)}
      pageSize={25}
      searchPlaceholder="Filter by employer…"
      toolbar={
        <ViewSwitch
          views={GRANT_VIEWS}
          value={view}
          onChange={onView}
          label="What to show for each grant"
        />
      }
      columns={[
        identity,
        ...byView[view],
        { key: "act", header: "", align: "right", render: actions },
      ]}
    />
  );
}
