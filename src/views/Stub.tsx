import { Badge } from "@/components/ui/badge";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Section } from "@/components/ui/section";

/* ---------------------------------------------------------------------------
   A view whose schema exists but whose UI does not.

   IT USED TO BE A BARE CARD, which made Goals, Insurance and Property the only
   three tabs that opened with a box instead of a figure — a fourth page shape
   on top of the three the built screens had already diverged into. An unbuilt
   page is still a page, so it takes the same contract: a figure, then a section.

   THE FIGURE IS THE RECORD COUNT, and it is the honest one. It is what the
   reader can check today — "seven of these are already in your file" — rather
   than a zero dressed up as a total. Where the count is zero it says so in
   words, because a €0 hero on a page that computes nothing is a number the app
   cannot defend.
--------------------------------------------------------------------------- */

export function Stub({
  title, blurb, consumes, present,
}: { title: string; blurb: string; consumes: string[]; present: number }) {
  return (
    <Page
      hero={
        <Hero
          label={title}
          /* A COUNT OF NOTHING IS ZERO, AND THE APP KNOWS IT. This printed a dash,
             which is the mark for a figure that cannot be computed — and the whole
             point of that mark is that it is not a zero. Here the two were confused
             in the other direction: nothing is unknown, the answer is none, and "0"
             is the true statement. The third outcome this audit can reach, after a
             reason rendered and an argument recorded: a dash that was never
             withholding anything. */
          value={present.toLocaleString()}
          note={present > 0
            ? `record${present === 1 ? "" : "s"} already in your file, waiting for this view`
            : "Nothing recorded yet"}
        >
          <Badge variant="secondary">Not built yet</Badge>
        </Hero>
      }
    >
      <Section title={`What ${title} will do`} description={blurb}>
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          Reads from{" "}
          {consumes.map((c, i) => (
            <span key={c}>
              <code className="rounded bg-surface-2 px-1.5 py-0.5 text-[11.5px]">{c}</code>
              {i < consumes.length - 1 ? ", " : ""}
            </span>
          ))}
          . The schema already accepts these, so nothing needs to change in your data when this
          view lands.
        </p>
      </Section>
    </Page>
  );
}
