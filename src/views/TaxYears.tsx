import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Dt } from "@/components/ui/date-text";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Section } from "@/components/ui/section";
import { Progress } from "@/components/tax/parts";
import { TONE_TEXT } from "@/components/ui/tone";
import { cn } from "@/lib/utils";
import type { TaxYearRow, TaxYearState, TaxYears } from "@/services/tax";

/* ---------------------------------------------------------------------------
   The Tax section's landing (#46): one row per Tax year, newest first, each
   opening that year's pack. The year being prepared leads, as the figure.

   THE FIGURE IS A YEAR, NOT AN AMOUNT. A Tax pack never totals to the tax owed
   (ADR-0036), so the one thing this page can lead with honestly is which year
   is being worked on and how far along it is. With no year to prepare the hero
   is withheld with the open year's own reason, which names what to do: set a
   residence, or wait for a country's forms.

   A YEAR WITH NO PACK IS STILL A ROW AND STILL A LINK. Its page is where an
   ended year's residence is recorded, which is the only thing that can give it
   a pack; dimming it says there is nothing to type in, not that it is closed.
--------------------------------------------------------------------------- */

const STATE: Record<TaxYearState, string> = {
  OPEN: "Open, provisional",
  PREPARING: "Preparing",
  FILED: "Filed",
  /* Three ways to have no pack, in words that say which (US63): the first is the
     reader's step to take, the second a year Khipu does not prepare, the third
     Khipu's own gap. */
  NO_RESIDENCE: "Residence not recorded",
  CHANGED_RESIDENCE: "Moved country, not prepared",
  NO_FORMS: "No forms for this country",
};

const CONTRIBUTING = "https://github.com/italolelis/khipu/blob/main/CONTRIBUTING.md#declaring-a-countrys-tax-forms";

function YearRow({ y }: { y: TaxYearRow }) {
  /* A year with no pack carries why; one with a pack carries none. */
  const quiet = y.why !== null;
  return (
    <li>
      <Link href={`/tax/${y.year}`} className={cn("flex items-center gap-4 rounded-lg px-2 py-3 hover:bg-surface-2", quiet && "text-muted-foreground")}>
        <span className="w-14 shrink-0 font-display text-[22px] leading-none">{y.year}</span>
        <span className="min-w-0 flex-1">
          <Badge variant={y.state === "PREPARING" ? "default" : quiet ? "outline" : "secondary"} className="text-[10.5px]">
            {STATE[y.state]}
          </Badge>
          <span className="mt-1 block text-[12px] text-muted-foreground">
            {y.reason ?? (y.filedOn ? <>{y.country?.name} · filed <Dt iso={y.filedOn} /></> : y.country?.name)}
            {/* US61: a filed year whose figures moved says so here, where the reader looks for a year to correct. */}
            {!!y.changedSinceFiling && (
              <span className={TONE_TEXT.warn}> · {y.changedSinceFiling} {y.changedSinceFiling === 1 ? "line" : "lines"} changed since filing</span>
            )}
          </span>
        </span>
        {!quiet && (
          <span className="hidden items-center gap-3 sm:flex">
            <span className="font-mono text-[12px] text-muted-foreground">{y.entered}/{y.total}</span>
            <Progress done={y.entered} total={y.total} className="w-24" />
          </span>
        )}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
    </li>
  );
}

export function TaxYearsView({ years }: { years: TaxYears }) {
  const leading = years.years.find((y) => y.year === years.leading);
  const open = years.years.find((y) => y.year === years.openYear);
  const why = open?.why ?? null;
  /* "ALL FILED" IS THE FIGURE WHEN NOTHING IS LEFT TO PREPARE: every ended year that
     has a pack is Filed. It is only said when there is a Filed year to say it of. */
  const allFiled = !leading && years.years.some((y) => y.state === "FILED");

  return (
    <Page
      hero={leading
        ? <Hero label="Tax" value={leading.year}
          note={<span className="font-mono text-[12px]">being prepared · {leading.entered} of {leading.total} lines entered</span>} />
        : allFiled
          ? <Hero label="Tax" value="All filed"
            note={<span className="font-mono text-[12px]">{years.years.filter((y) => y.state === "FILED").length} years filed</span>} />
          : <Hero label="Tax" withheld={open?.reason ?? "No Tax year has a pack yet"} />}
      notices={!leading && why === "NO_RESIDENCE" ? (
        <Callout>
          Set your country of residence in <Link href="/settings/financial-profile" className="underline">Settings</Link>, and
          this year&apos;s forms appear here.
        </Callout>
      ) : !leading && why === "NO_FORMS" ? (
        <Callout>
          A country&apos;s forms are a file of declarations: <a href={CONTRIBUTING} className="underline">how to add them</a>.
        </Callout>
      ) : undefined}
    >
      <Section
        title="Tax years"
        description="Each year's official forms, line by line, with the figure to type in. Khipu never states the tax owed."
      >
        <ul className="-mx-2 flex flex-col">
          {years.years.map((y) => <YearRow key={y.year} y={y} />)}
        </ul>
      </Section>
    </Page>
  );
}
