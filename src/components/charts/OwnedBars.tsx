import { Money } from "@/components/ui/money";
import { OWNED_COLOR, OTHER_COLOR } from "@/components/ui/tone";
import { PartsBar, PartsLegend, type Part } from "./PartsBar";

/* ---------------------------------------------------------------------------
   What is owned, and whose it is, as two bars of one length.

   TWO BARS BECAUSE THERE ARE TWO QUESTIONS about one amount. The first splits it by what
   it is made of; the second splits the same length into the part that is the reader's and
   the part a lender has a claim on. Net worth is the ink half, so it is seen as a share of
   what is owned instead of as a number with no picture.

   Drawn as a slice of the first bar the debt would claim to be a kind of asset, and as a
   bar of its own under it, it left the reader to do the subtraction.

   OWING MORE THAN IS OWNED makes the second bar the longer one: both are on the scale of
   whichever is larger, and there is no ink in it, because none of it is theirs.
--------------------------------------------------------------------------- */

export type Owned = { cash: number; investments: number; property: number; pension: number; owed: number };

export function ownedParts({ cash, investments, property, pension }: Owned): Part[] {
  const part = (key: keyof typeof OWNED_COLOR, label: string, value: number): Part =>
    ({ key, label, value, color: OWNED_COLOR[key].fill, on: OWNED_COLOR[key].on });
  return [
    part("cash", "Cash", cash), part("investments", "Investments", investments),
    part("property", "Property", property), part("pension", "Pension", pension),
  ];
}

export function OwnedBars({ owned, currency, tall = false, legend = true }: {
  owned: Owned; currency: string; tall?: boolean;
  /** The parts by name and amount under the first bar. Off where a table below gives them. */
  legend?: boolean;
}) {
  const parts = ownedParts(owned);
  const total = parts.reduce((n, p) => n + Math.max(p.value, 0), 0);
  /* AN OVERDRAWN ACCOUNT IS OWED. It cannot be a length of what is owned, and left out of
     both bars the ink half would be longer than the net worth it is labelled with. */
  const owed = owned.owed + parts.reduce((n, p) => n + Math.max(-p.value, 0), 0);
  const net = total - owed;
  const scale = Math.max(total, owed);
  if (scale <= 0) return null;
  const width = (n: number) => ({ width: `${(n / scale) * 100}%` });

  return (
    <div data-slot="owned-bars" className="flex flex-col gap-6">
      {total > 0 && (
        <div className="flex flex-col gap-2">
          <p className="flex justify-between gap-4 text-base font-medium">
            <span>What you own</span><span className="font-semibold"><Money n={total} currency={currency} /></span>
          </p>
          <div style={width(total)}><PartsBar parts={parts} tall={tall} /></div>
          {legend && <PartsLegend parts={parts} currency={currency} />}
        </div>
      )}
      {owed > 0 && (
        <div className="flex flex-col gap-2">
          <div style={width(Math.max(total, owed))}>
            <PartsBar tall={tall} parts={[
              { key: "yours", label: "Yours", value: Math.max(net, 0), color: "var(--foreground)", on: "var(--background)" },
              { key: "owed", label: "Owed", value: owed, color: OTHER_COLOR, on: "var(--on-flow-fixed)" },
            ]} />
          </div>
          <p className="flex justify-between gap-4 text-base">
            {net > 0
              ? <span>Yours <span className="font-semibold"><Money n={net} currency={currency} /></span></span>
              : <span>Owed beyond what you own <span className="font-semibold"><Money n={-net} currency={currency} /></span></span>}
            <span>Owed <span className="font-semibold"><Money n={owed} currency={currency} /></span></span>
          </p>
        </div>
      )}
    </div>
  );
}
