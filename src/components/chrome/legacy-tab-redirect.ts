import { permanentRedirect } from "next/navigation";
import { SUB_NAVS, legacyTabTarget } from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   The server half of the legacy `?view=` redirect for a tabbed section.

   A tab's page calls this FIRST, before any read: an old bookmark needs no data,
   and it is a permanent redirect so the reader's bookmark is rewritten. The hash
   half cannot live here — a fragment never reaches the server — and is done in
   the browser by `SectionTabs`.

   `on` IS THE RECORD a dynamic section's reading belongs to (`/property/12`); a
   static section omits it and the redirect is built on the section's own path.

   IN `components/chrome/` AND NOT IN THE PAGE because an adapter may not import
   `@/lib/navigation` directly (`import-graph.test.ts`), and the guard is right
   that a page has no business reading the map of the app: it names a SECTION and
   this resolves it. A page added tomorrow for another section is one line.
--------------------------------------------------------------------------- */

export function redirectLegacyTab(
  section: string, search: Record<string, string | string[] | undefined>, on?: string,
): void {
  const nav = SUB_NAVS.find((n) => n.section === section);
  if (!nav) return;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(search)) {
    for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) params.append(k, one);
  }
  const moved = legacyTabTarget(nav, params, undefined, on);
  if (moved) permanentRedirect(moved);
}
