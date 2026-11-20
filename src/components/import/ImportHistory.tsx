"use client";
import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import { formatMoment, splitMoment } from "@/lib/format";
import { DataTable } from "@/components/ui/data-table";
import { WithAmounts } from "@/components/ui/money";
import { Section } from "@/components/ui/section";
import { TONE_TEXT } from "@/components/ui/tone";
import type { ImportWarning } from "@/lib/sources/warnings";

/* ---------------------------------------------------------------------------
   The record of what an import did, beside the upload that produced it.

   IT LIVED UNDER SETTINGS AND THE ACT AND ITS RECORD WERE TWO DESTINATIONS. A
   reader checking a suspicious import had to leave the screen they imported on
   and find a configuration panel called Activity — and since warnings became
   durable this is the only place the app admits that anything looked wrong.

   THE SHAPE IS DECLARED HERE RATHER THAN IMPORTED FROM `lib/imports.ts`. The
   props are what this table needs, not what the read model happens to hold, so a
   column added to `imports` for another reason does not arrive here — and the
   component stays renderable from a literal, which is how its own tests arrange
   a warning worth checking beside a routine one. The reading satisfies this
   structurally and the compiler checks that at the call site.
--------------------------------------------------------------------------- */

export type ImportRow = {
  id: number; ranAt: number; source: string; sourceLabel?: string; fileName: string | null;
  rowsInserted: number | null; periodFrom: string | null; periodTo: string | null;
  note: string | null;
  /**
   * What the adapter complained about, graded — see `lib/sources/warnings.ts`.
   *
   * Rows imported before the column existed carry an empty list, and that is
   * honest: those runs said something and it was not kept.
   */
  warnings: ImportWarning[];
};

export function ImportHistory({ runs }: { runs: ImportRow[] }) {
  const dateFormat = useDateFormat();
  // A string for the aria labels; the cell draws the day through `Dt`, which the page contract requires.
  const when = (t: number) => `${formatMoment(t, dateFormat, true)} UTC`;

  return (
    <Section
      /* THE NAME IS THE GLOSSARY'S. `GLOSSARY.md § How data gets in` settles
         Import as reading a Statement into Transactions, so the record of those
         is the import history and needs no other word — and two plain words cost
         less of the route's budget than four descriptive ones. */
      title="Import history"
      description="The most recent runs, and what each warned about at the time. A warning here is the first place a file that parsed cleanly and still landed the wrong figures will admit to it."
    >
      {runs.length === 0 ? (
        /* ITS OWN WORDS, NOT A GENERIC EMPTY. "Nothing imported yet." is true and
           says nothing a reader could act on; this names the act that fills it and
           what it will then be good for, which is the whole reason the record
           moved next to the upload that produces it. */
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          No statement has been imported yet. Import one above and this becomes the record
          of what it added, and of anything it warned about.
        </p>
      ) : (
        <DataTable
          rows={runs}
          rowKey={(r) => String(r.id)}
          /* TEN, DOWN FROM FIFTEEN, BECAUSE THE TABLE NO LONGER OWNS THE PAGE. It
             was the whole of a settings panel and is now the second reading under
             an upload, and a route's length is the sum of its readings — the
             `DEFAULT_PAGE_SIZE` lever from `AGENTS.md` rather than splitting one
             record of imports into two. */
          pageSize={10}
          initialSort={{ key: "ran", dir: "desc" }}
          searchPlaceholder="Filter by source or warning…"
          /* EVERY WARNING STAYS READABLE, not only the ones worth acting on.
             The cell prints the checks in full because those are the reason
             this column exists; the routine ones are real records too, and a
             disclosure is how they stay reachable without crowding out the
             sentence somebody needs to see. */
          expand={{
            label: (r) => r.warnings.length
              ? `Warnings from the ${r.source} import of ${when(r.ranAt)}`
              : `The ${r.source} import of ${when(r.ranAt)} raised no warnings`,
            render: (r) => r.warnings.length === 0 ? (
              <p className="text-[11.5px] text-muted-foreground">
                This import raised no warnings.
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {r.warnings.map((w) => (
                  <li
                    key={w.text}
                    className={`text-[11.5px] leading-relaxed ${
                      w.grade === "check" ? TONE_TEXT.warn : "text-muted-foreground"}`}
                  >
                    <WithAmounts text={w.text} />
                  </li>
                ))}
              </ul>
            ),
          }}
          columns={[
            {
              key: "ran", header: "When", sort: (r) => r.ranAt,
              render: (r) => (
                <span className="tnum whitespace-nowrap text-muted-foreground">
                  <Dt iso={splitMoment(r.ranAt).day} /> {splitMoment(r.ranAt).time} UTC
                </span>
              ),
            },
            {
              key: "source", header: "Source",
              sort: (r) => r.sourceLabel ?? r.source,
              search: (r) => `${r.sourceLabel ?? ""} ${r.source} ${r.fileName ?? ""}`,
              render: (r) => (
                <div>
                  {/* THE NAME, NOT THE ID. "trading212" and "traderepublic" are
                      keys; `importReading` attaches the name from the registry,
                      the same arrangement as the sync feed. */}
                  <div className="font-medium">{r.sourceLabel ?? r.source}</div>
                  {r.fileName && <div className="text-[10.5px] text-muted-foreground">{r.fileName}</div>}
                </div>
              ),
            },
            {
              key: "rows", header: "New rows", align: "right", sort: (r) => r.rowsInserted ?? 0,
              render: (r) => r.rowsInserted ?? 0,
              total: (rs) => rs.reduce((n, r) => n + (r.rowsInserted ?? 0), 0).toLocaleString(),
            },
            {
              /* NOT `secondary`, AND NOT BEHIND THE CHEVRON. Hiding this below
                 `sm` or requiring a click would reproduce the original defect at
                 a slower speed: the text exists, and nobody meets it. */
              key: "warnings", header: "Warnings",
              sort: (r) => r.warnings.filter((w) => w.grade === "check").length,
              search: (r) => r.warnings.map((w) => w.text).join(" "),
              render: (r) => {
                const checks = r.warnings.filter((w) => w.grade === "check");
                if (checks.length === 0) {
                  return (
                    <span className="text-[11px] text-muted-foreground">
                      {r.warnings.length === 0 ? "None" : `${r.warnings.length} routine`}
                    </span>
                  );
                }
                return (
                  <div className="flex flex-col gap-1">
                    {checks.map((w) => (
                      <span key={w.text} className={`text-[11px] leading-relaxed ${TONE_TEXT.warn}`}>
                        <WithAmounts text={w.text} />
                      </span>
                    ))}
                  </div>
                );
              },
            },
            {
              key: "period", header: "Covering", secondary: true,
              render: (r) => r.periodFrom
                /* Through `Dt`, and kept on one line. It printed the raw ISO
                   strings and wrapped into a column of three lines per row. */
                ? <span className="tnum whitespace-nowrap text-muted-foreground">
                    <Dt iso={r.periodFrom} /> → <Dt iso={r.periodTo} />
                  </span>
                : <span className="text-muted-foreground">—</span>,
            },
            {
              key: "note", header: "", secondary: true,
              render: (r) => <span className="text-[11px] text-muted-foreground">{r.note && <WithAmounts text={r.note} />}</span>,
            },
          ]}
        />
      )}
    </Section>
  );
}
