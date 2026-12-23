import { renderToStaticMarkup } from "react-dom/server";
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

   THE ANIMAL IS AN SVG IMAGE. The drawings are React components that take their
   ids from `useId`, and Satori calls components without React's dispatcher, so
   the frame and the animal are rendered to SVG markup here, with fixed ids (one
   drawing per image), and handed to Satori as a data URI.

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
function line(path: string, v: ShareInputs["facts"][string], year: number): { value: string; label: string } | null {
  if (v === undefined) return null;
  switch (path) {
    case "money.savingsRate.value": return typeof v === "number" ? { value: percent(v), label: "of my income saved" } : null;
    case "money.lastYearSavingsRate.value": return typeof v === "number" ? { value: percent(v), label: `saved in ${year - 1}` } : null;
    case "portfolio.twr": return typeof v === "number" ? { value: signedPercent(v), label: "return on my investments" } : null;
    case "travel.countries.count":
      return typeof v === "number" ? { value: v.toLocaleString("en-GB"), label: v === 1 ? "country I paid in" : "countries I paid in" } : null;
    case "categories.top.0.name": return typeof v === "string" ? { value: v, label: "top category" } : null;
    default: return null;
  }
}

/** The weave frame and the animal (or the Egg), as one SVG, as a data URI Satori can draw. */
function artUri(animal: AnimalKey | null): string {
  const { art } = artFor(animal);
  const { Drawing } = art;
  const svg = renderToStaticMarkup(
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="600" height="600">
      <WeaveBand uid="share-weave" />
      <svg x="7" y="7" width="86" height="86" viewBox="0 0 240 240">
        <Drawing uid="share-animal" />
      </svg>
    </svg>,
  );
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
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
  const lines = Object.keys(ITEMS).map((p) => line(p, f[p], year)).filter((l): l is { value: string; label: string } => l !== null);
  const art = hasAnimal ? artUri(animal) : null;
  const page = { display: "flex", flexDirection: "column" as const, width: "100%", height: "100%", background: SHARE.bg, color: SHARE.fg, fontFamily: SANS };
  const footer = <div style={{ display: "flex", fontFamily: SANS, fontWeight: 600, color: SHARE.muted, fontSize: size === "story" ? 30 : 26 }}>Khipu Wrapped</div>;

  if (size === "square") {
    const row = lines.length ? Math.min(118, 470 / lines.length) : 0;
    return (
      <div style={{ ...page, padding: 70 }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          {art ? <img src={art} width={360} height={360} alt="" style={{ marginRight: 48 }} /> : null}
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
      {art ? <img src={art} width={560} height={560} alt="" style={{ marginTop: 48 }} /> : null}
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
