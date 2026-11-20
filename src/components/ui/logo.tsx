"use client";
import { useState } from "react";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The mark beside a name.

   THE LETTER MARK IS THE DEFAULT, NOT THE FALLBACK, and that is what keeps the
   list from looking broken. Most merchants never print a domain on a bank
   statement and most employers will never have a website on file, so most rows
   will never have artwork — a list where a third of the rows carry a logo and
   the rest carry a hole reads as a loading failure.

   So both cases are the SAME SHAPE: one size, one corner radius, one hairline
   ring, on the same surface. A row does not change height or alignment when an
   image arrives or fails, because the geometry never depended on the image.

   REAL LOGOS ARE THE ONE PLACE BRAND COLOUR IS ALLOWED, and they are not
   allowed to shout. Each sits inside a neutral tile with a ring, which does two
   things: it gives a set of mismatched icons — some square, some circular, some
   with their own white background — a single silhouette, and it stops a
   saturated logo competing with the app's own accent for attention. Nothing is
   desaturated, because a wrong-coloured logo is more distracting than a bright
   one.

   THE CALLER RESOLVES THE DOMAIN, AND THIS KNOWS NOTHING ABOUT WHO IT IS DRAWING.
   It used to reach into the subscriptions brand list to guess a host from a name,
   which was right for the one screen it served and wrong the moment a second one
   wanted a mark — an employer is not in a list of streaming services, and a
   component in `ui/` that imports a domain module is not a primitive. Subscriptions
   passes `domain ?? brandDomain(name)` and gets exactly what it had.

   The letter mark's colour is taken from the chart palette by hashing the name,
   so it is stable — the same service is the same colour on every visit and after
   any reorder — and drawn from steps that have already passed the palette
   validator rather than from a hue invented here.
--------------------------------------------------------------------------- */

/** Validated categorical steps. Never a generated hue. */
const SLOTS = 8;

/**
 * A stable slot from a name.
 *
 * djb2, because the requirement is only that it is deterministic and spreads
 * short strings; `charCodeAt(0) % 8` was the first version and put every
 * merchant beginning with S on the same colour.
 */
function slotFor(name: string): number {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) | 0;
  return (Math.abs(h) % SLOTS) + 1;
}

/** The first real letter, so "1Password" and "·shop" do not show punctuation. */
function initial(name: string): string {
  const letter = [...name].find((c) => /\p{L}|\p{N}/u.test(c));
  return (letter ?? "?").toUpperCase();
}

export function Logo({
  name, domain, size = 28, className,
}: {
  name: string;
  domain?: string | null;
  size?: number;
  className?: string;
}) {
  /* A 404 is the ORDINARY case, not an error: most sites have no
     apple-touch-icon and the route says so with a status rather than a picture.
     Swapping to the letter mark on error is what makes that invisible. */
  const [failed, setFailed] = useState(false);
  const host = domain?.trim() || null;
  const showImage = Boolean(host) && !failed;
  const color = `var(--chart-${slotFor(name)})`;

  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center overflow-hidden rounded-[7px] ring-1 ring-border ring-inset",
        showImage ? "bg-surface-2" : "",
        className,
      )}
      style={{
        width: size,
        height: size,
        // The tint is the letter mark's whole appearance, so it is only applied
        // when there is no image to sit behind.
        background: showImage ? undefined : `color-mix(in oklab, ${color} 18%, var(--surface-2))`,
      }}
    >
      {showImage ? (
        <img
          src={`/internal/logo/${encodeURIComponent(host!)}`}
          alt=""
          width={size} height={size}
          loading="lazy"
          onError={() => setFailed(true)}
          className="size-full object-contain p-[3px]"
        />
      ) : (
        <span
          className="font-semibold"
          style={{ color, fontSize: Math.round(size * 0.44), lineHeight: 1 }}
        >
          {initial(name)}
        </span>
      )}
    </span>
  );
}
