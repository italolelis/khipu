import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentScope } from "@/lib/auth/current";
import { OperationNotFound, sessionContext } from "@/services/operation";
import { getProfile } from "@/services/profile";
import { getWrapped, getWrapReadiness, NotWrapped, type WrappedSnapshot } from "@/services/wrapped";
import { PreWrap, WrappedStory } from "@/views/Wrapped";

export const metadata: Metadata = { title: "Wrapped · Khipu" };
export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   /account/wrapped/{year}: Khipu Wrapped, full screen (#152, proposal § 10).

   OUTSIDE `(dashboard)` ON PURPOSE, like `/tax/{year}/print`: a story fills the
   screen, and the frame's rail and bar would sit on top of it. It was under
   `/insights` until Insights left core (#172); the list of years is Account's
   Wrapped tab, and `/insights/wrapped/**` redirects here (`MOVED_ROUTES`). Still
   behind the sign-in, since the proxy only lets the named public paths through.

   THREE ANSWERS, ALL FROM `getWrapped`. A year that is not open yet (before the
   Wrapped cutoff, before 2026, or not a year at all) is a 404, exactly as `GET
   /wrapped/{year}` answers. An open year the reader has not wrapped shows each
   Source's freshness (`getWrapReadiness`) and the Wrap button. A wrapped year
   plays its story from the frozen snapshot.
--------------------------------------------------------------------------- */

export default async function WrappedPage({ params }: { params: Promise<{ year: string }> }) {
  const { year: raw } = await params;
  if (!/^\d{4}$/.test(raw)) notFound();
  const year = Number(raw);
  const ctx = sessionContext(await currentScope());
  let snapshot: WrappedSnapshot;
  try {
    snapshot = await getWrapped(ctx, { year });
  } catch (e) {
    if (e instanceof NotWrapped) {
      /* #153: each Source and how fresh it is, before the reader presses Wrap. */
      const { today, sources } = await getWrapReadiness(ctx, { year });
      return <PreWrap year={year} today={today} sources={sources} />;
    }
    if (e instanceof OperationNotFound) notFound();
    throw e;
  }
  const { preferences } = await getProfile(ctx, undefined);
  return <WrappedStory snapshot={snapshot} privacy={preferences.privacyMode} />;
}
