import type { ReactNode } from "react";
import { SectionTabs } from "@/components/chrome/section-tabs";

/* Goals' tabs, drawn once for both readings (ADR-0030). The layout owns the strip
   and nothing else: the section's name is the app bar's, and each tab's page owns
   its hero, so the page contract stays a per-tab claim. See Equity's layout. */
export default function GoalsTabsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs section="goals" />
      {children}
    </>
  );
}
