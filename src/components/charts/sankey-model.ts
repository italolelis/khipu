import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";

/* ---------------------------------------------------------------------------
   What the cashflow Sankey shows, decided apart from how it is drawn.

   Pure, so the shape — which nodes exist, what flows into what — is tested
   without a layout engine. `Sankey.tsx` hands the result to EvilCharts, and
   its header carries the reasons for each rule below.
--------------------------------------------------------------------------- */

export type SankeyGroup = {
  key: string;
  label: string;
  total: number;
  color: string;
  leaves: SankeyLeaf[];
};

/**
 * One ribbon.
 *
 * `family` and `familyLabel` mark a part of a Parent category: the parent gets
 * a node of its own and its parts flow out of it. A leaf carrying neither
 * crosses straight from its bucket.
 */
export type SankeyLeaf = {
  name: string;
  amount: number;
  family?: string;
  familyLabel?: string;
};

export type SankeyProps = {
  sourceLabel: string;
  sourceTotal: number;
  groups: SankeyGroup[];
  currency?: string;
  /** Denominator for the % shown in tooltips. Defaults to sourceTotal. */
  basis?: number;
  /** Who the money came FROM. Optional, and absent is meaningful: see `Sankey.tsx`. */
  sources?: Array<{ source: string; amount: number }>;
};

/**
 * A part's name, with the family's own name taken off the front.
 *
 * `Food & drinks › Coffee` under a node already labelled `Food & drinks` says
 * the parent twice and pushes the word that distinguishes the row off the
 * right edge. The path label earns its place in a FLAT list, where nothing
 * else names the parent.
 */
export const shortenUnder = (family: string, name: string) =>
  name.startsWith(`${family} › `) ? name.slice(family.length + 3)
    : name === `${family} (direct)` ? "directly filed"
      : name;

export type SankeyModel = {
  nodes: Array<{ name: string }>;
  links: Array<{ source: number; target: number; value: number }>;
  config: ChartConfig;
  /** What each node is: `payer`, `source`, `bucket`, `family` or `leaf`. */
  kinds: string[];
  /** The Parent category a `family` node stands for, by id. */
  families: Array<string | undefined>;
  /** Each node's label and the money through it, for the accessible list. */
  labels: string[];
  values: number[];
};

const NEUTRAL = "var(--muted-foreground)";

/* LABELS ARE CLIPPED, because a column's labels sit in the gap before the next
   column and a long one runs into it. The last column has the margin to itself
   and gets more. The full name is the row's in the ranked and figures views. */
const LEAF_CHARS = 30;
const INNER_CHARS = 17;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function buildSankey(
  { sourceLabel, groups, sources }: SankeyProps,
): SankeyModel {
  const nodes: SankeyModel["nodes"] = [];
  const kinds: string[] = [];
  const config: ChartConfig = {};
  const links: SankeyModel["links"] = [];
  const families: Array<string | undefined> = [];
  const labels: string[] = [];
  const node = (kind: string, label: string, color: string, family?: string) => {
    const name = `n${nodes.length}`;
    nodes.push({ name });
    kinds.push(kind);
    families.push(family);
    labels.push(label);
    config[name] = { label: clip(label, kind === "leaf" ? LEAF_CHARS : INNER_CHARS), colors: { light: [color], dark: [color] } };
    return nodes.length - 1;
  };

  const src = node("source", sourceLabel, NEUTRAL);
  for (const p of sources && sources.length > 1 ? sources : []) {
    if (p.amount <= 0) continue;
    links.push({ source: node("payer", p.source, NEUTRAL), target: src, value: p.amount });
  }

  for (const g of groups) {
    if (g.total <= 0) continue;
    const bucket = node("bucket", g.label, g.color);
    links.push({ source: src, target: bucket, value: g.total });

    const byFamily = new Map<string, SankeyLeaf[]>();
    for (const l of g.leaves) {
      if (l.family && l.amount > 0) byFamily.set(l.family, [...(byFamily.get(l.family) ?? []), l]);
    }
    const families = new Map<string, number>();
    for (const [family, parts] of byFamily) {
      if (parts.length < 2) continue;
      const f = node("family", parts[0]!.familyLabel ?? family, g.color, family);
      families.set(family, f);
      links.push({ source: bucket, target: f, value: parts.reduce((n, x) => n + x.amount, 0) });
    }

    for (const l of g.leaves) {
      if (l.amount <= 0) continue;
      const via = l.family !== undefined ? families.get(l.family) : undefined;
      const label = via !== undefined && l.familyLabel ? shortenUnder(l.familyLabel, l.name) : l.name;
      links.push({ source: via ?? bucket, target: node("leaf", label, g.color), value: l.amount });
    }
  }
  /* What passes through a node: everything in, or for a node with nothing in —
     the source with no payers — everything out. */
  const values = nodes.map((_, i) => {
    const into = links.filter((l) => l.target === i).reduce((n, l) => n + l.value, 0);
    return into || links.filter((l) => l.source === i).reduce((n, l) => n + l.value, 0);
  });
  return { nodes, links, config, kinds, families, labels, values };
}

