"use client";

import { Callout } from "@/components/ui/section";
import { Dt } from "@/components/ui/date-text";
import { Money } from "@/components/ui/money";
import { addMonths } from "@/lib/holding-period";
import { CYCLES } from "@/lib/subscriptions/cadence";
import type { Subscription } from "@/lib/subscriptions";

/* ---------------------------------------------------------------------------
   What an opened commitment says it rests on: the charges, the price history and
   what the notice period allows.

   ITS OWN COMPONENT so it can be rendered in a test. Whether a row is open is a
   `useState` in the view, and a server render only ever sees it shut, which is
   how raw ISO dates survived in here (#35).
--------------------------------------------------------------------------- */

export function CommitmentDetail({ s, todayIso }: { s: Subscription; todayIso: string }) {
  const spec = CYCLES[s.cycle];
  const rose = s.observed?.priceRose;

  return (
    <>
      {/* THE EVIDENCE, on the row that makes a claim. */}
      {s.observed ? (
        <div className="grid gap-2 rounded-lg bg-surface-2 px-3.5 py-2.5 text-[12px] sm:grid-cols-2">
          <span>
            <span className="text-muted-foreground">Charges attached </span>
            <span className="tnum font-medium">{s.observed.charges}</span>
            <span className="text-muted-foreground">
              {" "}· <Dt iso={s.observed.first} /> to <Dt iso={s.observed.last} />
            </span>
          </span>
          <span>
            <span className="text-muted-foreground">Paid in total </span>
            <span className="tnum font-medium">
              <Money n={s.observed.lifetimePaid} currency={s.currency} />
            </span>
          </span>
          {s.committedUntil && (
            <span>
              <span className="text-muted-foreground">Committed until </span>
              <span className="font-medium"><Dt iso={s.committedUntil} /></span>
            </span>
          )}
          {s.decision && (
            <span>
              <span className="text-muted-foreground">Missing the deadline costs </span>
              <span className="tnum font-medium">
                <Money n={s.decision.costOfMissing} currency={s.currency} />
              </span>
            </span>
          )}
        </div>
      ) : (
        <Callout>
          No charges are attached to this yet, so its amount and dates are the ones
          you typed rather than anything observed. Once a matching charge is
          imported it will attach itself, and the figures will come from the bank.
        </Callout>
      )}

      {/* The price history, as steps. */}
      {s.observed && rose && (
        <div className="rounded-lg bg-surface-2 px-3.5 py-2.5 text-[12px]">
          <span className="text-muted-foreground">Price history </span>
          <span className="tnum">
            <Money n={rose.from} currency={s.currency} decimals /> →{" "}
            <Money n={rose.to} currency={s.currency} decimals />
          </span>
          <span className="text-muted-foreground"> on <Dt iso={rose.on} /> · </span>
          <span className="tnum">
            <Money n={(rose.to - rose.from) * spec.perYear} currency={s.currency} /> a year more
          </span>
        </div>
      )}

      {s.decision && s.decision.lockInMonths <= 1 && s.noticeDays > 0 && s.status !== "ended" && (
        <Callout>
          {s.minTermMonths && s.startedOn && addMonths(s.startedOn, s.minTermMonths) < todayIso
            ? <>The minimum term ended on <Dt iso={addMonths(s.startedOn, s.minTermMonths)} />, so this now rolls on. </>
            : null}
          You can end it at any billing date with {s.noticeDays}{" "}days&rsquo; notice, so
          there is no deadline to miss — leaving a month later costs one month.
        </Callout>
      )}

      {s.decision && s.decision.lockInMonths > 1
        && !s.decision.nextStoppable && s.status !== "ended" && (
        <Callout variant="warn">
          The charge on <Dt iso={s.decision.nextRenewal} /> can no longer be stopped — its
          notice period has already closed. The first renewal you can still prevent
          is <Dt iso={s.decision.renewsOn} />, and notice for it is due by <Dt iso={s.decision.decideBy} />.
        </Callout>
      )}
    </>
  );
}
