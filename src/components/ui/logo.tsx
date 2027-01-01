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

   THE LETTER MARK IS GREY (ADR-0048). It was coloured by hashing the name into the
   chart palette, so a gym was the colour of day-to-day spending and a landlord the
   colour of a gain, beside amounts where those colours meant something.
--------------------------------------------------------------------------- */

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

  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center overflow-hidden rounded-md bg-surface-2 ring-1 ring-border ring-inset",
        className,
      )}
      style={{
        width: size,
        height: size,
      }}
    >
      {showImage ? (
        <img
          src={`/internal/logo/${encodeURIComponent(host!)}`}
          alt=""
          width={size} height={size}
          loading="lazy"
          onError={() => setFailed(true)}
          /* A 404 can arrive before React has attached `onError` to the server's markup, and
             the event is then lost: the row kept the browser's torn-picture mark. An image
             that is complete and has no width has already failed. */
          ref={(img) => { if (img?.complete && img.naturalWidth === 0) setFailed(true); }}
          className="size-full object-contain p-[3px]"
        />
      ) : (
        <span
          className="font-semibold text-muted-foreground"
          style={{ fontSize: Math.round(size * 0.44), lineHeight: 1 }}
        >
          {initial(name)}
        </span>
      )}
    </span>
  );
}
