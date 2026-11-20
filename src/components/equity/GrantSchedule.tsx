"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { Dt } from "@/components/ui/date-text";
import { Callout, Section } from "@/components/ui/section";
import { VestingTimeline } from "@/components/equity/VestingTimeline";
import { unitCount } from "@/lib/format";
import { VESTING_LABELS, vestingOf, type Grant, type Tranche } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   One grant's schedule, opened from the row.

   FORTY TRANCHES DO NOT FIT IN A CELL, which is why this is a card underneath
   rather than another column. It is also what makes the counts in the table
   checkable: a reader can add the landed rows up and get the vested figure,
   which is the same reason a Suggested term carries the sentence it came from.

   LIFTED OUT OF `VestingReading` UNCHANGED when the three readings became one
   table. It was already the only part of that file that was not a column, and
   leaving it inside a component whose table had been deleted would have been the
   worse half of a merge.
--------------------------------------------------------------------------- */

export function GrantSchedule({ grant, asOf, onClose, onTypeSchedule }: {
  grant: Grant;
  /** Today, resolved on the server. The arithmetic takes it as an argument. */
  asOf: string;
  onClose: () => void;
  onTypeSchedule: () => void;
}) {
  const opened = { ...grant, v: vestingOf(grant, asOf) };

  return (
    <Section
      title={`${opened.employer} — the schedule`}
      description={opened.v.source === "stated"
        ? "Typed by hand, because the plan does not fit a cliff and a period."
        : "Worked out from the vesting terms on the grant. Nothing here is stored."}
      badges={<Badge>{opened.v.tranches.length} tranches</Badge>}
      actions={
        <span className="flex items-center gap-2">
          <Link
            href={`/equity/${opened.id}`}
            className="text-[12.5px] text-muted-foreground hover:underline"
          >
            Open the grant
          </Link>
          {/* THE WAY OUT WHEN THE PLAN DOES NOT FIT. Four numbers describe almost
              every schedule; a back-loaded one or an acceleration is typed as
              tranches instead, and this is where a reader looking at a schedule
              that is wrong goes to fix it. It sat on the old table's row and
              would otherwise have been lost in the merge. */}
          {!grant.vesting && (
            <Button size="sm" variant="ghost" onClick={onTypeSchedule}>
              Type it by hand
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
        </span>
      }
    >
      {/* THE TIMELINE HERE TOO, BECAUSE IT WAS ONLY ON THE RECORD AND THE
      OWNER COULD NOT FIND IT. A drawing nobody reaches is a drawing that
      does not exist — and this expansion is where a reader already came
      to look at one grant's schedule, so it is where the picture of that
      schedule belongs. The record has the rest. */}
      <VestingTimeline grant={opened} asOf={asOf} />
      {Math.abs(opened.v.short) > 1e-9 && (
        <Callout variant="warn">
      The schedule accounts for {unitCount(opened.v.scheduled)} of
      the {unitCount(opened.units)} units granted
      {opened.v.short > 0
        ? `, so ${unitCount(opened.v.short)} have no tranche to arrive in.`
        : ` — ${unitCount(-opened.v.short)} more than the award.`}
        </Callout>
      )}
      <DataTable
        rows={opened.v.tranches}
        rowKey={(t: Tranche) => t.vestsOn}
        pageSize={25}
        columns={[
      {
        key: "vestsOn",
        header: "Vests on",
        sort: (t: Tranche) => t.vestsOn,
        render: (t: Tranche) => <Dt iso={t.vestsOn} />,
      },
      {
        key: "state",
        header: "",
        render: (t: Tranche) => (t.vestsOn <= asOf
          ? <Badge>vested</Badge>
          : <span className="text-muted-foreground text-[12px]">{VESTING_LABELS.condition}</span>),
      },
      {
        key: "units",
        header: "Units",
        align: "right",
        sort: (t: Tranche) => t.units,
        render: (t: Tranche) => <span className="tnum">{unitCount(t.units)}</span>,
        total: (ts: Tranche[]) => (
          <span className="tnum">{unitCount(ts.reduce((n, t) => n + t.units, 0))}</span>
        ),
      },
        ]}
      />
    </Section>
  );
}
