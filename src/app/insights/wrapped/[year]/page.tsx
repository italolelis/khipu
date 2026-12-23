import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentScope } from "@/lib/auth/current";
import { OperationNotFound, sessionContext } from "@/services/operation";
import { getProfile } from "@/services/profile";
import { getWrapped, NotWrapped, type WrappedSnapshot } from "@/services/wrapped";
import { PreWrap, WrappedStory } from "@/views/Wrapped";

export const metadata: Metadata = { title: "Wrapped · Khipu" };
export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   /insights/wrapped/{year}: Khipu Wrapped, full screen (#152, proposal § 10).

   OUTSIDE `(dashboard)` ON PURPOSE, like `/tax/{year}/print`: a story fills the
   screen, and the frame's rail and bar would sit on top of it. The URL stays
   under `/insights`, the one surface for observation (ADR-0006), and the route is
   still behind the sign-in, since the proxy only lets the named public paths
   through.

   THREE ANSWERS, ALL FROM `getWrapped`. A year that is not open yet (before the
   Wrapped cutoff, before 2026, or not a year at all) is a 404, exactly as `GET
   /wrapped/{year}` answers. An open year the reader has not wrapped shows the
   Wrap button. A wrapped year plays its story from the frozen snapshot.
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
    if (e instanceof NotWrapped) return <PreWrap year={year} />;
    if (e instanceof OperationNotFound) notFound();
    throw e;
  }
  const { preferences } = await getProfile(ctx, undefined);
  return <WrappedStory snapshot={snapshot} privacy={preferences.privacyMode} />;
}
