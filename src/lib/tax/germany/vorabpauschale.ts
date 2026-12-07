/* ---------------------------------------------------------------------------
   The Vorabpauschale (§18 InvStG), as pure arithmetic (#47, ADR-0036).

   DERIVED PER LOT AND YEAR, NEVER STORED. It is a function of prices Khipu
   already holds, the year's distributions and the pack's dated Basiszins; a
   stored copy would be a second figure free to disagree with them (AGENTS.md:
   transactions are the grain).

   The statute, quoted so the arithmetic below can be checked against it:
   - Abs. 1 S. 1-2: the Vorabpauschale is the amount by which the year's
     distributions fall short of the Basisertrag, which is the redemption price
     at the start of the year x 70% of the Basiszins.
   - Abs. 1 S. 3: the Basisertrag is capped at the difference between the first
     and the last price fixed in the year, plus the year's distributions.
   - Abs. 2: in the year of acquisition it is reduced by one twelfth for each
     full month preceding the month of acquisition.
   - Abs. 3: it is deemed received on the first working day of the following
     year, which is why it lands on the NEXT Tax year's pack.
   "Zu Beginn des Kalenderjahres" is read as the first price of the year, which
   is how the official Anlage KAP-INV worksheet words it ("erster
   Rücknahmepreis"); docs/research/tax-germany-research.md § InvStG.
--------------------------------------------------------------------------- */

/** One unit's Vorabpauschale for a year, with the steps that produced it. */
export type VorabpauschaleUnit = {
  /** Per unit, before any month reduction. Never negative. */
  perUnit: number;
  basisertrag: number;
  /** The cap: last price less first price plus distributions, floored at nothing. */
  cap: number;
  workings: string[];
};

/** A per-unit price: four decimals, because a Basisertrag is cents per unit, and always with its currency. */
const round4 = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);

/**
 * §18 Abs. 1 for one unit. Prices and distributions per unit, in one currency.
 * `basiszinsPct` as a percentage (2.53 for 2.53 %).
 */
export function vorabpauschalePerUnit(input: {
  firstPrice: number; lastPrice: number; distributionsPerUnit: number; basiszinsPct: number;
}): VorabpauschaleUnit {
  const { firstPrice, lastPrice, distributionsPerUnit: d, basiszinsPct } = input;
  const raw = firstPrice * 0.7 * (basiszinsPct / 100);
  /* The cap is the year's gain plus distributions; a year that lost more than it
     paid out has no Basisertrag at all, not a negative one. */
  const cap = Math.max(0, lastPrice - firstPrice + d);
  const basisertrag = Math.min(raw, cap);
  const perUnit = Math.max(0, basisertrag - d);
  return {
    perUnit, basisertrag, cap,
    workings: [
      `Basisertrag: first price ${round4(firstPrice)} x 70% x Basiszins ${basiszinsPct}% = ${round4(raw)} per unit`,
      ...(cap < raw ? [`capped at the year's change in price plus distributions, ${round4(cap)} per unit`] : []),
      `less distributions of ${round4(d)} per unit: ${round4(perUnit)} per unit`,
    ],
  };
}

/**
 * §18 Abs. 2: the share of a year's Vorabpauschale a unit bears, by when it was
 * bought. One for a unit held from before the year; for one bought in it, one
 * twelfth less for each full month before the month of purchase.
 */
export function monthFactor(acquired: string, year: number): number {
  const y = Number(acquired.slice(0, 4));
  if (y < year) return 1;
  if (y > year) return 0;
  const month = Number(acquired.slice(5, 7));
  return (12 - (month - 1)) / 12;
}

/**
 * §18 Abs. 3: the first working day of the following year, when the
 * Vorabpauschale for `year` is deemed received. 1 January is a public holiday
 * everywhere in Germany, so it is the first weekday after it.
 */
export function deemedReceived(year: number): string {
  const d = new Date(Date.UTC(year + 1, 0, 2));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
