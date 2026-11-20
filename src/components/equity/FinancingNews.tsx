"use client";

import { useState, useTransition } from "react";
import { Assist } from "@/components/ui/assist";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/section";
import { Dt } from "@/components/ui/date-text";
import { TONE_TEXT } from "@/components/ui/tone";
import { Money } from "@/components/ui/money";
import { checkNews, setNewsWatch } from "@/app/equity/actions";
import { useRefresh } from "@/lib/use-refresh";
import { NEWS_DISCLOSURE, type FinancingEvent, type NewsState } from "@/lib/equity-news";

/* ---------------------------------------------------------------------------
   What happened to the company, and never what it did to the share count.

   THE FEATURE IS THE EVENT AND ITS DATE. A round dated after the price on file is
   enough to tell a reader their own figure is out of date, and that is all this
   claims. It computes no dilution, because an article stating a valuation does not
   contain a fully-diluted share count — and that count is the denominator the
   payout rests on, so a derived one would be the least checkable number in the app.
   The schema the model answers has nowhere to put one; see `equity-news.ts`.

   IT IS AN `Assist`, WHICH IS NOT A STYLING CHOICE. AGENTS.md: "AI is `Assist`,
   once per page, below the numbers, and it must state what pressing it does to
   your data before you press it." The first version of this file was a `Section`
   with two loose buttons — precisely the fifth shape docs/concepts/design.md records the app
   having grown and then deleted, and it would have put a network control above
   the record's own figures with no model badge on the answer.

   `promise` CARRIES BOTH HOPS. Every other assist in this app promises what does
   NOT happen to local data. This one has to promise something harder: that a name
   goes to OpenRouter and onward to a search backend OpenRouter picks. Describing
   that as "we search the web" would describe the second hop as though it were the
   first, and this app has spent a great many comments earning the right to be
   exact about what leaves the machine.

   AND SILENCE IS NEVER LEFT TO MEAN "CLEAR". Three states, drawn differently:
   never looked, looked and found nothing, and found something. The middle one is
   the reason `checkedAt` exists as a column.
--------------------------------------------------------------------------- */

