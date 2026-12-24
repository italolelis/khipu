/* ---------------------------------------------------------------------------
   WHICH DESIGN DRAWS A WRAPPED YEAR (#152, ADR-0042 § 5).

   Each released year's design lives in its own folder under `src/wrapped/designs/`
   and is never edited after release. The snapshot stores the version it was wrapped
   under, so a 2026 story keeps looking like 2026 after 2027 ships. This list is the
   names of the folders, kept here rather than read off the disk so the Service (which
   must not import React) can choose one; the story's page maps a name to its folder.
   A year with no folder of its own is drawn by the newest design released before it.
--------------------------------------------------------------------------- */

/** Every released design, oldest first. A new year's folder adds its name here. */
export const DESIGN_VERSIONS = ["2026"] as const;

export type DesignVersion = (typeof DESIGN_VERSIONS)[number];

export function designVersionFor(year: number): DesignVersion {
  const fit = DESIGN_VERSIONS.filter((v) => Number(v) <= year);
  return fit.at(-1) ?? DESIGN_VERSIONS[0];
}
