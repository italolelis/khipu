import type { ReactNode } from "react";
import { SectionTabs } from "@/components/chrome/section-tabs";

/* ---------------------------------------------------------------------------
   Portfolio's tabs, drawn once for every reading of the section (ADR-0030).
   Copied from Equity's layout: a route group, so a record route added beside the
   readings later gets no strip, and the layout owns the strip and nothing else.
   Each tab's page owns its hero, notices, stats and sections.
--------------------------------------------------------------------------- */

export default function PortfolioTabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs section="portfolio" />
      {children}
    </>
  );
}
