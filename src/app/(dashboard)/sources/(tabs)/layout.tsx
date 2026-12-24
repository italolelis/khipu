import type { ReactNode } from "react";
import { SectionTabs } from "@/components/chrome/section-tabs";

/* ---------------------------------------------------------------------------
   Sources' tabs, drawn once for every reading of the section (ADR-0030, ADR-0038,
   #116). Same template as Settings': a route group so the strip belongs to the
   readings and not to a future record route, and the strip is all this file owns.

   GETTING DATA IN IS ONE SECTION. The accounts and how fresh each is, a Statement
   brought in by hand, and the credentials Khipu fetches with on its own were three
   places in three sections (Accounts under Money, Import above the groups,
   Connections in Settings), so "is my data current, and how do I bring more in?"
   took a trip through all three. Each is a tab at its own route; the first is the
   bare `/sources`.

   NO COUNT ON A TAB. The rail already carries the stale count on the Sources row,
   read through the frame from the same function the first tab's hero reads, and a
   second badge here would be a second place for the number to disagree with itself.
--------------------------------------------------------------------------- */

export default function SourcesTabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs section="sources" />
      {children}
    </>
  );
}
