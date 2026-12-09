"use client";

import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import { TONE_VAR } from "@/components/ui/tone";
import { formatDate, money, unitCount } from "@/lib/format";
import { usePrivacy } from "@/components/ui/privacy";
import type { CurvePoint } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   The bars themselves, with no opinion about whose grant they are.

   ONE DRAWING FOR ONE GRANT AND FOR ALL OF THEM. The aggregate view was a
   near-copy of the per-grant chart at first, which is Duplicated Code in the
   worst place for it — the two would have drifted, and the drift would have been
   two pictures of the same money that disagreed. What differs between the two is
   the caption, so the caption is the caller's and everything else lives here.

   SOLID IS BEHIND, HOLLOW IS AHEAD, and that is the only encoding. A reader
   should see at a glance how much of the chart has actually happened; everything
   to the right of today is conditional on staying, which is the second assumption
   this section spends its whole design keeping visible.

   NO VALUE AXIS, deliberately. Every caller prints its end figure in words
   underneath, and an axis on a chart whose whole point is one conditional number
   invites reading a height off it as though it were a measurement.
--------------------------------------------------------------------------- */

export function CurveBars({ points, currency, children }: {
  points: CurvePoint[];
  /** What the tooltips are denominated in. */
  currency: string;
  /** The caption. Whose money this is, and under what assumption. */
  children: React.ReactNode;
}) {
  const peak = Math.max(...points.map((p) => p.value), 1);
  const last = points.at(-1)!;
  /* A TOOLTIP CANNOT HOLD A MARKER, so with privacy on a bar's hover copy keeps
     its date and units and loses the amount. */
  const blurred = usePrivacy();
  /* Nor can it hold a `<Dt>`, so the date is formatted into the string. */
  const dateFormat = useDateFormat();

  return (
    <figure className="flex flex-col gap-3">
      <div className="flex items-end gap-[3px]" style={{ height: 120 }}>
        {points.map((p) => (
          <span
            key={p.on}
            className="group relative flex-1 rounded-t-sm"
            style={{
              height: `${Math.max(2, (p.value / peak) * 100)}%`,
              background: p.landed ? TONE_VAR.pos : "var(--surface-2)",
              border: p.landed ? "none" : "1px solid var(--border)",
            }}
            title={`${formatDate(p.on, dateFormat)} · ${unitCount(p.units)} units${blurred ? "" : ` · ${money(p.value, currency)}`}`}
          />
        ))}
      </div>

      <div className="flex items-baseline justify-between text-[11px] text-muted-foreground">
        <Dt iso={points[0]!.on} />
        <Dt iso={last.on} />
      </div>

      <figcaption className="text-[12px] text-muted-foreground">{children}</figcaption>
    </figure>
  );
}
