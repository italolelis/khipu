"use client";
import type { ReactNode } from "react";
import { amountPattern, money, signed as signedMoney } from "@/lib/format";
import { WithDates } from "@/components/ui/date-text";
import { PrivacyContext, usePrivacy } from "@/components/ui/privacy";

/* ---------------------------------------------------------------------------
   Every currency amount the app writes, in an element privacy mode can mask.

   THE SHAPE OF THE DATE-FORMAT WORK, ON PURPOSE (`date-text.tsx`). A flag the
   layout reads from the profile, a component per figure, a component for a
   sentence that carries figures, and a check on the RENDERED page rather than a
   grep of the source — because a grep of the source left survivors three times
   over for dates, and the shapes an amount comes in are the same four: JSX
   children, table `render` callbacks, `value` props, and template strings.

   THE SWITCH IS ON THE FRAME, NOT THREADED. `Frame` sets `data-privacy` and
   `globals.css` masks every `[data-slot="money"]` under it, revealing one on
   `:hover` or `:focus-visible`. So no component here decides what to mask;
   it only decides what is an amount. The context next door (`privacy.ts`) is
   for the tab stop and accessible name, which CSS cannot add.

   HOW TO MIGRATE A CALL SITE — the whole recipe, for khipu-private#371 to khipu-private#375:

     money(x, c)                 → <Money n={x} currency={c} />
     money(x)                    → <Money n={x} />            (EUR, as before)
     money(x, c, { decimals })   → <Money n={x} currency={c} decimals={…} />
     signed(x, c, opts)          → <Money n={x} currency={c} signed … />
     `${money(x, c)} a year`     → <><Money n={x} currency={c} /> a year</>
     <WithDates text={s} />      → <WithAmounts text={s} />   (dates still formatted)
     {s} where s is prose that may carry an amount → <WithAmounts text={s} />

   A PROP TYPED `string` that now has to take an amount is widened to
   `ReactNode` where the component is the app's own — `Stat` and `Hero` were.
   There is no string form of a hidden amount, so there is no hook returning
   one; `usePrivacy()` exists for the one case that has to drop an amount, a
   `title` tooltip.

   WHAT IS NOT AN AMOUNT stays as it is: counts, percentages, Units, share and
   coin quantities, dates. Charts use their string-formatting seam for SVG axes,
   labels and tooltips; screen-reader lists retain the original figures.
--------------------------------------------------------------------------- */

export function PrivacyProvider({ value, children }: { value: boolean; children?: ReactNode }) {
  return <PrivacyContext.Provider value={value}>{children}</PrivacyContext.Provider>;
}

/**
 * One currency amount, formatted exactly as `money()` — or `signed()` with
 * `signed` — formats it, inside the marker privacy mode masks.
 *
 * The defaults are `money()`'s, so a call site's text cannot change in the swap.
 */
export function Money({ n, currency = "EUR", decimals = false, signed = false }: {
  n: number;
  currency?: string;
  /** Two decimals rather than whole units, as `money(n, c, { decimals: true })`. */
  decimals?: boolean;
  /** Its direction stated, "+€40" or "−€40", as `signed()` writes it. */
  signed?: boolean;
}) {
  const text = signed ? signedMoney(n, currency, { decimals }) : money(n, currency, { decimals });
  return <Marker>{text}</Marker>;
}

/**
 * The marker itself: `data-slot="money"`, and a tab stop while privacy is on.
 *
 * NOT `aria-hidden`, EVER. The mask is for a shared screen; the reader's own
 * screen reader still says the figure (khipu-private#369, story 18). An explicit accessible
 * name keeps the masked marker's spoken value unambiguous; the dots themselves
 * are a painted background, not generated text.
 * The tab stop makes `:focus-visible` reveal it, so the peek is not mouse-only.
 */
function Marker({ children }: { children: string }) {
  const masked = usePrivacy();
  return <span data-slot="money" tabIndex={masked ? 0 : undefined}
    aria-label={masked ? children : undefined}>
    {children}<span data-slot="money-mask" aria-hidden="true" />
  </span>;
}

/**
 * A sentence with each currency amount in it marked, and every word around
 * them left as it was.
 *
 * FOR TEXT WRITTEN ELSEWHERE — a finding's title and detail, advice a model
 * wrote — where the amount is already inside a string by the time it arrives.
 * `amountPattern()` is what an amount looks like; it has its own literal test.
 *
 * COMPOSES WITH `WithDates`: the words between amounts go through it, so a
 * sentence carrying both — "decide by 2026-10-29 or pay €40 more" — needs this
 * one component and keeps its date in the reader's format.
 *
 * EXCEPT `verbatim`: text that is somebody else's, quoted whole — a bank's own
 * description. Its amounts still mask; its words, dates included, are left as
 * they were written, because the reader's date format is not ours to impose on
 * another party's free text (`data-verbatim`, the date sweep's exemption).
 */
export function WithAmounts({ text, verbatim = false }: { text: string; verbatim?: boolean }) {
  const parts = text.split(amountPattern());
  return <>{parts.map((p, i) => (i % 2
    ? <Marker key={i}>{p}</Marker>
    : verbatim ? p : <WithDates key={i} text={p} />))}</>;
}
