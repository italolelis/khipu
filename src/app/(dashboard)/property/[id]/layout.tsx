import type { ReactNode } from "react";
import { SectionTabs } from "@/components/chrome/section-tabs";

/* ---------------------------------------------------------------------------
   One property's tabs, drawn once for every reading of it (ADR-0030).

   ON THE RECORD'S SEGMENT, which is what makes this the first dynamic section on
   the tab strip: `SectionTabs` builds each tab on `/property/<id>` from the
   pathname (`recordPath`), so a reading is never chosen before the property. The
   list at `/property` is outside this segment and has no strip.

   THE LAYOUT OWNS THE STRIP AND NOTHING ELSE; each reading's page owns its hero,
   notices, stats, assist and sections, so the page contract stays a per-tab claim.
--------------------------------------------------------------------------- */

export default function PropertyTabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs section="property" />
      {children}
    </>
  );
}
