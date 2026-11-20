/* ---------------------------------------------------------------------------
   What a section looks like while its data is being read.

   THE POINT IS THAT THE NAV DOES NOT GO. This lives inside the dashboard
   layout, so a navigation swaps only the content: the app bar stays put, the
   page does not flash white, and the wait happens in the shape the content will
   fill.

   IT IS NOT A PROGRESS BAR AND NOT A SPINNER. A spinner in the middle of an
   empty page says "something is happening somewhere"; blocks where the tiles and
   the chart are about to be say "this is the page, the numbers are coming". The
   second is also honest about how much is coming.

   Deliberately generic rather than per-section. A skeleton that matched each
   layout exactly would be nine more things to keep in step with nine screens,
   and it would be wrong the first time any of them changed.
--------------------------------------------------------------------------- */

function Block({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-xl bg-surface-2 ${className}`} />;
}

export default function Loading() {
  return (
    <div className="flex flex-col gap-7" aria-busy aria-label="Loading">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <Block key={i} className="h-[86px]" />)}
      </div>
      <Block className="h-[220px]" />
      <Block className="h-[320px]" />
    </div>
  );
}
