"use client";
import { useMemo } from "react";
import { money, pct } from "@/lib/format";
import { buildSankey, type SankeyOptions, type SankeyProps } from "./sankey-model";
import { EvilSankeyChart } from "@/components/evilcharts/charts/recharts-sankey-chart";
import { useChartPrivacy } from "./privacy";

const { Node, NodeLabel, Link, Tooltip } = EvilSankeyChart;

/* ---------------------------------------------------------------------------
   A Sankey: [payers →] source → buckets → [families →] categories.

   Drawn by EvilCharts over Recharts' Sankey, which lays the nodes out itself
   on ONE px-per-euro scale across every column — the property the hand-drawn
   version existed to guarantee — and `align="justify"` puts every category in
   the last column whether or not a family sits between it and its bucket.

   THIS FILE NOW DECIDES WHAT FLOWS, NOT WHERE IT IS DRAWN. `buildSankey` is the
   whole of that decision, pure and exported so it can be tested without a
   layout engine:

   - PAYERS ONLY WHEN THERE ARE SEVERAL. One payer adds a column that says
     nothing the total does not already say. Absent is meaningful too: a month
     reconstructed by hand has a total with nothing behind it.
   - TWO LEVELS UNTIL ASKED (#117). Income flows to its groups; the caller opens
     one group (`expanded`) and the model hands back its six largest categories
     and an Other. A large month was thirty ribbons in one column.
   - A FAMILY GETS A NODE ONLY WHEN IT SPLITS. A Parent whose parts are on the
     chart fans out of its own node; a Category with no children runs from its
     bucket straight to the right edge. A node for every row was tried and gave
     most rows a second identical bar connected by a stub, saying nothing.
   - NODES ARE NAMED BY ID, labelled by config. Recharts keys nodes by name and
     EvilCharts derives CSS variables from it, so a category called "Housing"
     beside a family called "Housing" would be one node, and "Food & drinks"
     is not a CSS identifier.
--------------------------------------------------------------------------- */

/** Pixels per category, so a long month gets a taller chart rather than labels on top of each other. */
const PER_LEAF = 24;

export type { SankeyGroup, SankeyLeaf } from "./sankey-model";

export function Sankey(props: SankeyProps & SankeyOptions) {
  const { sourceLabel, sourceTotal, groups, currency = "EUR", basis, expanded, cap } = props;
  const privateText = useChartPrivacy();
  /* THE MODEL DECIDES HOW MANY CATEGORIES ARE DRAWN (the cap, `sankey-model.ts`);
     this file renders what it returns and sizes the chart to it. */
  const model = useMemo(() => buildSankey(props, { expanded, cap }), [props, expanded, cap]);
  const denom = basis ?? sourceTotal;
  const leaves = model.kinds.filter((k) => k === "leaf").length;
  /* TWO LEVELS ARE A SHORT CHART: no category column to make room for. */
  const height = Math.max(leaves > 0 ? 380 : 260, leaves * PER_LEAF);

  return (
    <div
      className="relative -mx-1 overflow-x-auto pb-1"
      role="figure"
      aria-label={`Flow of ${money(sourceTotal, currency)} ${sourceLabel} into ${groups
        .map((g) => `${g.label} ${money(g.total, currency)}`)
        .join(", ")}`}
    >
      {/* THE FLOW AS A LIST, for a screen reader and for any reading of the
          page that is not a browser drawing it — Recharts lays the chart out
          client-side, so without this the server's markup names nothing. One
          item per node, tagged with what it is. */}
      <ul className="sr-only" data-slot="sankey-nodes">
        {model.labels.map((label, i) => (
          <li key={i} data-kind={model.kinds[i]} data-family={model.families[i]}>
            {label}: {money(model.values[i]!, currency)}
          </li>
        ))}
      </ul>
      <div className="min-w-[720px]" style={{ height }} aria-hidden>
        <EvilSankeyChart
          data={{ nodes: model.nodes, links: model.links }}
          config={model.config}
          className="aspect-auto h-full w-full"
          align="justify"
          /* OUR ORDER, NOT THE LAYOUT'S. Recharts' sort minimises crossings
             and interleaves the buckets to do it — Variable above Fixed, a
             fixed cost among the discretionary ones — which costs more reading
             than the crossings it saves. */
          sort={false}
          nodeWidth={12}
          /* Room for one line of label beside a node that may be a pixel tall —
             the figure rides on the label's own line, so a dense column of
             small categories is a list rather than a pile. */
          nodePadding={16}
          initialDimension={{ width: 1000, height }}
          sankeyProps={{ margin: { top: 8, right: 250, bottom: 8, left: 8 } }}
        >
          <Node radius={3}>
            {/* The amount only: a share on every node is a second number per
                row in a chart already dense with them, and the shares that
                matter — saved, committed, discretionary — are the stats above. */}
            <NodeLabel position="outside" showValues inline valueFormatter={(v) => privateText(money(v, currency))} />
          </Node>
          <Link variant="gradient" />
          <Tooltip valueFormatter={(v) => privateText(`${money(v, currency)}${denom > 0 ? ` · ${pct((v / denom) * 100)}` : ""}`)} />
        </EvilSankeyChart>
      </div>
    </div>
  );
}
