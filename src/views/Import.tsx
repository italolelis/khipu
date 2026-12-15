"use client";

import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { ImportFile, type FileSource } from "@/components/import/ImportFile";
import { ImportHistory } from "@/components/import/ImportHistory";
import type { ImportReading } from "@/lib/imports";
import { Dt } from "@/components/ui/date-text";
import { splitMoment } from "@/lib/format";

/* ---------------------------------------------------------------------------
   How money gets into this app, as a place.

   IT WAS THE THIRD LEVEL OF A CONFIGURATION PAGE. Five of the seven Sources
   arrive as a Statement the reader exported themselves and only one Connection
   works reliably, so upload is the primary way anything gets in here — and it
   sat behind Settings → Sources → scroll, while "Sync every connected source"
   was one click from anywhere in the app bar. Those are the same intent and one
   of them was hidden.

   THE FIGURE IS STATEMENTS IMPORTED, and on a first run it is `0` with "none
   yet". Zero is the honest mark and a dash would be a lie: nothing here is
   unknown, the answer is none — the argument `views/NoData.tsx` makes at
   length. Why it counts Statements rather than transactions added is in
   `lib/imports.ts`, where the counting happens.

   TWO READINGS, ONE ROUTE, AND NO RAIL. The upload and the record of what
   previous uploads did are two `Section`s on one page rather than two
   addresses, which is what makes "a reader who has just accepted a Statement
   can see what happened without navigating" literally true. It is also what the
   frame requires: a rail with one entry is furniture, and this route would earn
   at most one.

   THE ORDER IS THE ARGUMENT. Bring data in, then look at what came in. The
   history is second even though it is the longer reading, because a reader
   arrives here to import and only sometimes to audit.
--------------------------------------------------------------------------- */

export function Import({ reading, sources }: {
  reading: ImportReading;
  /** The file-based Sources, which are the only ones that take a Statement. */
  sources: FileSource[];
}) {

  return (
    <Page
      hero={
        <Hero
          label="Statements imported"
          value={String(reading.statements)}
          /* THE NOTE IS ABOUT THE SAME SET AS THE FIGURE — the newest Statement,
             not the newest run of any kind. A count of one thing dated by another
             is the trap `Hero`'s own delta prop was written to close. */
          provenance
          note={reading.lastStatement ? <>last on <Dt iso={splitMoment(reading.lastStatement).day} /></> : "none yet"}
        />
      }
      stats={
        /* THE COUNT THE RAIL USED TO CARRY. Activity's hint in the settings rail
           was "12 · 3 to check", and the number worth clicking for was the second
           one. The panel is gone; the figure it advertised is a tile, so a stored
           warning is still visible without opening the table it lives in. */
        <Stat
          label="Worth checking"
          value={String(reading.needChecking)}
          note={reading.needChecking
            ? "warnings in the history below"
            : "no run has raised one"}
          tone={reading.needChecking ? "warn" : "default"}
        />
      }
    >
      <Section title="Import a statement">
        <ImportFile sources={sources} />
      </Section>

      <ImportHistory runs={reading.runs} />
    </Page>
  );
}
