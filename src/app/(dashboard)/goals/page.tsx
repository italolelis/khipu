import { redirectLegacyTab } from "@/components/chrome/legacy-tab-redirect";
import { Goals } from "@/views/Goals";
import { currentScope } from "@/lib/auth/current";
import { getGoals } from "@/services/goals";
import { getGoalSuggestionsPanel } from "@/services/goal-suggestions";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   PROGRESS IS COMPUTED ON THE SERVER, in the Operation, and the view receives a
   reading rather than the raw rows. Two reasons, and the second is the one that
   would bite later: conversion needs the FX table, which has no business being
   serialised into a client component; and a view that did its own arithmetic
   would be a second definition of what a Goal is worth, sitting next to the one
   the AI snapshot already uses — and, since khipu-private#252, the one the API returns.

   THIS IS THE GOALS TAB ALONE (ADR-0030). Retirement is `/goals/retirement` and
   reads its own data; nothing about pensions is computed to draw this one.
--------------------------------------------------------------------------- */

export default async function GoalsPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  /* AN OLD `?view=retirement` LINK BELONGS ON ITS ROUTE, before any read. */
  redirectLegacyTab("goals", await searchParams);

  const ctx = sessionContext(await currentScope());
  const [{ plan, currency, fundable }, suggestions] = await Promise.all([
    getGoals(ctx, undefined), getGoalSuggestionsPanel(ctx, undefined),
  ]);
  return <Goals plan={plan} currency={currency} fundable={fundable} suggestions={suggestions} />;
}
