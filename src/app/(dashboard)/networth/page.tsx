import { NetWorth } from "@/views/NetWorth";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getNetWorth, getNetWorthExtras } from "@/services/net-worth";

export const dynamic = "force-dynamic";

export default async function NetWorthPage() {
  const ctx = sessionContext(await currentScope());
  /* ---------------------------------------------------------------------------
     EQUITY REACHES THIS PAGE, AND IT IS NOT IN THE TOTAL.

     NAMED RATHER THAN COUNTED, and both halves are deliberate. Counting it is
     ruled out permanently by khipu-private#46 and by the professional practice it follows:
     unvested awards are contingent on service and are excluded from personal
     balance sheets and from mortgage underwriting alike, and a VSOP is not equity
     in law at all — it is a contractual right to a cash payment if an exit
     happens. Adding a figure resting on a price nobody can verify to one made of
     bank balances produces a single number whose halves cannot be told apart, and
     it is the half that grows fastest.

     But saying NOTHING was the other failure. "What the assets are" listed cash,
     investments and property and stopped, so a reader reasonably concluded there
     was nothing else — silence read as completeness, which is the same defect as
     a coverage stamp that cannot tell "no news" from "not checked".

     ONLY THE TOTAL CROSSES, not the rows. This page needs one figure and a
     sentence; the section itself is where the grants, the schedules and the
     caveats live. (`getNetWorthExtras` shapes it.)
  --------------------------------------------------------------------------- */
  const [{ data }, { baselineLiving, equity }] = await Promise.all([
    getNetWorth(ctx, undefined), getNetWorthExtras(ctx, undefined),
  ]);

  return <NetWorth data={data} baselineLiving={baselineLiving} equity={equity} />;
}
