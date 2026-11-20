/* ---------------------------------------------------------------------------
   DATES FOR THE DEMO FIXTURE, ALL OF THEM RELATIVE TO ONE ANCHOR.

   The fixture is generated, not checked in as files, because a demo is only
   useful while it is RECENT. A statement frozen at the day it was written ages
   by a month every month: "a typical month" reads the last three CLOSED months,
   the savings-plan consistency check counts the last twelve, a vesting cliff
   that was a year away is a year past. So every date the fixture writes is an
   offset from `today`, and the same anchor always produces the same dates.

   UTC throughout. A local-time `Date` turns "2026-03-31" into the 30th for
   anyone west of Greenwich, and a fixture that shifts a day depending on who
   runs it is not deterministic.
--------------------------------------------------------------------------- */

export type Ymd = string;

const pad = (n: number) => String(n).padStart(2, "0");

export const ymd = (d: Date): Ymd =>
  `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

export const parseYmd = (s: Ymd): Date => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
};

/** The day `day` of the month `monthsFromAnchor` away from the anchor's month, clamped to that month's length. */
export function monthDay(anchor: Ymd, monthsFromAnchor: number, day: number): Ymd {
  const a = parseYmd(anchor);
  const first = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + monthsFromAnchor, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return ymd(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last))));
}

export function addDays(date: Ymd, days: number): Ymd {
  const d = parseYmd(date);
  d.setUTCDate(d.getUTCDate() + days);
  return ymd(d);
}

/** `YYYY-MM` of the month `monthsFromAnchor` away. */
export const monthKey = (anchor: Ymd, monthsFromAnchor: number) => monthDay(anchor, monthsFromAnchor, 1).slice(0, 7);

/** Calendar month index, 0 = January, of the month `monthsFromAnchor` away. */
export const monthOfYear = (anchor: Ymd, monthsFromAnchor: number) =>
  parseYmd(monthDay(anchor, monthsFromAnchor, 1)).getUTCMonth();

/**
 * A seeded generator, so "random" spending is the same on every machine.
 * mulberry32: tiny, well-distributed, and enough for picking a supermarket.
 */
export function prng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    between: (lo: number, hi: number) => lo + next() * (hi - lo),
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
    chance: (p: number) => next() < p,
  };
}

/** Round to cents. Money in the fixture is always cents, never a float tail. */
export const cents = (n: number) => Math.round(n * 100) / 100;
