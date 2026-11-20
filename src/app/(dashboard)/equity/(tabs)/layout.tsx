import type { ReactNode } from "react";
import { SectionTabs } from "@/components/chrome/section-tabs";

/* ---------------------------------------------------------------------------
   Equity's tabs, drawn once for every reading of the section (ADR-0030).

   A ROUTE GROUP, `(tabs)`, AND NOT THE SEGMENT ITSELF. `/equity/[id]` is a grant,
   a record inside Equity rather than a reading of it, and a layout on the whole
   segment would put a strip of Grants and Employers over one grant's own page.
   The group gives the layout to the two readings and leaves the record without.

   THE LAYOUT OWNS THE STRIP AND NOTHING ELSE. The section's name is the app bar's
   (`SectionName`), so there is no second title to draw; each tab's page owns its
   hero, notices, stats, assist and sections, which is what keeps the page
   contract a per-tab claim. This file is the template a later section copies.
--------------------------------------------------------------------------- */

export default function EquityTabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs section="equity" />
      {children}
    </>
  );
}
