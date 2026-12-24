import { Money } from "@/components/ui/money";
import { TONE_VAR } from "@/components/ui/tone";

/* ---------------------------------------------------------------------------
   Budgeted, against what comes in (khipu-private#422).

   ONE LINE AND ONE BAR, and the line carries both figures because the bar is
   approximate and the figures are what the reader checks. Past the income the
   bar is full and in the negative tone and the line says by how much, as the
   per-row bars on this screen do.

   WITHHELD WHEN THERE IS NO INCOME, with the reason, rather than a bar against
   zero: every plan would be infinitely over it. No bar is drawn then, and a
   test asserts it.

   THE INCOME IS NAMED FOR WHERE IT CAME FROM. It read "typical monthly income"
   whatever the source, beside a table whose "Typical month" is a trimmed mean of
   spending and a button offering 12-month averages: three "typical"s, and this one
   was usually the take-home pay the reader typed into Your situation, not anything
   measured. A stated figure says so; only an inferred one is "typical".
--------------------------------------------------------------------------- */
export function PlannedBar({
  planned, income, currency, source = "observed",
}: {
  planned: number;
  income: number | null;
  currency: string;
  /** "profile" is the take-home pay the reader stated; "observed" is inferred from their accounts. */
  source?: "profile" | "observed";
}) {
  if (income == null || income <= 0) {
    return (
      <p className="text-[12.5px] text-muted-foreground">
        Planned against typical monthly income: withheld, no take-home pay on file.
      </p>
    );
  }
  const over = planned - income;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[12.5px]">
        Planned <span className="tnum font-medium"><Money n={planned} currency={currency} /></span> of{" "}
        <span className="tnum"><Money n={income} currency={currency} /></span>{" "}
        {source === "profile" ? "take-home pay" : "typical monthly income, inferred from your accounts"}
        {over > 0 && <> — <span className="tnum"><Money n={over} currency={currency} /></span> more than comes in</>}
      </p>
      <div
        data-planned-bar aria-hidden
        className="h-1.5 w-full overflow-hidden rounded-full bg-border"
      >
        <div
          /* A SCALE, NOT A WIDTH: the per-row bars are the only `width:` styles
             on this page, and a test reads "no width" as "no row bar". */
          className="h-full origin-left rounded-full"
          style={{ transform: `scaleX(${Math.min(1, planned / income)})`, background: over > 0 ? TONE_VAR.neg : TONE_VAR.pos }}
        />
      </div>
    </div>
  );
}
