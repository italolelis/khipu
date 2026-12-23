import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import type { AnimalKey, Trait } from "@/lib/wrapped/personality";
import type { ShareInputs } from "@/lib/wrapped/share";
import type { ShareDesign, ShareSize } from "@/wrapped/types";
import { SHARE } from "@/wrapped/designs/2026/surfaces";
import { monthName, percent, signedPercent } from "@/wrapped/designs/2026/copy";
import { artFor } from "@/wrapped/designs/2026/animals";
import { WeaveBand } from "@/wrapped/designs/2026/animals/kit";
import { NAMES, TRAIT_NAMES } from "@/wrapped/designs/2026/cards/personality";

/* ---------------------------------------------------------------------------
   The 2026 share images (#160, proposal § 11), after the prototype's `share()`.

   OUTSIDE THE PINNED DESIGN, ON PURPOSE (ADR-0042, amended). The story's cards are
   frozen with the year; a share image is drawn on request and stored nowhere, so it
   may change without restating anyone's story. It borrows the design's colours,
   animals and words by import, which reads the pinned files and changes none.

   ONE IMAGE PER SHAREABLE CARD. The money and portfolio images carry their own
   figures and no animal; the personality's carries the animal and its axes; the
   summary's carries all of it. Which values may go on which image is decided in
   `lib/wrapped/share.ts`, never here: this file draws whatever it is handed.

   DRAWN FROM `ShareInputs` AND NOTHING ELSE: the allow-listed values the reader
   ticked, the animal and its traits when the card carries them, the year. This
   file never sees a snapshot, so there is nothing here that could put an amount
   or a merchant on the image.

   SATORI, NOT A BROWSER. `next/og` lays this out with Satori's subset of CSS:
   every element with more than one child is a flex box, sizes are pixels, and
   the fonts are the TTF copies in `fonts/2026/` (Satori cannot read the app's woff2).

   EVERY CORD IS THE SAME LENGTH. A cord on a card is its figure to scale; here
   the cords carry values side by side that do not share a scale (a rate, a count,
   a name), so a longer cord would claim a size the value does not have. One
   upright cord, one equal pendant per value, the value beside its knot: a ledger
   that reads the same with one value or five.

   THE ANIMAL IS EXPANDED BEFORE SATORI SEES IT. Satori draws an inline <svg> but
   refuses a component inside one ("Only intrinsic elements are supported inside
   <svg>"), and Next refuses `react-dom/server` in app code, so `intrinsic` calls
   the kit's components (`Part`, `Eye`, the drawing itself: plain functions, no
   hooks) down to plain elements. The ids are fixed, one drawing per image, since
   `AnimalSvg` and `WeaveFrame` take theirs from `useId`. A nested <svg> is drawn
   twice and at the wrong scale by Satori, so the animal sits in a scaled <g>.

   FIRST PERSON, because the reader is the one posting it: "My 2026 in money".
--------------------------------------------------------------------------- */

const DISPLAY = "Schibsted Grotesk";
const SANS = "Instrument Sans";

/** The sheet's label for each path, in the order the sheet and the image list them. */
const ITEMS: Record<string, string> = {
  "money.savingsRate.value": "Savings rate",
  "money.lastYearSavingsRate.value": "Savings rate last year",
  "money.monthsWithData": "Months within income",
  "months.ranked.biggest": "Biggest and quietest month",
  "portfolio.twr": "Investment return",
  "personality.spendChange.value": "Spending change",
  "subscriptions.count": "Subscriptions",
  "travel.countries.count": "Countries",
  "categories.top.0.name": "Top category",
};

/* What each card's image says it is, above everything else on it. AN IMAGE WITHOUT
   THE ANIMAL LEADS WITH THE YEAR, as the summary card does: one large figure where
   the drawing would be, so a money image with three lines on it is not three small
   lines in an empty frame (looked at, at both sizes). Its title leaves the year to it. */
const TITLES: Record<ShareInputs["card"], (year: number) => string> = {
  money: () => "My year in money",
  portfolio: () => "My year in investments",
  personality: (y) => `My ${y} money personality`,
  summary: (y) => `My ${y} in money`,
};

type Line = { value: string; label: string };
const count = (n: number) => n.toLocaleString("en-GB");

