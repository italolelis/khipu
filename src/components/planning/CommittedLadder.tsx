import { Money } from "@/components/ui/money";
import { Section } from "@/components/ui/section";
import { COMMITMENT_SCOPES, type Ladder } from "@/lib/planning/ladder";

/* ---------------------------------------------------------------------------
   THE LADDER (#118): which scopes "committed" adds up, and what each one is.

   Three pages said "already committed" and meant three different sets, so this is where the
   sets sit side by side. It is a list of rungs and a total, not a chart: five numbers a reader
   checks with a finger, and a bar for each would only invite comparing a €40 rung against a
   €9,000 one by length.

   EVERY AMOUNT IS READ FROM `commitmentLadder`, which is addition over the same list the month
   card is drawn from. Nothing here is typed in, estimated or asked of a model, so the rungs sum
   to the total because the total is the rungs.

   THE TOTAL IS PRINTED HERE AND NOWHERE ELSE ON THE TAB. The hero carries a typical month and
   the card beside this one the shape of the months; a twelve-month total in all three was the
   same figure three times, which is what #106 left behind.

   A SCOPE WITH NOTHING IN IT HAS NO ROW. A row reading zero would say "checked, and free".
--------------------------------------------------------------------------- */

export function CommittedLadder({
  ladder, months, currency,
}: {
  ladder: Ladder;
  /** How many months the total covers, so it can say so. */
  months: number;
  currency: string;
}) {
  if (!ladder.rungs.length) return null;
  return (
    <Section
      title={`What the next ${months} months add up to`}
      description="Each row is one kind of commitment. The Overview and Subscriptions show the first row alone, each naming it; this is where it sits beside the others."
    >
      <ol className="flex flex-col">
        {ladder.rungs.map((r) => (
          <li
            key={r.scope}
            data-rung={r.scope}
            className="flex items-baseline gap-3 border-b border-border/50 py-2.5"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">{COMMITMENT_SCOPES[r.scope].rung}</span>
              <span className="block text-[11.5px] text-muted-foreground">
                {COMMITMENT_SCOPES[r.scope].detail} · {r.things} {r.things === 1 ? "commitment" : "commitments"}
              </span>
            </span>
            <span className="shrink-0 text-[13px] tnum"><Money n={r.total} currency={currency} /></span>
          </li>
        ))}
        <li data-rung="total" className="flex items-baseline gap-3 pt-3">
          <span className="min-w-0 flex-1 text-[13px] font-semibold">
            {ladder.rungs.length === 1 ? "Committed in all" : "Committed in all, the rows added"}
          </span>
          <span className="shrink-0 text-[15px] font-semibold tnum"><Money n={ladder.total} currency={currency} /></span>
        </li>
      </ol>
    </Section>
  );
}
