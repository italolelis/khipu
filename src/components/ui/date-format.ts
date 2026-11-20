"use client";
import { createContext, useContext } from "react";
import { DEFAULT_PREFERENCES, type DateFormat } from "@/lib/preferences";

/* ---------------------------------------------------------------------------
   The reader's chosen date spelling, and how to read it.

   SPLIT FROM `date-text.tsx` FOR ONE REASON: a file that exports both components
   and plain functions breaks React Fast Refresh, which oxlint says out loud.
   Components live next door; the context and its hook live here.

   THE DEFAULT IS ISO AND IT IS DELIBERATE. A component rendered outside the
   provider — a test, a dialog mounted at the root, a page not yet converted —
   gets the unambiguous spelling rather than an American one. Silence falls back
   to the format that cannot be misread, not to a guess.
--------------------------------------------------------------------------- */

export const DateFormatContext = createContext<DateFormat>(DEFAULT_PREFERENCES.dateFormat);

/** The reader's chosen spelling, for callers that need the string itself. */
export function useDateFormat(): DateFormat {
  return useContext(DateFormatContext);
}
