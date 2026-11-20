"use client";
import { createContext, useContext } from "react";

/* ---------------------------------------------------------------------------
   Whether privacy mode is on, for the few components that must know (khipu-private#369).

   SPLIT FROM `money.tsx` FOR THE REASON `date-format.ts` IS SPLIT FROM
   `date-text.tsx`: a file exporting both components and plain values breaks
   React Fast Refresh, which oxlint says out loud.

   THE VISUAL MASK DOES NOT NEED THIS. It is `[data-privacy]` on the frame and
   a rule in `globals.css`. What needs the flag is the TAB STOP and ACCESSIBLE
   NAME: a marker is focusable only while masked, so the keyboard can peek at
   one figure without privacy-off pages gaining a tab stop per amount, and the
   screen reader hears the figure while the dots are drawn, not spoken.

   OFF BY DEFAULT, so a component rendered outside the frame — a test, a public
   page — renders exactly what it rendered before the mode existed.
--------------------------------------------------------------------------- */

export const PrivacyContext = createContext<boolean>(false);

/**
 * Whether amounts are masked right now.
 *
 * NOT A WAY TO GET AN AMOUNT AS A STRING — a string cannot be masked, so there
 * is no hiding form of one. Widen the prop to `ReactNode` and pass `<Money>`.
 * This is for the rare caller that must DROP an amount while privacy is on: a
 * `title` tooltip, which shows on hover and cannot hold a marker.
 */
export function usePrivacy(): boolean {
  return useContext(PrivacyContext);
}
