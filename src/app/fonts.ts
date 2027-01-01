/**
 * The app's one typeface, loaded from files in this repo (ADR-0048).
 *
 * VENDORED, NOT FETCHED. `next/font/google` downloads at build time, and a build
 * that needs the network is a build nobody can run on a plane or behind a firewall.
 * `next/font/local` reads the woff2 files beside this module, hashes and serves them
 * from this app's own origin, so `npm run build` and the browser make no font
 * request anywhere. The files are the Latin subset of the @fontsource package
 * (v6.0.2, SIL OFL 1.1), and the licence sits next to them in `./fonts/`. To update
 * the face, replace the files and read the diff; do not add a fetch.
 *
 * ONE FACE, WHERE THERE WERE THREE. Register set figures, prose and provenance in
 * three families, and the reader met all three in one row: a name in one, a date in
 * another, an amount in the third. What tells those apart now is size, weight and
 * place, which is what a reader was using anyway.
 *
 * ONLY THE WEIGHTS THE APP USES: 400 for reading, 500 for a page's question and a
 * button, 600 for figures and headings. Every weight is a file the reader downloads.
 *
 * MONOSPACE IS THE SYSTEM'S. It is left for what must be read character by
 * character (a key's fingerprint, a rule's pattern, a token), which is a handful of
 * places and not worth a file.
 *
 * The variable is `--face-*` and not `--font-*` on purpose: a font declaring
 * `--font-sans` while the theme in `globals.css` declares the same name would be one
 * definition silently shadowing the other.
 */
import localFont from "next/font/local";

const app = localFont({
  src: [
    { path: "./fonts/hanken-grotesk-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/hanken-grotesk-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/hanken-grotesk-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--face-app",
  display: "swap",
});

/** The variable class, for the root element. */
export const faceClasses = app.variable;
