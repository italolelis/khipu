"use client";
import { createContext, useContext } from "react";

/* ---------------------------------------------------------------------------
   The one place privacy mode is switched (khipu-private#376).

   TWO CONTROLS, ONE SETTING: the eye in the app bar and the switch in Settings.
   Each used to be able to hold its own copy, which is how two controls for one
   preference end up disagreeing until a reload. Both read and write THIS, and
   `Frame` owns it — it already owns `data-privacy`, so the mask, the tab stop on
   every amount and both controls move together on the same render.

   A CONTEXT RATHER THAN A PROP because the bar and the Settings page sit in
   different subtrees of the frame, and the layout is a server component that
   cannot hold state for either.

   `set` is optimistic and persists: it flips at once, writes through the profile
   Operation, and refreshes the page's server data — `useRefresh()`, not
   `revalidatePath` (AGENTS.md § Performance, rule 3).

   OFF AND INERT OUTSIDE A FRAME, like `PrivacyContext`: a component rendered
   without one reads "off" and its switch does nothing, rather than throwing.
--------------------------------------------------------------------------- */

export type PrivacyControl = {
  on: boolean;
  set: (next: boolean) => void;
};

export const PrivacyControlContext = createContext<PrivacyControl>({ on: false, set: () => {} });

export function usePrivacyControl(): PrivacyControl {
  return useContext(PrivacyControlContext);
}
