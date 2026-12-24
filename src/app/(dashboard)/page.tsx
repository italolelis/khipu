import { LegacyHashRedirect } from "@/components/LegacyHashRedirect";
import { Overview } from "@/views/Overview";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getMoneyFlow, getOnboarding, getOverview } from "@/services/overview";
import { getWrappedYears } from "@/services/wrapped";


// Reads SQLite on every request — this is a local single-user tool, so there
// is nothing to cache and stale data would be worse than a millisecond of work.
export const dynamic = "force-dynamic";

export default async function OverviewPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const ctx = sessionContext(await currentScope());
  /* ONE READ NOW, NOT TWO. This used to await `computeOverview` and
     `getCachedAdvice` together, because the second recomputes the overview to
     decide whether its cached figures have gone stale and both had to ride one
     memoised promise. The advice moved to `/insights`, so this page no longer
     asks for it — and the page that does pairs it with `computeSignals` the
     same way. `lib/cache.ts` still memoises the promise; there is simply one
     caller here. */
  const query = await searchParams;
  /* THE WINDOW THE PAGE OPENS ON, read beside the overview from the same request
     (its baseline and rollup are memoised, so this is a slice, not a second read).
     Every other window is asked for when it is picked. */
  /* THE WRAPPED NOTICE (#161) rides the same batch: a settings key and a list of years. */
  const [data, flow, wrapped] = await Promise.all([
    getOverview(ctx), getMoneyFlow(ctx, { query }), getWrappedYears(ctx, undefined),
  ]);
  return (
    <>
      <LegacyHashRedirect />
      {/* KEYED ON THE QUERY so a navigation to another window — the sidebar's
          plain "/" from "?period=3m" — mounts a fresh view. The timeframe is held
          in state after mount and written with `replaceState`, which does not
          navigate; without the key a real navigation would keep the old choice. */}
      <Overview
        key={JSON.stringify(query)}
        data={data}
        onboarding={(await getOnboarding(ctx))}
        flow={flow}
        wrappedNotice={wrapped.notice}
      />
    </>
  );
}
