import type { ReactNode } from "react";
import { SETTINGS_PANELS } from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   One Settings panel's heading and body. A SERVER COMPONENT NOW.

   IT WAS A CLIENT SHELL THAT READ THE URL HASH and mounted whichever of five
   panels it named, so the page had to build all five before the browser said
   which (khipu-private#413). A panel is a route (ADR-0030): the page builds one, and this
   only draws its heading, the figure about it, and its blurb. The label and blurb
   are still `SETTINGS_PANELS`', never the page's, so a renamed panel has one name
   and the tab strip and this heading cannot disagree.
--------------------------------------------------------------------------- */

export type SettingsPanelKey = (typeof SETTINGS_PANELS)[number]["key"];

export function SettingsShell({ panel, hint, children }: {
  panel: SettingsPanelKey;
  /**
   * A small count or status beside the heading. Derived from a query this route
   * ran, which is why it is passed in rather than looked up.
   */
  hint?: ReactNode;
  children: ReactNode;
}) {
  const reading = SETTINGS_PANELS.find((p) => p.key === panel)!;
  return (
    <div className="min-w-0">
      {/* THE HEADING IS THERE FOR A SCREEN READER ONLY. The chosen tab, one line above, is the
          same word, and a small "Providers" over a larger "Market data" read as a caption. */}
      <h2 className="sr-only">{reading.label}</h2>
      <p className="mb-10 max-w-[62ch] text-base text-pretty text-muted-foreground">
        {reading.blurb}{hint && <> <span className="tnum">{hint}</span></>}
      </p>
      <div className="flex flex-col gap-10 sm:gap-16">{children}</div>
    </div>
  );
}
