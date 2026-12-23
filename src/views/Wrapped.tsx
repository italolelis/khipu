import { PrivacyProvider } from "@/components/ui/money";
import { Player } from "@/components/wrapped/Player";
import { PreWrap } from "@/components/wrapped/PreWrap";
import type { WrappedSnapshot } from "@/services/wrapped";
import { cardsFor, designFor } from "@/wrapped/designs";

/* ---------------------------------------------------------------------------
   /insights/wrapped/{year}: a year's story, or the screen before it is wrapped.

   FULL SCREEN, OUTSIDE THE FRAME. The route sits beside `(dashboard)` rather than
   in it, so there is no sidebar or app bar, and it is on `FRAMELESS_ROUTES` with
   its reason (`lib/page-contract.ts`). It leads with no `Page` hero: a story is
   its own figure, one card at a time.

   THE SNAPSHOT NAMES ITS DESIGN. A year is drawn by the design it was wrapped
   under, so a 2026 story opened in 2028 still looks like 2026. A snapshot naming
   a design this Khipu does not carry is a bug worth an error, not a blank story.

   PRIVACY MODE HOLDS HERE TOO. The frame is what sets it on every other screen,
   and this route has no frame, so the page reads the reader's setting and the
   view applies it the frame's way: `data-privacy` on the root, the provider
   around the cards, every amount a `<Money>` marker that masks. There is no
   toggle on the story; a masked amount reveals on hover or focus as it does
   everywhere.
--------------------------------------------------------------------------- */

export { PreWrap };

export function WrappedStory({ snapshot, privacy = false }: { snapshot: WrappedSnapshot; privacy?: boolean }) {
  const design = designFor(snapshot.designVersion);
  if (!design) throw new Error(`Wrapped ${snapshot.year} names design ${snapshot.designVersion}, which this Khipu does not carry.`);
  const cards = cardsFor(design, {
    year: snapshot.year, facts: snapshot.facts, syncFailures: snapshot.syncFailures,
    /* --- #158 --- */
    benchmarks: snapshot.benchmarks,
    /* --- end #158 --- */
  });
  const label = `Your ${snapshot.year}, wrapped`;
  const story = (
    <main data-privacy={privacy ? "" : undefined}>
      <h1 className="sr-only">{label}</h1>
      <Player cards={cards} label={label} closeHref="/insights" designCss={design.css} designVersion={design.version} />
    </main>
  );
  /* Only when on: an outer provider (a render test's) is not overridden with "off". */
  return privacy ? <PrivacyProvider value>{story}</PrivacyProvider> : story;
}
