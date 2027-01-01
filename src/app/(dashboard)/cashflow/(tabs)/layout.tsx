import type { ReactNode } from "react";
import { SectionTabs } from "@/components/chrome/section-tabs";

/* ---------------------------------------------------------------------------
   Cashflow's tabs, drawn once for every reading of the section (ADR-0030, ADR-0038).

   THE LAYOUT OWNS THE STRIP AND NOTHING ELSE, as Equity's does: the section's name is the
   rail's current row, and each tab's page owns its hero, notices, stats and sections, which is what
   keeps the page contract a per-tab claim. The `(tabs)` group has no sibling record here
   (Equity's `[id]` is the reason it exists there); it is kept so every tabbed section is
   shaped the same and the next one copies a template rather than choosing a layout.
--------------------------------------------------------------------------- */

export default function CashflowTabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs section="cashflow" />
      {children}
    </>
  );
}
