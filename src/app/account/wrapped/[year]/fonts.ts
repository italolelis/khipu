/**
 * The two faces Khipu Wrapped is set in, loaded only where a story plays.
 *
 * A RELEASED DESIGN DOES NOT CHANGE (ADR-0042 § 5), and the 2026 design names its
 * faces as `--face-display` and `--face-sans`, which were the app's own when it was
 * released. The app has since moved to one face (ADR-0048). Letting the story follow
 * would have redrawn every card without touching a byte of the pinned folder, which
 * is the one way past that pin: the hash covers the file that asks for the variable
 * and not the file that answers it.
 *
 * So the old faces stay, under the old names, on this route alone. `layout.tsx`
 * beside this file puts them on the page; nothing else in the app may read them.
 */
import localFont from "next/font/local";

const display = localFont({
  src: [
    { path: "../../../fonts/schibsted-grotesk-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../../../fonts/schibsted-grotesk-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--face-display",
  display: "swap",
});

const sans = localFont({
  src: [
    { path: "../../../fonts/instrument-sans-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../../../fonts/instrument-sans-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "../../../fonts/instrument-sans-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--face-sans",
  display: "swap",
});

export const wrappedFaces = `${display.variable} ${sans.variable}`;
