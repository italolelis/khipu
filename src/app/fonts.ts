/**
 * The three faces of the Register system (ADR-0039), loaded from files in this repo.
 *
 * VENDORED, NOT FETCHED. `next/font/google` downloads at build time, and a build
 * that needs the network is a build nobody can run on a plane or behind a firewall.
 * `next/font/local` reads the woff2 files beside this module, hashes and serves them
 * from this app's own origin, so `npm run build` and the browser make no font
 * request anywhere. The files are the Latin subset of the @fontsource packages
 * (v5.3.1, SIL OFL 1.1), and each licence sits next to its faces in `./fonts/`.
 * To update a face, replace the file and read the diff; do not add a fetch.
 *
 * ONLY THE WEIGHTS THE APP USES, counted from the source: Tailwind's `font-medium`
 * (500) and `font-semibold` (600) over a 400 body for the sans; 400 and 600 for the
 * display face, which sets figures; 400 for the mono. Every weight is a file the
 * reader downloads, and a weight nobody asks for is bytes for nothing. `font-bold`
 * appears three times and resolves to the nearest face (600); it was not worth a file.
 *
 * WHAT EACH FACE IS FOR, and the line is about content, not size:
 *   display (Schibsted Grotesk): FIGURES. Tabular numerals, via `tnum`.
 *   sans (Instrument Sans): prose, labels and headings.
 *   mono (DM Mono): DATES AND PROVENANCE: as-of lines, identifiers, patterns, keys.
 *     Never an amount. A column of figures is set in the display face with tabular
 *     numerals, which lines digits up without making money look like a log line.
 *
 * Each exports a CSS variable (`--face-*`) rather than a class, because the Tailwind
 * theme in `globals.css` names the stacks and needs a fallback chain behind them.
 * The variable names differ from Tailwind's `--font-*` on purpose: a font declaring
 * `--font-display` while the theme declares the same name would be one definition
 * silently shadowing the other.
 */
import localFont from "next/font/local";

export const display = localFont({
  src: [
    { path: "./fonts/schibsted-grotesk-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/schibsted-grotesk-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--face-display",
  display: "swap",
});

export const sans = localFont({
  src: [
    { path: "./fonts/instrument-sans-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/instrument-sans-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/instrument-sans-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--face-sans",
  display: "swap",
});

export const mono = localFont({
  src: [{ path: "./fonts/dm-mono-latin-400-normal.woff2", weight: "400", style: "normal" }],
  variable: "--face-mono",
  display: "swap",
});

/** The three variable classes, for the root element. */
export const faceClasses = `${display.variable} ${sans.variable} ${mono.variable}`;
