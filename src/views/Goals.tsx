"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { ReachNotice, ReachStat } from "@/components/goals/ReachNotice";
import { GoalCard } from "@/components/goals/GoalCard";
import { SuggestGoals } from "@/components/goals/SuggestGoals";
import type { GoalSuggestionsPanel } from "@/services/goal-suggestions";
import { GoalDialog, type FundableAccount } from "@/components/goals/GoalDialog";
import { NoData } from "@/views/NoData";
import { Money } from "@/components/ui/money";
import { useRefresh } from "@/lib/use-refresh";
import type { GoalPlan } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   Every Goal, behind the one figure the page exists to answer.

   THE HERO IS WHAT IS ACTUALLY SET ASIDE, and it is a sum of balances rather
   than of anything recorded — which is only safe because an account funds at
   most one Goal. Two Goals pointing at one savings account would each report
   its whole balance and this total would count that money twice; the database
   refuses the second link, so the sum here is honest by construction rather
   than by care.

   WHETHER THE SET IS JOINTLY REACHABLE is stated here, against one surplus: three
   Goals each affordable alone can be jointly impossible, a claim about the whole
   set rather than any card. `plan.reach` names the Goal that breaks first by id,
   and this page looks its name up — the verdict is never a sentence to parse.

   A GOAL THAT CANNOT STATE ITS PROGRESS IS NOT SHOWN AS ZERO, anywhere on this
   page — not in its own card, and not by being quietly folded into the total at
   nothing. It is named under the figure it is missing from, which is the
   treatment the glossary gives Unconvertible and which net worth already
   applies to accounts, properties and loans.
--------------------------------------------------------------------------- */

/* THE GOALS TAB (ADR-0030). Retirement is the section's other tab, its own route
   and its own view (`Retirement.tsx`), so nothing here picks a reading and the
   route's page reads only goals. The `data-reading` marker (`display: contents`,
   no part in layout) stays so the browser suite can tell which tab mounted
   without matching on copy. */
export function Goals(props: Parameters<typeof GoalsReading>[0]) {
  return (
    <div data-reading="goals" className="contents">
      <GoalsReading plan={props.plan} currency={props.currency} fundable={props.fundable} suggestions={props.suggestions} />
    </div>
  );
}

function GoalsReading({ plan, currency, fundable, suggestions }: {
  plan: GoalPlan;
  /** The Assist's read; absent where a caller has none to show, and then no Assist is drawn. */
  suggestions?: GoalSuggestionsPanel;
  currency: string;
  /** Accounts that may fund a Goal and are not already funding another. */
  fundable: FundableAccount[];
}) {
  const [adding, setAdding] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const refresh = useRefresh();

  const done = (message: string) => { setFlash(message); refresh(); };
  const assist = suggestions
    ? <SuggestGoals panel={suggestions} existingNames={plan.goals.map((g) => g.name)} onDone={done} />
    : undefined;

  if (!plan.goals.length) {
    return (
      <NoData label="Goals" unit="goals" assist={assist}>
        <p>
          A goal is a target amount, a date, and the accounts it is saved in. Its progress
          is read from those accounts, so there is no figure to keep up to date — move money
          in and the goal moves with it.
        </p>
        <p>
          Retirement is this section's other tab: the pensions you hold and what each is worth today.
        </p>
        <div className="pt-1">
          <Button size="sm" onClick={() => setAdding(true)}><Plus /> Add a goal</Button>
        </div>
        {adding && (
          <GoalDialog
            existing={null} fundable={fundable} currency={currency}
            onClose={() => setAdding(false)} onSaved={done}
          />
        )}
      </NoData>
    );
  }

  const measurable = plan.goals.filter((g) => g.progress !== null);

  /* NOT A ZERO WHEN NOTHING COULD BE MEASURED. With every Goal withheld, the sum
     of nothing is 0 and the headline would read "Set aside €0" — a measurement,
     and the same confident lie the cards below are careful not to tell. `Hero`
     carries the withheld union for exactly this, and the type refuses an empty
     reason. */
  const heroFigure = measurable.length
    ? { value: <Money n={plan.totalProgress} currency={currency} />,
        note: <>
          toward <Money n={plan.totalTarget} currency={currency} /> across {plan.goals.length}{" "}
          {plan.goals.length === 1 ? "goal" : "goals"}
        </> }
    : { withheld: plan.goals.length === 1
        ? "the only goal recorded has no funding source with a known balance, so there is nothing to read a total from"
        : "no goal has a funding source with a known balance, so there is nothing to read a total from" };

  return (
    <Page
      assist={assist}
      hero={
        <Hero label="Set aside" {...heroFigure}>
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus /> Add a goal
          </Button>
        </Hero>
      }
      /* NAMED ON THE TOTAL IT IS MISSING FROM. A goal with no funding source, or
         one whose accounts have no exchange rate, contributes nothing here — and
         a total that quietly left something out is as wrong as one that counted
         it at par. */
      notices={<>
        <ReachNotice plan={plan} currency={currency} />
        {plan.excluded.length > 0 && (
        <Callout
          variant="warn"
          title={<>
            {plan.excluded.length === 1 ? "One goal is" : `${plan.excluded.length} goals are`}{" "}
            not in this figure
          </>}
        >
          <ul className="flex flex-col gap-1.5">
            {plan.excluded.map((e) => (
              <li key={e.id}><strong>{e.name}</strong> — {e.reason}</li>
            ))}
          </ul>
        </Callout>
        )}
      </>}
      stats={<>
        <Stat label="Goals" value={String(plan.goals.length)} />
        {measurable.length === plan.goals.length
          ? <Stat
              label="Measurable"
              value={String(measurable.length)}
              note="every goal has a funding source"
              tone="pos"
            />
          : <Stat
              label="Measurable"
              value={`${measurable.length} of ${plan.goals.length}`}
              note="the rest have no funding source with a known balance"
              tone="warn"
            />}
        <ReachStat reach={plan.reach} />
      </>}
    >
      {flash && <Callout variant="info">{flash}</Callout>}

      {adding && (
        <GoalDialog
          existing={null} fundable={fundable} currency={currency}
          onClose={() => setAdding(false)} onSaved={done}
        />
      )}

      <Section
        title="What you are saving toward"
        description="Progress is read from each goal's accounts — nothing here is typed in."
      >
        <div className="flex flex-col gap-3">
          {plan.goals.map((g) => (
            <GoalCard
              key={g.id} goal={g} currency={currency} fundable={fundable} onDone={done}
            />
          ))}
        </div>
      </Section>
    </Page>
  );
}