/** The values on the image for `path`, and the words beside each. None when it is not there. */
function lines(path: string, f: ShareInputs["facts"], year: number): Line[] {
  const v = f[path];
  if (v === undefined) return [];
  switch (path) {
    case "money.savingsRate.value": return typeof v === "number" ? [{ value: percent(v), label: "of my income saved" }] : [];
    case "money.lastYearSavingsRate.value": return typeof v === "number" ? [{ value: percent(v), label: `saved in ${year - 1}` }] : [];
    case "money.monthsWithData": {
      /* Out of the months with data only: a month with no rows is a gap in the data,
         and counting it would share it as a month within income. None, nothing to say. */
      const over = f["money.monthsSpentOverIncome"];
      if (!Array.isArray(v) || !Array.isArray(over) || v.length === 0) return [];
      const within = v.filter((m) => !over.includes(m)).length;
      return [{ value: `${count(within)} of ${count(v.length)}`, label: "months I spent no more than I earned" }];
    }
    case "months.ranked.biggest": {
      const quiet = f["months.ranked.quietest"];
      if (typeof v !== "string" || typeof quiet !== "string") return [];
      return [{ value: monthName(v), label: "my biggest month" }, { value: monthName(quiet), label: "my quietest month" }];
    }
    case "portfolio.twr": return typeof v === "number" ? [{ value: signedPercent(v), label: "return on my investments" }] : [];
    case "personality.spendChange.value":
      return typeof v === "number" ? [{ value: percent(v), label: "my spending moved month to month" }] : [];
    case "subscriptions.count":
      return typeof v === "number" ? [{ value: count(v), label: v === 1 ? "subscription" : "subscriptions" }] : [];
    case "travel.countries.count":
      /* A floor says so on the image, as it does on the card: "at least 5". */
      return typeof v === "number" ? [{
        value: `${f["travel.countries.atLeast"] === true ? "at least " : ""}${count(v)}`,
        label: v === 1 ? "country I paid in" : "countries I paid in",
      }] : [];
    case "categories.top.0.name": return typeof v === "string" ? [{ value: v, label: "top category" }] : [];
    default: return [];
  }
}

/** `node` with every component called and every fragment flattened: only elements Satori can draw inside an <svg>. */
function intrinsic(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(intrinsic);
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: ReactNode; className?: string }>;
  if (typeof el.type === "function") return intrinsic((el.type as (props: unknown) => ReactNode)(el.props));
  if ((el.type as unknown) === Fragment) return intrinsic(el.props.children);
  /* The class names are the story's motion (`wr-breathe`, `wr-eye`), which a still image has no use for. */
  const { children, className: _motion, ...rest } = el.props;
  return createElement(el.type as string, { ...rest, key: el.key }, ...[children].flat().map(intrinsic));
}

/** The weave frame and the animal (or the Egg), as one inline SVG of `px` square. */
function Art({ animal, px }: { animal: AnimalKey | null; px: number }) {
  const { Drawing } = artFor(animal).art;
  return intrinsic(
    <svg width={px} height={px} viewBox="0 0 100 100">
      <WeaveBand uid="share-weave" />
      <g transform={`translate(7 7) scale(${86 / 240})`}>
        <Drawing uid="share-animal" />
      </g>
    </svg>,
  ) as ReactElement;
}

/**
 * One upright cord with an equal pendant per value, each value beside its knot, or
 * above its words when `stacked`: the larger figures of an image without the animal
 * leave no room for a long label on the same line.
 */
