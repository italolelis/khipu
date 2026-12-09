import Link from "next/link";
import { AlertCircle, ArrowLeft } from "lucide-react";
import { Dt } from "@/components/ui/date-text";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Section } from "@/components/ui/section";
import { TONE_TEXT } from "@/components/ui/tone";
import { Progress } from "@/components/tax/parts";
import { FilingControl } from "@/components/tax/FilingControl";
import { ResidenceForm } from "@/components/tax/ResidenceForm";
import type { TaxPack, TaxYearState } from "@/services/tax";

/* ---------------------------------------------------------------------------
   One Tax year's Overview (#46): the forms of its pack as an index, each with
   how many of its lines are entered and how many need the reader.

   THE FIGURE IS LINES ENTERED, the one number a filing session moves. A count of
   nothing is 0 and printed as 0: a pack whose forms are declared and whose lines
   are not yet written says "0 of 0" and then says why, rather than a dash.

   A YEAR WITH NO PACK WITHHOLDS ITS HERO WITH THE SERVICE'S REASON, the same
   sentence the API and the MCP tool give, and offers the one thing that can
   change it: an ended year's residence is recorded here; the open year's is the
   profile's, so it points at Settings.
--------------------------------------------------------------------------- */

export const TAX_STATE: Record<TaxYearState, string> = {
  OPEN: "open, provisional",
  PREPARING: "preparing",
  FILED: "filed",
  NO_RESIDENCE: "residence not recorded",
  CHANGED_RESIDENCE: "moved country, not prepared",
  NO_FORMS: "no forms for this country",
};

const CONTRIBUTING = "https://github.com/italolelis/khipu/blob/main/CONTRIBUTING.md#declaring-a-countrys-tax-forms";

function AllYears() {
  return (
    <Link href="/tax" className="flex items-center gap-1.5 self-start text-[12.5px] text-muted-foreground hover:text-foreground">
      <ArrowLeft className="size-3.5" aria-hidden />
      All years
    </Link>
  );
}

export function TaxYear({ pack }: { pack: TaxPack }) {
  if (pack.kind === "NONE") {
    const ended = !pack.provisional;
    return (
      <Page
        hero={<Hero label={`Tax year ${pack.year}`} withheld={pack.reason} />}
        notices={!ended && pack.why === "NO_RESIDENCE" ? (
          <Callout>
            Set your country of residence in <Link href="/settings/financial-profile" className="underline">Settings</Link>.
          </Callout>
        ) : pack.why === "NO_FORMS" ? (
          <Callout>
            A country&apos;s forms are a file of declarations: <a href={CONTRIBUTING} className="underline">how to add them</a>.
          </Callout>
        ) : undefined}
      >
        {ended && (
          <Section title={`Residence in ${pack.year}`}
            description="Khipu prepares a year under the country you were resident in that year, never under today's.">
            <ResidenceForm year={pack.year} choices={pack.residenceChoices}
              current={pack.residence.country} moved={pack.residence.changedResidence} />
          </Section>
        )}
        <AllYears />
      </Page>
    );
  }

  return (
    <Page
      hero={<Hero label={`Tax year ${pack.year}`}
        value={<>{pack.entered} <span className="text-muted-foreground">of {pack.total}</span></>}
        note={<span className="font-mono text-[12px]">
          lines entered · {pack.ready} with a figure · {pack.country.name} · {TAX_STATE[pack.state]}
        </span>} />}
      notices={<>
        {pack.total === 0 && (
          <Callout>No line on these forms is prepared yet. Each arrives with the rule that works it out.</Callout>
        )}
        {pack.provisional && pack.total > 0 && (
          <Callout>{pack.year} has not ended, so any figure here may still move.</Callout>
        )}
        {/* CHANGED SINCE FILED IS A NOTICE ON THE OVERVIEW, not only a mark on a line:
            a late correction is something to tell the tax office, and the reader
            should not have to open every form to learn there is one. */}
        {pack.filing && pack.filing.changed > 0 && (
          <Callout variant="warn">
            {pack.filing.changed} line{pack.filing.changed === 1 ? "" : "s"} changed since you filed on <Dt iso={pack.filing.filedOn} />.
            Each is marked on its form.
            {pack.filing.removed.length > 0 && (
              <> No longer on the forms: {pack.filing.removed.map((r) => r.plain).join(", ")}.</>
            )}
          </Callout>
        )}
      </>}
    >
      <Section title="Forms" description="Each form's lines, with the figure to type in. Never the tax owed.">
        <div className="grid gap-3 sm:grid-cols-2">
          {pack.forms.map((f) => (
            <Link key={f.ref} href={`/tax/${pack.year}/${f.reading}?form=${encodeURIComponent(f.ref)}`}
              className="flex flex-col gap-3 rounded-2xl bg-card p-4 ring-1 ring-border transition-shadow hover:ring-foreground/25">
              <span className="flex items-start justify-between gap-3">
                <span>
                  <span className="block text-[15px] font-semibold">{f.name}</span>
                  <span className="block text-[12.5px] text-muted-foreground">{f.subject ? `${f.plain}, ${f.subject.name}` : f.plain}</span>
                </span>
                <span className="font-mono text-[12px] text-muted-foreground">{f.entered}/{f.lines.length}</span>
              </span>
              <Progress done={f.entered} total={f.lines.length} />
              {f.needsReader > 0 && (
                <span className="flex items-center gap-1.5 text-[12.5px]">
                  <AlertCircle className={`size-3.5 ${TONE_TEXT.warn}`} aria-hidden />
                  {f.needsReader} line{f.needsReader === 1 ? "" : "s"} need{f.needsReader === 1 ? "s" : ""} you
                </span>
              )}
            </Link>
          ))}
        </div>
      </Section>
      {!pack.provisional && pack.residence.source === "RECORDED" && (
        <Section title={`Residence in ${pack.year}`} collapsible defaultOpen={false}
          summary={`Recorded as ${pack.country.name}.`}>
          <ResidenceForm year={pack.year} choices={pack.residenceChoices}
            current={pack.residence.country} moved={pack.residence.changedResidence} />
        </Section>
      )}
      <Section title="Filing"
        description={pack.filing
          ? <>Filed on <Dt iso={pack.filing.filedOn} />. Khipu keeps those figures and shows any line that moves afterwards.</>
          : "Mark the pack filed to keep its figures, so a later correction shows as changed since filed."}>
        <FilingControl year={pack.year} filed={pack.filing !== null} canFile={!pack.provisional} />
      </Section>
      <AllYears />
    </Page>
  );
}
