import type { ReactNode } from "react";
import { SectionTabs } from "@/components/chrome/section-tabs";

/* ---------------------------------------------------------------------------
   Settings' tabs, drawn once for every panel of the section (ADR-0030, khipu-private#413).
   Same template as Equity's: a route group so the strip belongs to the panels
   and not to a future record route, and the strip is all this file owns.

   IT WAS 1,934 WORDS ACROSS NINE READINGS, 1,045 of them visible on arrival, and
   the reading the rail landed on put 236 words above the fold at 1440×900 against
   a budget of 160. Nine became five (see `SETTINGS_PANELS`) and Categories and rules then left for
   Transactions (ADR-0038), so four, and Connections then left for Sources (#116), so
   three: Providers, Your situation and Preferences. What is left is
   configuration only: `docs/adr/0001-settings-is-configuration-only.md`.

   AND IT COST WHAT `/portfolio` COSTS, which was the other thing wrong with a page
   that is only configuration: 350 ms against 6 ms for `/account`, none of it
   configuration. `ruleDrift` walked 150 rules over 10,000 transactions (202 ms),
   `listSecurities` asked for a price per instrument in a loop (59 ms, and 248
   round trips on Postgres), and the AI card's preview built the whole read model
   for a disclosure that starts closed (removed with it in #179). The two that
   remain stay behind route handlers (`/internal/rules/drift`, `/internal/securities`) that
   the panel asks for when it mounts, and `settings-cost.test.ts` pins the imports.

   NOW EACH PANEL IS ALSO ITS OWN ROUTE, so a page no longer awaits five panels'
   data to draw one: a hash never reaches the server, and a path does. Each tab's
   page asks `getSettings` for its own panel and nothing else.

   THE READER IS OWNER-FIRST ON THESE, a decision rather than an oversight.
   Connections and Import are beginner-first, and one voice was never going to fit
   a first upload and a preferences form. (Both left for Sources as tabs, #116, so
   Settings is now owner-first throughout.) What binds both is the budget: 160 words
   above the fold. `SETTINGS_PANELS` is enumerated by the browser suite so every
   panel is measured, not only the first.

   A TITLE AND NO HERO CARD on every tab, each named on `TITLE_ROUTES`: the routes
   change configuration and report nothing, so there is no claim for a card to bind
   a caveat to. The section's name is the app bar's; the tab names are the strip's.
--------------------------------------------------------------------------- */

export default function SettingsTabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs section="settings" />
      {children}
    </>
  );
}