function Ledger({ lines, width, row, max = 80, stacked = false }: { lines: Line[]; width: number; row: number; max?: number; stacked?: boolean }) {
  const fs = Math.round(Math.min(max, row * (stacked ? 0.5 : 0.62)));
  const ls = Math.max(24, Math.round(fs * (stacked ? 0.34 : 0.38)));
  return (
    <div style={{ display: "flex", flexDirection: "column", width }}>
      {lines.map((l, i) => {
        const tone = SHARE.cords[i % SHARE.cords.length]!;
        const y = row / 2;
        return (
          <div key={l.label} style={{ display: "flex", alignItems: "center", height: row }}>
            <svg width={100} height={row} viewBox={`0 0 100 ${row}`} style={{ flexShrink: 0 }}>
              <path d={`M12 0 L12 ${row}`} stroke={SHARE.fg} strokeWidth={14} fill="none" strokeLinecap={i === 0 || i === lines.length - 1 ? "round" : "butt"} />
              <path d={`M12 ${y} Q 50 ${y + 5} 86 ${y}`} stroke={tone} strokeWidth={10} fill="none" strokeLinecap="round" />
              <ellipse cx={86} cy={y} rx={12} ry={8} fill={tone} stroke={SHARE.bg} strokeWidth={3} />
            </svg>
            <div style={{ display: "flex", flexDirection: stacked ? "column" : "row", alignItems: stacked ? "flex-start" : "baseline", marginLeft: 24 }}>
              <span style={{ fontFamily: DISPLAY, fontWeight: 600, fontSize: fs, lineHeight: stacked ? 1 : undefined, letterSpacing: "-0.02em", color: SHARE.fg }}>{l.value}</span>
              <span style={{ fontFamily: SANS, fontWeight: 500, fontSize: ls, color: SHARE.muted, marginLeft: stacked ? 0 : 18, marginTop: stacked ? 8 : 0 }}>{l.label}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Image({ inputs, size }: { inputs: ShareInputs; size: ShareSize }) {
  const f = inputs.facts;
  const year = inputs.year;
  const kind = f["personality.result.kind"];
  const animal = kind === "animal" && typeof f["personality.result.animal"] === "string"
    ? f["personality.result.animal"] as AnimalKey : null;
  const hasAnimal = kind === "animal" || kind === "egg";
  const name = animal ? `The ${NAMES[animal] ?? animal}` : "The Egg";
  const traitKeys = f["personality.result.traits"];
  const traits = animal && Array.isArray(traitKeys) ? traitKeys.map((t) => TRAIT_NAMES[t as Trait] ?? t).join(" · ") : "";
  const ledger = Object.keys(ITEMS).flatMap((p) => lines(p, f, year));
  const title = TITLES[inputs.card](year);
  const hero = (px: number) => (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", fontWeight: 600, fontSize: Math.round(px * 0.17), color: SHARE.muted }}>{title}</div>
      <div style={{ display: "flex", fontFamily: DISPLAY, fontWeight: 600, fontSize: px, lineHeight: 0.9, letterSpacing: "-0.04em", marginTop: Math.round(px * 0.06) }}>{String(year)}</div>
    </div>
  );
  const page = { display: "flex", flexDirection: "column" as const, width: "100%", height: "100%", background: SHARE.bg, color: SHARE.fg, fontFamily: SANS };
  const footer = <div style={{ display: "flex", fontFamily: SANS, fontWeight: 600, color: SHARE.muted, fontSize: size === "story" ? 30 : 26 }}>Khipu Wrapped</div>;

  if (size === "square" && !hasAnimal) {
    /* A lone figure (the portfolio's return) is drawn larger: it is the whole image. */
    const one = ledger.length === 1;
    const row = ledger.length ? Math.min(one ? 280 : 170, 560 / ledger.length) : 0;
    return (
      <div style={{ ...page, padding: 70 }}>
        {hero(200)}
        <div style={{ display: "flex", flex: 1, alignItems: "center" }}>
          {ledger.length ? <Ledger lines={ledger} width={940} row={row} max={one ? 136 : 84} stacked /> : null}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>{footer}</div>
      </div>
    );
  }
  if (size === "square") {
    const row = ledger.length ? Math.min(118, 470 / ledger.length) : 0;
    return (
      <div style={{ ...page, padding: 70 }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          {hasAnimal ? <div style={{ display: "flex", marginRight: 48 }}><Art animal={animal} px={360} /></div> : null}
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontWeight: 600, fontSize: 34, color: SHARE.muted }}>{title}</div>
            {hasAnimal ? <div style={{ display: "flex", fontFamily: DISPLAY, fontWeight: 600, fontSize: 96, lineHeight: 0.95, letterSpacing: "-0.03em", marginTop: 14 }}>{name}</div> : null}
            {traits ? <div style={{ display: "flex", fontWeight: 500, fontSize: 36, color: SHARE.muted, marginTop: 16 }}>{traits}</div> : null}
          </div>
        </div>
        <div style={{ display: "flex", flex: 1, alignItems: "center" }}>
          {ledger.length ? <Ledger lines={ledger} width={940} row={row} /> : null}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>{footer}</div>
      </div>
    );
  }
  if (!hasAnimal) {
    const one = ledger.length === 1;
    const row = ledger.length ? Math.min(one ? 380 : 230, 1040 / ledger.length) : 0;
    return (
      <div style={{ ...page, padding: "120px 90px 56px" }}>
        {hero(300)}
        <div style={{ display: "flex", flex: 1, alignItems: "center" }}>
          {ledger.length ? <Ledger lines={ledger} width={900} row={row} max={one ? 184 : 112} stacked /> : null}
        </div>
        <div style={{ display: "flex", justifyContent: "center" }}>{footer}</div>
      </div>
    );
  }
  const row = ledger.length ? Math.min(118, 640 / ledger.length) : 0;
  return (
    <div style={{ ...page, padding: "120px 90px 56px", alignItems: "center" }}>
      <div style={{ display: "flex", fontWeight: 600, fontSize: 40, color: SHARE.muted }}>{title}</div>
      {hasAnimal ? <div style={{ display: "flex", marginTop: 48 }}><Art animal={animal} px={560} /></div> : null}
      {hasAnimal ? <div style={{ display: "flex", fontFamily: DISPLAY, fontWeight: 600, fontSize: 136, lineHeight: 0.95, letterSpacing: "-0.03em", marginTop: 48 }}>{name}</div> : null}
      {traits ? <div style={{ display: "flex", fontWeight: 500, fontSize: 46, color: SHARE.muted, marginTop: 18 }}>{traits}</div> : null}
      <div style={{ display: "flex", flex: 1, alignItems: "center" }}>
        {ledger.length ? <Ledger lines={ledger} width={860} row={row} /> : null}
      </div>
      {footer}
    </div>
  );
}

export const share: ShareDesign = {
  fonts: [
    { family: DISPLAY, file: "schibsted-grotesk-latin-600-normal.ttf", weight: 600 },
    { family: SANS, file: "instrument-sans-latin-500-normal.ttf", weight: 500 },
    { family: SANS, file: "instrument-sans-latin-600-normal.ttf", weight: 600 },
  ],
  items: ITEMS,
  Image,
};
