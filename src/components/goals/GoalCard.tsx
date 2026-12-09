"use client";

import { Fragment, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { PaceLine } from "@/components/goals/PaceLine";
import { ReachLine } from "@/components/goals/ReachLine";
import { GoalDialog, type FundableAccount } from "@/components/goals/GoalDialog";
import { callAction } from "@/lib/call-action";
import { removeGoal } from "@/app/goals/actions";
import { Money } from "@/components/ui/money";
import { TONE_TEXT } from "@/components/ui/tone";
import { cn } from "@/lib/utils";
import type { GoalReading } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   One Goal, and what is behind it.

   THE BAR IS DRAWN ONLY WHEN THERE IS A FIGURE TO DRAW. A progress bar at zero
   is a picture of a measurement — it says the app looked and found the goal
   empty — and drawing one for a Goal with no Funding source would restate, in a
   shape harder to argue with, exactly the claim the withheld figure exists to
   avoid making.

   AND IT IS NOT CAPPED AT THE TARGET. A Goal with more behind it than it needs
   says so: clamping the number would turn "you have overshot by a third" into
   "you are done", which is a worse answer for anyone deciding where the next
   contribution should go.

   WHETHER IT IS REACHABLE IS THE SET'S VERDICT, not this card's. Three Goals each
   affordable alone can be jointly impossible, so `plan.reach` judged this one
   against the others and the emergency fund, and `ReachLine` only prints it.
--------------------------------------------------------------------------- */

export function GoalCard({ goal, currency, fundable, onDone }: {
  goal: GoalReading;
  currency: string;
  fundable: FundableAccount[];
  onDone: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);

  const remove = async () => {
    setPending(true);
    const r = await callAction(() => removeGoal(goal.id));
    setPending(false);
    setConfirming(false);
    onDone(r.kind === "done" && r.value.ok ? r.value.message : "Could not remove that goal.");
  };

  const share = goal.progress === null || goal.target <= 0
    ? null
    : (goal.progress / goal.target) * 100;

  return (
    <div id={`goal-${goal.id}`} className="flex scroll-mt-20 flex-col gap-3 rounded-xl bg-surface-2 px-4 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex flex-col gap-0.5">
          <span className="text-[13.5px] font-medium">{goal.name}</span>
          <span className="text-[11.5px] text-muted-foreground">
            {goal.targetDate
              ? <>by <Dt iso={goal.targetDate} /></>
              : "no target date"}
            {goal.fundedBy.length > 0
              && <> · from {goal.fundedBy.map((a) => a.name).join(", ")}</>}
          </span>
        </div>

        <div className="flex items-center gap-3">
          {goal.progress === null
            ? <span className="text-[12.5px] text-muted-foreground">
                — of <Money n={goal.target} currency={currency} />
              </span>
            : <span className="text-[13.5px] tabular-nums">
                <strong><Money n={goal.progress} currency={currency} /></strong>
                <span className="text-muted-foreground"> of <Money n={goal.target} currency={currency} /></span>
              </span>}
          <Button
            size="icon-sm" variant="ghost" aria-label={`Edit ${goal.name}`}
            onClick={() => setEditing(true)}
          ><Pencil /></Button>
          <Button
            size="icon-sm" variant="ghost" aria-label={`Remove ${goal.name}`}
            onClick={() => setConfirming(true)}
          ><Trash2 /></Button>
        </div>
      </div>

      {share !== null && (
        <div className="flex items-center gap-3">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
            <div
              className={cn(
                "h-full rounded-full",
                share >= 100 ? "bg-[var(--pos)]" : "bg-[var(--chart-1)]",
              )}
              style={{ width: `${Math.min(share, 100)}%` }}
            />
          </div>
          <span className="text-[11.5px] tabular-nums text-muted-foreground">
            {share.toFixed(0)}%
          </span>
        </div>
      )}

      {/* WHAT IT STILL NEEDS, AND WHAT THAT COSTS A MONTH — the two figures the
          page exists to produce. Both are withheld rather than zeroed wherever
          they cannot be computed, so this row shows a reason where a lesser
          version would show a confident "€0 a month". */}
      {"amount" in goal.remaining && (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[11.5px]">
          {!goal.met && (
            <span className="text-muted-foreground">
              <strong className="font-medium text-foreground">
                <Money n={goal.remaining.amount} currency={currency} />
              </strong>{" "}
              still to go
            </span>
          )}
          {"perMonth" in goal.funding
            ? <span className="text-muted-foreground">
                <strong className="font-medium text-foreground">
                  {/* CENTS, DELIBERATELY. `money` rounds to whole units by
                      default, which turns 6,000 over thirty years — €16.67 a
                      month — into "€17", and anything under fifty cents into
                      "€0 a month". A goal that needs something reported as
                      needing nothing is the confident zero this whole feature
                      is built to refuse. */}
                  <Money n={goal.funding.perMonth} currency={currency} decimals />
                </strong>{" "}
                a month over {goal.funding.months}{" "}
                {goal.funding.months === 1 ? "month" : "months"}
              </span>
            /* THE REASON IN THE WORDS THE READING PRODUCED, including for a met
               goal. This branch used to hardcode "Target reached." while the
               reading produced its own sentence that nothing could render —
               two strings to keep in step, and the one on screen was the one
               no test could see. */
            : <span className={
                goal.overdue ? TONE_TEXT.warn : goal.met ? TONE_TEXT.pos : "text-muted-foreground"
              }>
                {goal.funding.withheld}
              </span>}
        </div>
      )}

      {/* PACE, BESIDE WHAT IS REQUIRED: intention above, behaviour here. */}
      <PaceLine pace={goal.pace} currency={currency} />

      {/* REACHABLE IS THE SET'S VERDICT, printed here. `allocate` judged this Goal
          against every other one and the emergency fund; the card only shows it. */}
      <ReachLine reach={goal.reach} currency={currency} />

      {/* THE REASON, IN THE WORDS THE READING PRODUCED. Restating it here would
          make two sentences that have to be kept in step, and the one on screen
          would be the one nothing tests. */}
      {goal.withheld && (
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">{goal.withheld}</p>
      )}

      {/* Named on the thing that holds it, as well as on the total it is missing
          from — the glossary's rule for Unconvertible, both halves. */}
      {goal.unconvertible.length > 0 && (
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          Not included:{" "}
          {goal.unconvertible.map((a, i) => (
            <Fragment key={`${a.name}-${a.currency}-${i}`}>
              {i > 0 && ", "}{a.name} (<Money n={a.balance} currency={a.currency} />)
            </Fragment>
          ))}
          {" "}— no exchange rate available.
        </p>
      )}

      {/* Only beside a figure: a withheld Goal's reason above already names them. */}
      {goal.progress !== null && goal.unknownBalance.length > 0 && (
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          Not included: {goal.unknownBalance.join(", ")} — no balance is known.
        </p>
      )}

      {confirming && (
        <div className="flex flex-wrap items-center gap-2.5 border-t border-border pt-3">
          <span className="text-[12.5px]">
            Remove {goal.name}? The accounts funding it are not touched.
          </span>
          <Button size="sm" variant="destructive" onClick={remove} disabled={pending}>
            {pending ? "Removing…" : "Remove"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
        </div>
      )}

      {editing && (
        <GoalDialog
          existing={goal}
          fundable={fundable}
          currency={currency}
          onClose={() => setEditing(false)}
          onSaved={onDone}
        />
      )}
    </div>
  );
}
