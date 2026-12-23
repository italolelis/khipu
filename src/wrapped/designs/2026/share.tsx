import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import type { AnimalKey, Trait } from "@/lib/wrapped/personality";
import type { ShareInputs } from "@/lib/wrapped/share";
import type { ShareDesign, ShareSize } from "@/wrapped/types";
import { SHARE } from "./surfaces";
import { percent, signedPercent } from "./copy";
import { artFor } from "./animals";
import { WeaveBand } from "./animals/kit";
import { NAMES, TRAIT_NAMES } from "./cards/personality";

/* ---------------------------------------------------------------------------
   The 2026 share image (#160, proposal § 11), after the prototype's `share()`.

   DRAWN FROM `ShareInputs` AND NOTHING ELSE: the allow-listed values the reader
   ticked, the animal and its traits, the year. This file never sees a snapshot,
   so there is nothing here that could put an amount or a merchant on the image.

   SATORI, NOT A BROWSER. `next/og` lays this out with Satori's subset of CSS:
   every element with more than one child is a flex box, sizes are pixels, and
   the fonts are the TTF copies in `fonts/` (Satori cannot read the app's woff2).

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
  "portfolio.twr": "Investment return",
  "travel.countries.count": "Countries",
  "categories.top.0.name": "Top category",
};

/** A value on the image, and the words beside it. */
function line(path: string, f: ShareInputs["facts"], year: number): { value: string; label: string } | null {
  const v = f[path];
  if (v === undefined) return null;
  switch (path) {
    case "money.savingsRate.value": return typeof v === "number" ? { value: percent(v), label: "of my income saved" } : null;
    case "money.lastYearSavingsRate.value": return typeof v === "number" ? { value: percent(v), label: `saved in ${year - 1}` } : null;
    case "portfolio.twr": return typeof v === "number" ? { value: signedPercent(v), label: "return on my investments" } : null;
    case "travel.countries.count":
      /* A floor says so on the image, as it does on the card: "at least 5". */
      return typeof v === "number" ? {
        value: `${f["travel.countries.atLeast"] === true ? "at least " : ""}${v.toLocaleString("en-GB")}`,
        label: v === 1 ? "country I paid in" : "countries I paid in",
      } : null;
    case "categories.top.0.name": return typeof v === "string" ? { value: v, label: "top category" } : null;
    default: return null;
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

/** One upright cord with an equal pendant per value, each value beside its knot. */
function Ledger({ lines, width, row }: { lines: { value: string; label: string }[]; width: number; row: number }) {
  const fs = Math.round(Math.min(80, row * 0.62));
  const ls = Math.max(24, Math.round(fs * 0.38));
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
            <div style={{ display: "flex", alignItems: "baseline", marginLeft: 24 }}>
              <span style={{ fontFamily: DISPLAY, fontWeight: 600, fontSize: fs, letterSpacing: "-0.02em", color: SHARE.fg }}>{l.value}</span>
              <span style={{ fontFamily: SANS, fontWeight: 500, fontSize: ls, color: SHARE.muted, marginLeft: 18 }}>{l.label}</span>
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
  const lines = Object.keys(ITEMS).map((p) => line(p, f, year)).filter((l): l is { value: string; label: string } => l !== null);
  const page = { display: "flex", flexDirection: "column" as const, width: "100%", height: "100%", background: SHARE.bg, color: SHARE.fg, fontFamily: SANS };
  const footer = <div style={{ display: "flex", fontFamily: SANS, fontWeight: 600, color: SHARE.muted, fontSize: size === "story" ? 30 : 26 }}>Khipu Wrapped</div>;

  if (size === "square") {
    const row = lines.length ? Math.min(118, 470 / lines.length) : 0;
    return (
      <div style={{ ...page, padding: 70 }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          {hasAnimal ? <div style={{ display: "flex", marginRight: 48 }}><Art animal={animal} px={360} /></div> : null}
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontWeight: 600, fontSize: 34, color: SHARE.muted }}>{`My ${year} in money`}</div>
            {hasAnimal ? <div style={{ display: "flex", fontFamily: DISPLAY, fontWeight: 600, fontSize: 96, lineHeight: 0.95, letterSpacing: "-0.03em", marginTop: 14 }}>{name}</div> : null}
            {traits ? <div style={{ display: "flex", fontWeight: 500, fontSize: 36, color: SHARE.muted, marginTop: 16 }}>{traits}</div> : null}
          </div>
        </div>
        <div style={{ display: "flex", flex: 1, alignItems: "center" }}>
          {lines.length ? <Ledger lines={lines} width={940} row={row} /> : null}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>{footer}</div>
      </div>
    );
  }
  const row = lines.length ? Math.min(118, 640 / lines.length) : 0;
  return (
    <div style={{ ...page, padding: "120px 90px 56px", alignItems: "center" }}>
      <div style={{ display: "flex", fontWeight: 600, fontSize: 40, color: SHARE.muted }}>{`My ${year} in money`}</div>
      {hasAnimal ? <div style={{ display: "flex", marginTop: 48 }}><Art animal={animal} px={560} /></div> : null}
      {hasAnimal ? <div style={{ display: "flex", fontFamily: DISPLAY, fontWeight: 600, fontSize: 136, lineHeight: 0.95, letterSpacing: "-0.03em", marginTop: 48 }}>{name}</div> : null}
      {traits ? <div style={{ display: "flex", fontWeight: 500, fontSize: 46, color: SHARE.muted, marginTop: 18 }}>{traits}</div> : null}
      <div style={{ display: "flex", flex: 1, alignItems: "center" }}>
        {lines.length ? <Ledger lines={lines} width={860} row={row} /> : null}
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
