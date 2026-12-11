"use client";
import { Fragment, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, CalendarClock, Ban, Pencil, Plus, Radar, RefreshCw, Scissors, TrendingUp,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout, Empty, ExpandableRow, Section } from "@/components/ui/section";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { CommitmentTimeline, type TimelineMonth, type TimelinePin } from "@/components/charts/CommitmentTimeline";
import { COMMITMENT_SCOPES } from "@/lib/planning/ladder";
import { CancelDialog } from "@/components/subscriptions/CancelDialog";
import { DetectedProposals } from "@/components/subscriptions/DetectedProposals";
import { Logo } from "@/components/ui/logo";
import { brandDomain } from "@/lib/subscriptions/brands";
import { SubscriptionDialog } from "@/components/subscriptions/SubscriptionDialog";
import { TermsLookup } from "@/components/subscriptions/TermsLookup";
import {
  confirmTerms, endSubscription, rematch, removeSubscription, reviveSubscription, saveKind,
} from "@/app/subscriptions/actions";
import { CYCLES } from "@/lib/subscriptions/cadence";
import { addMonths } from "@/lib/holding-period";
import { KIND_LABEL, isPrimaryKind } from "@/lib/subscriptions/kinds";
import { cliffPins } from "@/lib/subscriptions/pins";
import type { Insight } from "@/lib/subscriptions/insights";
import type { Subscription } from "@/lib/subscriptions";
import type { CurrencyOption } from "@/lib/money/currency";
import { Money, WithAmounts } from "@/components/ui/money";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";
import { Dt } from "@/components/ui/date-text";

/* ---------------------------------------------------------------------------
   Recurring commitments.

   THE PAGE IS ORDERED BY WHAT EXPIRES, not by what is largest. A €9 membership
   whose notice period closes on Thursday outranks a €200 lease that will still
   be there next month, because one of them is a decision the reader can still
   make and the other is not. That is the whole reason this section exists rather
   than being a filter on the transactions table.

   Then: WHAT IT COSTS A YEAR. The monthly figure is the one people quote and the
   annual figure is the one that changes behaviour — €14 a month is a rounding
   error and €168 a year is a decision — so the annual total is the hero and the
   monthly is its caption.

   Then the FORWARD TWELVE MONTHS, which is the only chart in the app that looks
   ahead, and the list.

   TOTALS ARE PER CURRENCY, NEVER SUMMED ACROSS THEM. Adding a dollar to a euro
   produces a number that means nothing and looks fine, and this app has already
   shipped that bug once in net worth. Where a reader holds commitments in more
   than one currency each gets its own figure — no conversion happens here, so
   nothing on this page depends on a rate being available.
--------------------------------------------------------------------------- */



const INSIGHT_ICON: Record<string, typeof AlertTriangle> = {
  "trial-ending": CalendarClock,
  "notice-due": CalendarClock,
  "price-rose": TrendingUp,
  stopped: Ban,
  "annual-cheaper": Scissors,
  "terms-unknown": AlertTriangle,
};

const TONE_COLOR: Record<string, string> = {
  neg: "var(--neg)", warn: "var(--chart-4)", default: "var(--muted-foreground)",
};

