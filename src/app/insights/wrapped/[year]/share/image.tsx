import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import type { ShareInputs } from "@/lib/wrapped/share";
import { shareFor } from "@/wrapped/share";
import { SHARE_SIZES, type ShareDesign, type ShareSize } from "@/wrapped/types";

/* ---------------------------------------------------------------------------
   A Wrapped year's share image, as a PNG (#160, proposal § 11).

   BESIDE ITS ROUTE, NOT IN `views/`. A view draws markup from data it is handed;
   this reads font files from disk, keeps them in a module-level cache and answers
   with a `Response`, which is a route handler's work. It lived in `views/` and was
   listed there as "rendering no amount", a guard written for something else.

   THE ROUTE HANDS THIS THE INPUTS, NEVER THE SNAPSHOT. `getWrappedShare` has
   already cut the year down to the allow-listed values the reader ticked for one
   card, so the `Image` (`src/wrapped/share/`) is drawn from those and nothing else.

   THE FONTS ARE READ FROM `src/wrapped/share/fonts/<version>/`, once per process, relative to
   the working directory, as `next/og`'s own guide does. A computed path is one
   the tracer cannot follow, hence the `turbopackIgnore` (`src/lib/crypto.ts`
   argues it at length) and the `outputFileTracingIncludes` entry in
   `next.config.ts` that puts the files in the standalone image. Without that
   entry every share fails with ENOENT, and only in production.

   PRIVATE AND NEVER CACHED. The PNG is the reader's year; it leaves the browser
   only through their own share sheet, clipboard or download, and no shared cache
   or public URL ever holds it.
--------------------------------------------------------------------------- */

type Font = { name: string; data: ArrayBuffer; weight: 400 | 500 | 600; style: "normal" };
const loaded = new Map<string, Promise<Font[]>>();

function fontsOf(version: string, share: ShareDesign): Promise<Font[]> {
  let fonts = loaded.get(version);
  if (!fonts) {
    fonts = Promise.all(share.fonts.map(async (f) => {
      const path = join(process.cwd(), "src/wrapped/share/fonts", version, f.file);
      const b = await readFile(/* turbopackIgnore: true */ path);
      return { name: f.family, data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, weight: f.weight, style: "normal" as const };
    }));
    /* A failed read is not kept, so a missing file is reported on every request rather than cached as an answer. */
    fonts.catch(() => loaded.delete(version));
    loaded.set(version, fonts);
  }
  return fonts;
}

export const isShareSize = (s: string): s is ShareSize => Object.hasOwn(SHARE_SIZES, s);

/** The PNG of one card's share image, in one of the sheet's sizes. Null when the design is not shared. */
export async function shareImage(share: { designVersion: string; inputs: ShareInputs }, size: ShareSize): Promise<Response | null> {
  const design = shareFor(share.designVersion);
  if (!design) return null;
  const { Image } = design;
  return new ImageResponse(<Image inputs={share.inputs} size={size} />, {
    ...SHARE_SIZES[size],
    fonts: await fontsOf(share.designVersion, design),
    headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
}
