/** Four gaps is the default; the domain may widen it to five. */
export const TICK_COUNT = 4;

/* ---------------------------------------------------------------------------
   A y-axis a person can read.

   Slicing [min, max] into four equal parts is arithmetically correct and
   visually useless: a portfolio chart can produce €41,420 / €50,410 / €59,400 /
   €68,390 / €77,380, five numbers with no relationship to each other that a
   reader has to actually parse before they can place the line.

   Round the step to 1, 2, 2.5 or 5 × a power of ten and snap the ends to
   multiples of it, and the same chart reads 40k / 50k / 60k / 70k / 80k. The
   axis stops being data and goes back to being a ruler — which is Apple's
   point about charts: the gridlines should recede so the shape is what you
   see. Slightly more headroom is the price, and it is worth paying.
--------------------------------------------------------------------------- */
export function niceDomain(lo: number, hi: number): { lo: number; hi: number; count: number } {
  const raw = (hi - lo) / TICK_COUNT;
  if (!(raw > 0) || !Number.isFinite(raw)) return { lo, hi, count: TICK_COUNT };

  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => raw <= m * mag) ?? 10) * mag;

  const start = Math.floor(lo / step) * step;
  // Flooring the bottom can push the top into a FIFTH step. The gap count is
  // returned rather than assumed, because dividing the widened range by four
  // again would produce the same unround numbers this function exists to
  // avoid — the ticks must be laid out on `step`, not on the range.
  const count = Math.max(TICK_COUNT, Math.ceil((hi - start) / step - 1e-9));
  return { lo: start, hi: start + step * count, count };
}
