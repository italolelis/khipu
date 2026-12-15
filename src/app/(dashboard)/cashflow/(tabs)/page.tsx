import { Cashflow } from "@/views/Cashflow";
import { currentScope } from "@/lib/auth/current";
import { getCashflow } from "@/services/cashflow";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   ONE MONTH, FROM THE DATABASE, CHOSEN BY THE URL.

   This page used to receive all 57 months and pick one in the browser. It
   rendered 1.8 kB of figures out of 81.2 kB of payload — ninety per cent of the
   read model, for months nobody was looking at, growing by twelve a year.

   It is the same shape as the transactions bug and NOT the same severity, which
   is worth being precise about: no month was unreachable and the picker was
   instant. This is waste rather than wrongness. It still has to go, because a
   period is a MONTH and months accrue with time — the exact test in AGENTS.md
   for what a page may not hold all of.

   THE MONTH IS NOW A QUERY PARAMETER, which is the part that is an improvement
   rather than a trade. It was `useState` in a client component, so a month was
   not a link, did not survive a reload, and the back button walked out of the
   page instead of back to March. Same rule the transactions filter follows.
--------------------------------------------------------------------------- */

export default async function CashflowPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const scope = await currentScope();
  const raw = (await searchParams).month;
  const asked = Array.isArray(raw) ? raw[0] : raw;
  /* VALIDATED AND CLAMPED IN THE OPERATION (`services/cashflow.ts`), which the
     API reaches too: a hand-edited or stale `?month=` lands on a real month
     rather than on a convincing empty page.

   AND WITH NO MONTH AT ALL IT OPENS ON THE LAST CLOSED ONE (ADR-0038), not the newest: on the
   third of the month the newest is three days of spending, read as a month. */
  const c = await getCashflow(sessionContext(scope), { month: asked, reading: "month" });

  return (
    <Cashflow
      data={c.data}
      months={c.months}
      period={c.period}
      /* The tree, not the month's lines, is what says a Category has children —
         a line carries a name and an optional id and nothing about shape. The
         whole list, unfiltered: a Subcategory whose parent had been filtered
         out would be drawn as though it were top level. */
      categories={c.categories}
      /* THE MONTH RUNNING, AS ONE LINE. With no `?month=` the page opens on the last CLOSED
         month (`pickMonth`), and this is how the month in progress stays one click away. */
      pace={c.pace}
      /* WHAT "NOT CLOSED YET" IS MEASURED AGAINST on the picker: the same `closedThrough` the
         page chose its month by, not the rollup's `coverage`, which is partial on every
         month a reader imports. */
      closedThrough={c.closedThrough}
      ownNameSpending={c.ownNameSpending}
    />
  );
}