/** The currency most of a group is in, so a subtotal is never a mixed sum. */
function primaryCurrency(items: Subscription[]): string {
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.currency, (counts.get(i.currency) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "EUR";
}

/** Beyond this a deadline is not news yet; the renewal date already says enough. */
const DEADLINE_VISIBLE_DAYS = 120;

const GROUP_TITLE: Record<string, string> = {
  subscription: "Subscriptions",
  membership: "Memberships",
  insurance: "Insurance",
  other: "Other",
};

export function Subscriptions({
  subscriptions, insights, timeline, timelineLeftOut = 0, timelineCurrency, categories, accounts, currencyOptions,
}: {
  subscriptions: Subscription[];
  insights: Insight[];
  /** The next twelve months of subscriptions, memberships and insurance, from the planning
      outlook's "subscriptions" scope: the figure on the Committed ladder's first rung (#118). */
  timeline: TimelineMonth[];
  /** Commitments in that scope with no exchange rate, so in no month of `timeline`. */
  timelineLeftOut?: number;
  /** What `timeline` is converted into; the page's own largest currency when the caller has none. */
  timelineCurrency?: string;
  /* `parentId` travels through to the dialog's category picker, which names a
     Subcategory after its Parent category. Dropped here, every subscription
     would be offered a flat list while every other surface showed the tree. */
  categories: Array<{ id: string; name: string; bucket: string; parentId?: string | null }>;
  accounts: Array<{ id: string; name: string; institution: string | null }>;
  /** What the dialog's currency picker offers. From `getCurrencyOptions`.
   *  Not `currencies`: that name is taken below, by the per-currency totals. */
  currencyOptions: CurrencyOption[];
}) {
  const [editing, setEditing] = useState<Subscription | null | undefined>(undefined);
  const [cancelling, setCancelling] = useState<Subscription | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  /* YEARLY OR MONTHLY, THE READER'S CHOICE.
   *
   * A genuine tension with good arguments both ways, so it is a control rather
   * than a decision made for everyone. Annual is the figure that changes minds —
   * €14 a month is a rounding error and €168 a year is a decision — and it is
   * why this page led with it. But every comparable app leads MONTHLY:
   * Finanzguru's header is "Ø 1.102 € / Monat", Volders' is "175 € Kosten pro
   * Monat", YNAB's plan screen makes the derived monthly figure the primary and
   * the real amount the caption, and Subby puts a "/m" pill in the header that
   * rebases the whole screen.
   *
   * The pain this solves is documented: Bobby normalises its totals but not its
   * rows, and its reviewers ask for exactly this — "no way to sort by the amount
   * per month, rather than the sticker price … I need to be able to compare them
   * in monthly costs". A €300 yearly policy and a €10 monthly service are not
   * comparable until they share a basis, whichever basis that is. */
  const [basis, setBasis] = useState<"year" | "month">("year");
  const rate = (s: Subscription) => (basis === "year" ? s.perYear : s.perMonth);
  const per = basis === "year" ? "a year" : "a month";

  const [flash, setFlash] = useState<string | null>(null);
  /* Open by default only when there is nothing yet — the one moment scanning is
     the obvious next step. After that it is a button in the header. */
  const [showScan, setShowScan] = useState(false);
  const [busy, setBusy] = useState(false);
  const refresh = useRefresh();

  /* EVERY WRITE GOES THROUGH HERE, and the refresh is why. A server action's
     `revalidatePath` only marks the cache stale — the sections are client-side
     tabs, so no navigation follows and the view keeps the props it was rendered
     with. Two subscriptions were added, the message said so, and the list above
     it still read "0 live". See lib/use-refresh.ts. */
  const announce = (message: string) => { setFlash(message); refresh(); };

  /* SHOW A SAVED ROW BEFORE THE REFRESH ARRIVES.
   *
   * `router.refresh()` re-runs the whole dashboard server tree — portfolio
   * performance, dividends, signals, advice — none of which a new subscription
   * touched, and all of which the reader waits for before their row appears. It
   * did appear, and it took long enough to look broken.
   *
   * So a save hands back the row the SERVER computed and it is merged in here at
   * once. Not an optimistic guess: the derived fields come from the same
   * functions the list uses, so what is shown early cannot disagree with what
   * lands later.
   *
   * Cleared whenever fresh props arrive, which is exactly when the refresh has
   * delivered the same row through the normal path — self-healing, with no
   * reconciliation to get wrong. */
  const [pendingRows, setPendingRows] = useState<Subscription[]>([]);
  useEffect(() => setPendingRows([]), [subscriptions]);

  const savedRow = (message: string, row?: Subscription) => {
    if (row) setPendingRows((prev) => [...prev.filter((p) => p.id !== row.id), row]);
    announce(message);
  };

  const rows = useMemo(() => {
    if (!pendingRows.length) return subscriptions;
    const overrides = new Map(pendingRows.map((r) => [r.id, r]));
    const merged = subscriptions.map((r) => overrides.get(r.id) ?? r);
    const seen = new Set(subscriptions.map((r) => r.id));
    for (const r of pendingRows) if (!seen.has(r.id)) merged.push(r);
    return merged.sort((a, b) => b.perYear - a.perYear);
  }, [subscriptions, pendingRows]);

  const all = rows.filter((s) => s.status === "active" || s.status === "trial");
  /* The tiles describe THIS page. Counting rent into "committed a year" beside a
     list that does not show rent is the same mismatch the section name had. */
  const live = all.filter((s) => isPrimaryKind(s.kind));
  const otherCosts = all.filter((s) => !isPrimaryKind(s.kind));
  const todayIso = new Date().toISOString().slice(0, 10);

  /* GROUPED, WITH A SUBTOTAL PER GROUP.
   *
   * Every comparable German app does this and we did not: Finanzguru groups by
   * billing frequency with a euro subtotal per group, aboalarm by category in
   * collapsible sections, Volders by lifecycle with count and cost tiles. A flat
   * list of twenty-three sorted only by price answers "what is my most expensive
   * thing" and nothing else.
   *
   * Grouped by KIND rather than by frequency, because that is the split the
   * reader already thinks in — and because on a real list insurance was six rows
   * carrying nearly as much money as fourteen subscriptions, which a flat list
   * hid completely. */
  const groups = (["subscription", "membership", "insurance", "other"] as const)
    .map((kind) => ({
      kind,
      items: live.filter((s) => s.kind === kind),
    }))
    .filter((g) => g.items.length)
    .map((g) => ({
      ...g,
      perYear: g.items.filter((s) => s.currency === primaryCurrency(g.items))
        .reduce((n, s) => n + (basis === "year" ? s.perYear : s.perMonth), 0),
      currency: primaryCurrency(g.items),
    }))
    .sort((a, b) => b.perYear - a.perYear);
  const ended = rows.filter((s) => s.status === "ended");
  const ignored = rows.filter((s) => s.status === "ignored");

  /* One total per currency. See the note above — this is the bug that has
     already shipped once in this codebase. */
  const byCurrency = new Map<string, number>();
  for (const s of live) byCurrency.set(s.currency, (byCurrency.get(s.currency) ?? 0) + s.perYear);
  const currencies = [...byCurrency.entries()].sort((a, b) => b[1] - a[1]);
  const primary = currencies[0]?.[0] ?? "EUR";
  // Declared AFTER `primary`, which it reads. Placed above it first, and a
  // const read before its initialiser is a temporal dead zone error that the
  // type checker does not catch across statement order — it crashed the whole
  // page with "Cannot access 'z' before initialization" in the minified build.

  /* `lib/subscriptions/pins.ts` decides which deadlines are cliffs — the overview
     draws the same chart and must pin the same dates. */
  const pins: TimelinePin[] = cliffPins(live, new Date().toISOString().slice(0, 10));

  const urgent = insights.filter((i) => i.daysLeft !== null && i.daysLeft <= 30);
  /* A GAP IN THE DATA IS NOT AN ACTION. "2 commitments with no notice period
     recorded" is worth saying — it is the prompt to look the terms up — but on a
     quiet week it was the only thing in "Worth acting on", so a 193px card sat
     above the list to hold one grey line. It goes below the list instead, where
     it reads as a footnote about the list rather than as the page's headline. */
  const actionable = insights.filter((i) => i.kind !== "terms-unknown");
  const gaps = insights.filter((i) => i.kind === "terms-unknown");

  const act = async (fn: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(true);
    const r = await fn();
    announce(r.message);
    setBusy(false);
  };

  return (
    <Page
      /* ---- the headline ----

         FOUR TILES USED 141 PIXELS TO SAY ONE THING. Measured on a real list,
         the first subscription sat at y=991 in a 900px viewport: you could not
         see a single row of the thing the page is about without scrolling.
         Every comparable app — Finanzguru, Volders, aboalarm — puts the list in
         the first screen. So the tiles went and this became one line.

         IT WAS THEN THE ONLY HEADLINE IN THE APP THAT WAS NOT A `Hero`. Written
         by hand at 26px with no label, while every other screen used 46px with
         one — so the page that opens with a bare number gave the reader no word for
         what the figure counts, and it was visibly a different product from the
         tab beside it. Same figure, same line, now the same component. */
      hero={
        <Hero
          /* THE LABEL NAMES ITS SCOPE (#118), from the one constant the Overview and the ladder read,
              and it was missing memberships: `isPrimaryKind` counts three kinds, not two.

              AND IT IS NOT "COMMITTED TO ..." (#113 review). That wording is the Overview's section
              and the ladder's first rung, which are the calendar sum of what WILL BILL over twelve
              months, converted to the reporting currency. This figure is the list's RUN-RATE: each
              live item at its own billing rhythm, in the one currency that holds most of it (the
              others are named beside it, never added in). Two figures that differ do not share a
              name, and a reader who sees both should not be asked to guess which is which. */
          label={`Cost of ${COMMITMENT_SCOPES.subscriptions.phrase}`}
          /* THE NOTE WENT INSIDE THE BRANCH. With nothing live it read "a year"
              under a dash: a unit for a figure that does not exist, which tells a
              reader nothing about why it is missing. */
          {...(currencies.length
            ? {
              value: <Money n={currencies[0]![1]} currency={primary} />,
              note: (
                <>
                  a year
                  {live.length > 0 && <>
                    {" · "}<Money n={currencies[0]![1] / 12} currency={primary} /> a month
                    {" "}across {live.filter((s) => s.currency === primary).length}
                  </>}
                </>
              ),
            }
            : { withheld: "nothing live to add up — a total needs at least one active subscription or policy" })}
        >
          {/* A deadline chip only when there IS one. An empty tile saying "no
              deadline inside 30 days" spends prime space to report nothing. */}
          {urgent.length > 0 && (
            <span className="flex items-center gap-1.5 rounded-lg bg-surface-2 px-3 py-2 text-[12.5px]">
              <CalendarClock className="size-3.5 text-[var(--chart-4)]" aria-hidden />
              <strong className="font-semibold">{urgent.length}</strong>
              {urgent.length === 1 ? "decision" : "decisions"} inside 30 days
            </span>
          )}
        </Hero>
      }
      notices={<>
        {flash && <Callout><WithAmounts text={flash} /></Callout>}
        {/* The multi-currency caveat, which qualifies the total directly above
            it — so it belongs in the slot for things that qualify the total. */}
        {currencies.length > 1 && (
          <Callout>
            Plus {currencies.slice(1).map(([c, v], i) => (
              <Fragment key={c}>{i > 0 && ", "}<Money n={v} currency={c} /></Fragment>
            ))} a year in another
            currency — kept apart rather than converted, so the total does not move with the
            exchange rate.
          </Callout>
        )}
      </>}
    >
      {/* ---- what expires ---- */}
      {actionable.length > 0 && (
        <Section
          title="Worth acting on"
          icon={CalendarClock}
          iconTone={urgent.length ? "warn" : "default"}
          badges={<Badge variant="outline">{actionable.length}</Badge>}
          description="Deadlines first, because those expire. Everything else is ranked by what it is worth a year."
        >
          {actionable.map((insight, i) => {
            const Icon = INSIGHT_ICON[insight.kind] ?? AlertTriangle;
            const target = insight.subscriptionId
              ? rows.find((s) => s.id === insight.subscriptionId)
              : undefined;
            return (
              <ExpandableRow
                key={`${insight.kind}-${insight.subscriptionId ?? i}`}
                open={open === -i - 1}
                onToggle={() => setOpen(open === -i - 1 ? null : -i - 1)}
                icon={Icon}
                iconColor={TONE_COLOR[insight.tone]}
                title={insight.title}
                testId={`insight-${insight.kind}`}
                badges={
                  insight.daysLeft !== null && (
                    <Badge variant={insight.daysLeft <= 14 ? "destructive" : "secondary"}>
                      {insight.daysLeft <= 0 ? "passed" : `${insight.daysLeft}d`}
                    </Badge>
                  )
                }
                trailing={
                  insight.impact > 0 && (
                    <span className="tnum text-[12.5px] font-medium">
                      <Money n={insight.impact} currency={insight.currency} />
                    </span>
                  )
                }
              >
                <p className="text-[12.5px] leading-relaxed text-muted-foreground"><WithAmounts text={insight.detail} /></p>
                {insight.kind === "terms-unknown" && (
                  <TermsLookup
                    ids={insight.ids}
                    label={`Look up all ${insight.ids.length}`}
                    onDone={announce}
                  />
                )}
                {target && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setEditing(target)}>
                      <Pencil className="size-3.5" /> Edit terms
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setCancelling(target)}>
                      <Scissors className="size-3.5" /> Draft a cancellation
                    </Button>
                  </div>
                )}
              </ExpandableRow>
            );
          })}
        </Section>
      )}

      {/* ---- the list ---- */}
      <Section
        title="What you are signed up to"
        badges={<Badge variant="outline">{live.length} live</Badge>}
        actions={
          <>
            <div className="mr-1 flex items-center rounded-lg bg-surface-2 p-0.5" role="group" aria-label="Show costs per">
              {(["year", "month"] as const).map((b) => (
                <button
                  key={b} type="button" onClick={() => setBasis(b)}
                  aria-pressed={basis === b}
                  className={cn(
                    "rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors",
                    basis === b ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
                  )}
                >
                  {b === "year" ? "a year" : "a month"}
                </button>
              ))}
            </div>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(rematch)}>
              <RefreshCw className="size-3.5" /> Re-check charges
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setShowScan((v) => !v)}>
              <Radar className="size-3.5" /> Scan history
            </Button>
            <Button size="sm" onClick={() => setEditing(null)}>
              <Plus className="size-3.5" /> Add
            </Button>
          </>
        }
      >
        {/* THE SCAN LIVES WITH THE LIST IT FILLS. It used to be a permanent card
            at the foot of the page, below everything, which is where a reader
            looks last for a thing they need first — and it stayed there at full
            size for ever after the one time it was useful. */}
        {showScan && <div className="mb-1"><DetectedProposals onDone={(m) => { announce(m); setShowScan(false); }} /></div>}

        {!live.length && !ended.length ? (
          <Empty>
            Nothing recorded yet. <button type="button" onClick={() => setShowScan(true)}
              className="underline underline-offset-2">Scan your history</button> to find what is
            already charging you, or add something by hand — a contract you have signed but that
            has not billed yet has no transactions to find.
          </Empty>
        ) : (
          <ul className="flex flex-col">
            {[...groups.flatMap((g) => g.items), ...ended].map((s, index) => {
              /* The group heading is rendered by the FIRST row of each group
                 rather than by wrapping each group in its own list, so the rows
                 stay one continuous list for a screen reader and for keyboard
                 order. */
              const group = groups.find((g) => g.items[0]?.id === s.id);
              const spec = CYCLES[s.cycle];
              const isOpen = open === s.id;
              const rose = s.observed?.priceRose;
              return (
                <li key={s.id} className="border-b border-border/50 last:border-0">
                  {group && (
                    <div className={cn(
                      "flex items-baseline gap-2 pb-1.5 text-[11px] font-medium text-muted-foreground",
                      index > 0 && "mt-4 border-t border-border pt-4",
                    )}>
                      <span>{GROUP_TITLE[group.kind] ?? group.kind}</span>
                      <span className="text-muted-foreground/70">{group.items.length}</span>
                      <span className="ml-auto tnum normal-case">
                        <Money n={group.perYear} currency={group.currency} /> {per}
                      </span>
                    </div>
                  )}
                  <button
                    onClick={() => setOpen(isOpen ? null : s.id)}
                    aria-expanded={isOpen}
                    className="flex w-full items-center gap-3 py-2.5 text-left"
                  >
                    <Logo name={s.name} domain={s.domain ?? brandDomain(s.name)} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className={cn("truncate text-[13px] font-medium",
                          s.status === "ended" && "text-muted-foreground line-through")}>
                          {s.name}
                        </span>
                        {s.status === "trial" && <Badge variant="secondary">trial</Badge>}
                        {/* No kind badge: the group heading above already says
                            it, and repeating "Insurance" on all six rows of the
                            Insurance group is noise on every one of them. */}
                        {rose && (
                          <Badge variant="secondary">
                            +{rose.pct.toFixed(0)}%
                          </Badge>
                        )}
                      </span>
                      <span className="truncate text-[11.5px] text-muted-foreground">
                        {s.effectiveAmount !== null
                          ? <><Money n={s.effectiveAmount} currency={s.currency} decimals /> {spec.label.toLowerCase()}</>
                          : "no amount recorded"}
                        {s.decision && s.status !== "ended" && (
                          <> · next <Dt iso={s.decision.nextRenewal} /></>
                        )}
                        {/* "Decide by" only where there is something to lose.
                            On a rolling contract the honest line is that you can
                            leave whenever you like. */}
                        {/* A COUNTDOWN ONLY WHERE THERE IS A CLIFF. On anything
                            billed monthly the notice date comes round again next
                            month, so the honest line is that you can leave when
                            you like — not a date in red. */}
                        {s.decision && s.status !== "ended" && (
                          s.decision.lockInMonths <= 1 ? (
                            s.noticeDays > 0
                              ? <span> · leave any month, {s.noticeDays}{" "}days&rsquo; notice</span>
                              : null
                          ) : (
                            /* ONLY WHERE IT SAYS SOMETHING THE ROW HAS NOT ALREADY
                               SAID. With no notice period the deadline IS the
                               renewal, so the row printed "next 2027-07-15 ·
                               decide by 2027-07-15" — the same date twice, which
                               reads as a bug. And a deadline nineteen months out
                               is not news; it becomes news when it is close.

                               The countdown is Volders' pattern: of the
                               comparable German apps none shows a bare absolute
                               date, because a date alone makes the reader do the
                               subtraction and "in 6 days" is what prompts
                               anyone. */
                            s.decision.decideBy !== s.decision.nextRenewal
                              && s.decision.daysLeft <= DEADLINE_VISIBLE_DAYS ? (
                              <span className={s.decision.daysLeft <= 30 ? "text-[var(--neg)]" : ""}>
                                {" "}· decide by <Dt iso={s.decision.decideBy} /> ({s.decision.daysLeft}d)
                              </span>
                            ) : null
                          )
                        )}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block tnum text-[13px] font-semibold">
                        <Money n={rate(s)} currency={s.currency} />
                      </span>
                      <span className="block text-[11.5px] font-medium text-muted-foreground">{per}</span>
                    </span>
                  </button>

                  {isOpen && (
                    <div className="flex flex-col gap-3 pb-3">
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
                              <span className="font-medium">{s.committedUntil}</span>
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
                            ? `The minimum term ended on ${addMonths(s.startedOn, s.minTermMonths)}, so this now rolls on. `
                            : ""}
                          You can end it at any billing date with {s.noticeDays}{" "}days&rsquo; notice, so
                          there is no deadline to miss — leaving a month later costs one month.
                        </Callout>
                      )}

                      {s.decision && s.decision.lockInMonths > 1
                        && !s.decision.nextStoppable && s.status !== "ended" && (
                        <Callout variant="warn">
                          The charge on {s.decision.nextRenewal} can no longer be stopped — its
                          notice period has already closed. The first renewal you can still prevent
                          is <Dt iso={s.decision.renewsOn} />, and notice for it is due by <Dt iso={s.decision.decideBy} />.
                        </Callout>
                      )}

                      {/* AN ASSISTANT-SOURCED DEADLINE SAYS SO, every time it is
                          shown, until a human has checked it. Terms differ by
                          country and tariff and a search is worst at exactly
                          those two distinctions. */}
                      {s.termsSource === "assistant" && s.status !== "ended" && (
                        <Callout variant="warn">
                          These terms were looked up, not confirmed. The deadline above rests on
                          them.
                          {s.termsNote && <span className="block mt-1 opacity-80"><WithAmounts text={s.termsNote} /></span>}
                          <span className="mt-2 block">
                            <Button
                              size="sm" variant="secondary" disabled={busy}
                              onClick={() => act(() => confirmTerms(s.id))}
                            >
                              I have checked the contract
                            </Button>
                          </span>
                        </Callout>
                      )}

                      {s.noticeDays === 0 && s.status !== "ended" && (
                        <div className="flex flex-col gap-2 rounded-lg bg-surface-2 px-3.5 py-3">
                          <p className="text-[12px] leading-relaxed text-muted-foreground">
                            No notice period recorded, so no deadline can be shown — a gap in what
                            the app knows, not a promise that there is no deadline. It is on the
                            contract, and it is usually published.
                          </p>
                          <TermsLookup ids={[s.id]} onDone={announce} />
                        </div>
                      )}

                      {/* THE KIND IS THE ONE FIELD WORTH CHANGING FROM HERE.
                          Detection cannot set it — every proposal arrives as a
                          subscription, because guessing from the category would
                          put a phone contract under "other" and hide the row
                          where the notice period matters most. So it is a human
                          decision, and a human decision made sixteen times needs
                          to cost one click rather than a dialog. */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11.5px] text-muted-foreground">This is a</span>
                        {(["subscription", "membership", "insurance", "other"] as const).map((k) => (
                          <Button
                            key={k} size="sm" disabled={busy}
                            variant={s.kind === k ? "secondary" : "ghost"}
                            onClick={() => s.kind !== k && act(() => saveKind(s.id, k))}
                          >
                            {k === "other" ? "Other cost" : KIND_LABEL[k]}
                          </Button>
                        ))}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="secondary" onClick={() => setEditing(s)}>
                          <Pencil className="size-3.5" /> Edit
                        </Button>
                        {s.status !== "ended" ? (
                          <>
                            <Button size="sm" variant="ghost" onClick={() => setCancelling(s)}>
                              <Scissors className="size-3.5" /> Draft a cancellation
                            </Button>
                            <Button
                              size="sm" variant="ghost" disabled={busy}
                              onClick={() => act(() => endSubscription(s.id, new Date().toISOString().slice(0, 10)))}
                            >
                              <Ban className="size-3.5" /> Mark as ended
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm" variant="ghost" disabled={busy}
                            onClick={() => act(() => reviveSubscription(s.id))}
                          >
                            <RefreshCw className="size-3.5" /> Still active
                          </Button>
                        )}
                        <Button
                          size="sm" variant="ghost" disabled={busy}
                          className="text-destructive"
                          onClick={() => act(() => removeSubscription(s.id))}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {otherCosts.length > 0 && (
        <Section
          title="Other recurring costs"
          collapsible defaultOpen={false}
          badges={
            <Badge variant="secondary">
              <Money
                n={otherCosts.filter((s) => s.currency === primary).reduce((n, s) => n + s.perYear, 0)}
                currency={primary}
              /> a year, not in the total above
            </Badge>
          }
          description="Rent, utilities, childcare and the like. They recur and there is no decision to make about them, so they are kept out of the way. Cashflow's Committed tab adds them to the rest."
        >
          <ul className="flex flex-col">
            {otherCosts.map((s) => (
              <li key={s.id} className="flex items-center gap-3 border-b border-border/50 py-2.5 last:border-0">
                <Logo name={s.name} domain={s.domain ?? brandDomain(s.name)} size={22} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px]">{s.name}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {s.effectiveAmount !== null
                      ? <><Money n={s.effectiveAmount} currency={s.currency} decimals /> {CYCLES[s.cycle].label.toLowerCase()}</>
                      : "no amount recorded"}
                  </span>
                </span>
                <span className="shrink-0 tnum text-[12.5px]"><Money n={s.perYear} currency={s.currency} /></span>
                <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>
                  <Pencil className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}


      {/* The data gap, as a footnote to the list it is about rather than a card
          above it. It is the prompt to look the terms up, not the headline. */}
      {gaps.map((gap) => (
        <div key={gap.kind} className="flex items-start gap-2.5 rounded-xl bg-surface-2 px-4 py-3">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium">{gap.title}</p>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">{gap.detail}</p>
            <div className="mt-2">
              <TermsLookup ids={gap.ids} label={`Look up all ${gap.ids.length}`} onDone={announce} />
            </div>
          </div>
        </div>
      ))}

      {/* BELOW THE LIST, because it is context and the list is the answer. It
          was 395px of a 900px viewport above the fold, and the reader could not
          see a single subscription without scrolling past it. */}
      {live.length > 0 && (
        <Section
          /* THE SCOPE AND THE SHORTFALL ARE IN THE TITLE AND THE BADGE, because the section is shut and
              a shut section shows neither its description nor its body (#118). */
          title={`Committed to ${COMMITMENT_SCOPES.subscriptions.phrase}, next twelve months`}
          collapsible defaultOpen={false}
          badges={<>
            <Badge variant="outline"><Money n={timeline.reduce((n, m) => n + m.total, 0)} currency={timelineCurrency ?? primary} /></Badge>
            {timelineLeftOut > 0 && <Badge variant="secondary">{timelineLeftOut} more with no exchange rate, not counted</Badge>}
          </>}
          description="The diamonds are the days a notice period closes. Nothing here has happened: it is projected from each billing rhythm."
        >
          <CommitmentTimeline months={timeline} pins={pins} currency={timelineCurrency ?? primary} />
        </Section>
      )}

      {ignored.length > 0 && (
        <Section
          title="Dismissed"
          collapsible defaultOpen={false}
          badges={<Badge variant="secondary">{ignored.length}</Badge>}
          description="Recurring charges you said were not commitments. They will not be suggested again — remove one from here to have it offered next time."
        >
          <ul className="flex flex-col gap-1.5">
            {ignored.map((s) => (
              <li key={s.id} className="flex items-center gap-2.5 text-[12.5px]">
                <Logo name={s.name} domain={s.domain ?? brandDomain(s.name)} size={20} />
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                <Button
                  size="sm" variant="ghost" disabled={busy}
                  onClick={() => act(() => removeSubscription(s.id))}
                >
                  Un-dismiss
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {editing !== undefined && (
        <SubscriptionDialog
          existing={editing}
          categories={categories}
          accounts={accounts}
          currencies={currencyOptions}
          onClose={() => setEditing(undefined)}
          onSaved={savedRow}
        />
      )}

      {cancelling && (
        <CancelDialog
          id={cancelling.id} name={cancelling.name} cancelUrl={cancelling.cancelUrl}
          onClose={() => setCancelling(null)}
        />
      )}
    </Page>
  );
}
