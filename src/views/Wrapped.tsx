import { PrivacyProvider } from "@/components/ui/money";
import { Player } from "@/components/wrapped/Player";
import { PreWrap as PreWrapScreen } from "@/components/wrapped/PreWrap";
import { designVersionFor } from "@/lib/wrapped/designs";
import type { WrappedSnapshot } from "@/services/wrapped";
import { cardsFor, designFor } from "@/wrapped/designs";
/* --- #160 --- */
import { SHARE_ALLOW_LIST } from "@/lib/wrapped/facts";
import { shareInputs } from "@/lib/wrapped/share";
/* --- end #160 --- */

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

/**
 * The screen before a year is wrapped, framed in the colours of the design the year
 * will be wrapped under. Chosen here, on the server, so the client screen imports no
 * design: the registry would carry every card of every year into its bundle.
 */
export function PreWrap(props: Omit<Parameters<typeof PreWrapScreen>[0], "stage">) {
  const design = designFor(designVersionFor(props.year));
  if (!design) throw new Error(`Wrapped ${props.year} has no design in this Khipu.`);
  return <PreWrapScreen {...props} stage={design.stage} />;
}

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
  /* --- #160 --- */
  /* The sheet offers what this year HAS: an item whose figure is withheld, or whose
     card is absent, would tick nothing onto the image, so it is not listed. */
  const has = shareInputs(snapshot, SHARE_ALLOW_LIST.map((s) => s.fact)).facts;
  const share = design.share ? {
    year: snapshot.year,
    items: Object.entries(design.share.items)
      .filter(([fact]) => has[fact] !== undefined)
      .map(([fact, label]) => ({ fact, label, ticked: SHARE_ALLOW_LIST.find((s) => s.fact === fact)?.ticked ?? false })),
  } : undefined;
  /* --- end #160 --- */
  const story = (
    <main data-privacy={privacy ? "" : undefined}>
      <h1 className="sr-only">{label}</h1>
      <Player cards={cards} label={label} closeHref="/insights" designCss={design.css} designVersion={design.version} stage={design.stage} share={share} />
    </main>
  );
  /* Only when on: an outer provider (a render test's) is not overridden with "off". */
  return privacy ? <PrivacyProvider value>{story}</PrivacyProvider> : story;
}