export function FinancingNews({ employerId, employer, news, priceOn, connected, onUse }: {
  employerId: number;
  employer: string;
  news: NewsState;
  /** The date on the price this news would call stale, if there is one. */
  priceOn: string | null;
  /** Whether a model is configured at all. `Assist` degrades on this. */
  connected: boolean;
  /**
   * Offer a stated valuation to the price form, filled in and unsaved.
   *
   * khipu-private#52's Suggested term, applied here: the value arrives with the sentence and
   * the URL beside it, and reaches the database only if the reader submits the
   * form. This component never writes a price.
   */
  onUse: (v: { valuation: number; currency: string; on: string }) => void;
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const refresh = useRefresh();

  const run = (fn: () => Promise<{ ok: boolean; message?: string; model?: string }>) =>
    start(async () => {
      const r = await fn();
      setMessage(r.ok ? null : r.message ?? "That did not work.");
      if (r.ok && r.model) setModel(r.model);
      refresh();
    });

  return (
    <Assist
      title={`Financing news — ${employer}`}
      connected={connected}
      promise={
        `Sends only the company's name. ${NEWS_DISCLOSURE} `
        + "It reports the event and its date, never a dilution or a share count, and "
        + "changes no figure on this page."
      }
      /* WHO ANSWERED, which `Assist` treats as non-optional provenance and which
         this needs more than most: the answer is a claim about the outside world
         made by a model that searched for it. */
      badges={model && <Badge variant="outline">{model}</Badge>}
      action={news.watching
        ? {
          label: pending ? "Checking…" : news.checkedAt ? "Check again" : "Check now",
          onClick: () => run(() => checkNews(employerId)),
          pending,
        }
        : undefined}
    >
      {message && <Callout variant="warn">{message}</Callout>}

      {!news.watching ? (
        /* THE PROMISE IS ALREADY ABOVE THIS, in the slot `Assist` requires. What
           is left here is the act of agreeing to it — and there is no `action`
           until they have, so the control that sends a name cannot be pressed by
           somebody who has not read what it sends. */
        <div>
          <Button
            size="sm" variant="secondary" disabled={pending}
            onClick={() => run(() => setNewsWatch(employerId, true))}
          >
            Turn this on for {employer}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {!news.checkedAt ? (
            <p className="text-[12.5px] text-muted-foreground">
              On, and nothing has been sent yet.
            </p>
          ) : !news.events.length ? (
            /* LOOKED AND FOUND NOTHING, SAID OUT LOUD. An empty body here would be
               indistinguishable from one nobody has run, and the quiet reading of
               it is "all clear" — the one thing this must not imply by accident. */
            <p className="text-[12.5px] text-muted-foreground">
              Nothing found for {employer} when this last ran, on <Dt iso={news.checkedAt} />.
              That is what the search returned, not a guarantee that nothing happened.
            </p>
          ) : (
            <>
              <p className="text-[12px] text-muted-foreground">
                Last checked <Dt iso={news.checkedAt} />. Reported by a search, not
                verified — open the article and judge it.
              </p>
              {news.events.map((e) => (
                <Article key={e.id} event={e} priceOn={priceOn} onUse={onUse} />
              ))}
            </>
          )}
          <div>
            <Button
              size="sm" variant="ghost" disabled={pending}
              onClick={() => run(() => setNewsWatch(employerId, false))}
            >
              Turn off for {employer}
            </Button>
          </div>
        </div>
      )}
    </Assist>
  );
}

function Article({ event, priceOn, onUse }: {
  event: FinancingEvent;
  priceOn: string | null;
  onUse: (v: { valuation: number; currency: string; on: string }) => void;
}) {
  const after = priceOn !== null && event.on > priceOn;
  return (
    <div className="rounded-md border border-border p-3 flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{event.event}</span>
        <span className="text-[12px] text-muted-foreground"><Dt iso={event.on} /></span>
      </div>

      {/* THE SENTENCE IT CAME FROM, as a Suggested term carries one. A claim with
          its evidence beside it is one a reader can dismiss; a claim without is
          one they have to take on trust from a model. */}
      <p className="text-[12.5px] text-muted-foreground" data-verbatim>“{event.source}”</p>

      {/* A VALUATION THE ARTICLE STATED, AND NOT A PRICE PER SHARE. It is half of
          one: the reader supplies the fully-diluted count, exactly as they do when
          typing a valuation in by hand.

          THE CURRENCY IS NEVER DEFAULTED. An earlier version wrote
          `event.valuationCurrency ?? "EUR"`, which contradicted the module that
          produced the row — `newsFrom` drops a figure with no currency precisely
          so none reaches here — and would have printed a euro sign over a dollar
          number. "Currency travels with every price" is a non-negotiable in
          AGENTS.md, and a fallback is the shape of breaking it. */}
      {event.valuation !== null && event.valuationCurrency !== null && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[12.5px]">
          <span>Stated valuation <Money n={event.valuation} currency={event.valuationCurrency} />.</span>
          <span className="text-muted-foreground">
            It needs a fully-diluted share count to become a price, and the article
            does not have one.
          </span>
          {/* OFFERED, NOT APPLIED. It opens the price form filled in — the
              sentence above is the citation, the link is the source, and nothing
              is written until the reader submits. */}
          <Button
            size="xs" variant="ghost"
            onClick={() => onUse({
              valuation: event.valuation!,
              currency: event.valuationCurrency!,
              /* DATED THE ANNOUNCEMENT, not today. A valuation is a fact about the
                 day it was stated, and the whole point of this feature is that a
                 price carrying the wrong date stops looking stale when it is. */
              on: event.on,
            })}
          >
            Use it
          </Button>
        </div>
      )}

      <div className="flex items-center gap-3 text-[12px]">
        <a
          href={event.url} target="_blank" rel="noreferrer noopener"
          className="text-muted-foreground hover:underline"
        >
          Read it
        </a>
        {/* THE MEANING, NOT A COLOUR. An invented `--warn-fg` was here first and
            resolved to nothing, which is exactly the failure `tone.ts` opens by
            describing — the warn tone is `--chart-4` and only that file knows it. */}
        {after && <span className={TONE_TEXT.warn}>after the price you have on file</span>}
      </div>
    </div>
  );
}
