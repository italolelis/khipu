"use client";
import { createContext, useContext } from "react";

/* ---------------------------------------------------------------------------
   The one place privacy mode is switched (khipu-private#376).

   `Frame` OWNS IT, because it already owns `data-privacy`: the mask, the tab stop on
   every amount and the control move together on the same render. The control is
   "Hide amounts" in the account menu (ADR-0048; it was an eye in the top bar), and
   there are two of those menus, the rail's and the phone header's. Two copies of one
   setting is how they end up disagreeing until a reload.

   A CONTEXT RATHER THAN A PROP because the menus sit in different subtrees of the
   frame, and the layout is a server component that cannot hold state for either.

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
