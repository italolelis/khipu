"use client";
import { useState, type ComponentType, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Info } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./card";
import { TONE_TEXT, TONE_VAR, type Tone } from "./tone";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Card, callout, expandable row, empty state.

   Each of these existed three or four times before it lived here, with the
   spacing and type scale drifting a little each time. A heading with a
   description under it and a button on the right is the single most repeated
   shape in the app; it is now one component.
--------------------------------------------------------------------------- */

/**
 * A section with the standard header: title, badges, actions, description.
 *
 * THE TITLE IS THE FINDING WHERE THERE IS ONE: "Cash covers 11.7 months", not
 * "Emergency fund". A reader who only reads the headings should come away with the
 * page's answers, and a heading that names a topic leaves them to find it.
 *
 * `collapsible` makes the header a disclosure control. Collapsed-by-default is
 * how every dense app in the research handles a secondary list — Finanzfluss
 * ships its portfolio list "standardmäßig eingeklappt" — and it is what lets a
 * page carry ranked findings without spending the reader's first screen on
 * them. Apple's rule applies: at most one level of disclosure, and the things
 * people use most stay visible.
 *
 * The summary must survive collapse. A header reading only "Worth a look" is
 * a drawer nobody opens; one reading "Worth a look · 8 · €4,000 a year" is a
 * decision. Put the count and the value in `badges`.
 */
export function Section({
  title, description, summary, icon: Icon, iconTone = "default", badges, actions, children,
  className, collapsible = false, defaultOpen = true,
}: {
  title: ReactNode;
  description?: ReactNode;
  /**
   * The one line that makes a SHUT section worth opening. Shown only when shut.
   *
   * NOT THE SAME THING AS `description`, WHICH IS WHY IT IS A SECOND SLOT.
   * A description explains what a section is for — evergreen prose, worth
   * nothing to a reader who has not opened it, which is why it goes when the
   * section closes. A summary is the section's own finding: "Emergency fund is
   * X short of your target". It is the reason to open, so
   * hiding it until opened is backwards.
   *
   * docs/concepts/design.md ALREADY REQUIRED THIS AND ONLY `badges` COULD CARRY IT —
   * "collapsed-by-default is the correct treatment for a secondary ranked list,
   * but the badge must carry the summary". Badges are an inline row beside the
   * title, so anything longer than `8 · EUR 4,000 a year` wrapped into the
   * counts. The advice card had a whole generated sentence with nowhere to put
   * it, and shut it rendered as a panel showing a model name and a timestamp.
   *
   * IT GOES WHEN THE SECTION OPENS, because the body then carries the same
   * claim in full and a sentence printed twice three lines apart reads as a
   * bug.
   */
  summary?: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  iconTone?: Tone;
  /** Rendered inline after the title. */
  badges?: ReactNode;
  /** Pushed to the right of the header row. */
  actions?: ReactNode;
  /**
   * The body. Optional for a card whose header IS the whole claim, such as the
   * Overview's Wrapped notice (#161): an empty body still drew its padding and the
   * card's gap, a blank band under a one-line card.
   */
  children?: ReactNode;
  className?: string;
  collapsible?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = !collapsible || open;

  /* The disclosure control wraps the TITLE ONLY, never the whole header.
     `actions` frequently contains a Button — the advice card has "Rethink" —
     and a button inside a button is invalid HTML that React reports as a
     hydration failure at runtime rather than a type error at build. */
  const titleRow = (
    <>
      {Icon && <Icon className={cn("size-4 shrink-0", TONE_TEXT[iconTone])} aria-hidden />}
      <CardTitle>{title}</CardTitle>
      {badges}
      {collapsible && (
        <ChevronDown
          className={cn("size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180")}
          aria-hidden
        />
      )}
    </>
  );

  return (
    <Card className={className}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          {collapsible ? (
            <button
              type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
              className="flex min-h-11 min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-2 text-left"
            >
              {titleRow}
            </button>
          ) : <div className="flex min-w-0 flex-wrap items-center gap-2">{titleRow}</div>}
          {/* RIGHT OF THE TITLE, OR UNDER ITS START. `justify-between` puts them at the far edge while
              the two share a line, and at the left once a phone has wrapped them onto their own,
              where a row pushed right hung between the title and its description.

              `flex-wrap`: three buttons and a switch are wider than a phone, and a
              row that cannot wrap widens the PAGE, which on a phone widens the layout
              viewport, so the fixed bottom bar slides while it is read and a tap on it misses
              (Subscriptions, #113 review). */}
          {actions && <div className="flex flex-wrap items-center gap-2 sm:justify-end">{actions}</div>}
        </div>
        {/* The description is prose about the section, so it goes when the
            section is shut. The summary is the section's own claim, so it
            appears exactly then. */}
        {description && shown && (
          <p className="max-w-[62ch] text-base text-pretty text-muted-foreground">{description}</p>
        )}
        {summary && !shown && (
          <p className="max-w-[62ch] text-base text-pretty">{summary}</p>
        )}
      </CardHeader>
      {shown && children != null && <CardContent className="flex flex-col gap-4">{children}</CardContent>}
    </Card>
  );
}

/**
 * An inline note.
 *
 * `warn` for something the user should act on, `info` for a caveat that
 * qualifies a figure, `pos` for a finding that is good news — "two ways in, and
 * your password asks for a second step" (the account page). All carry an icon,
 * because a coloured border alone is not an accessible signal.
 *
 * GIVE IT A `title` WHEN THE EXPLANATION IS LONGER THAN THE POINT. Portfolio's
 * pricing caveat was seventy words of methodology, permanently on screen, above
 * the figure it qualified — read once, re-read never, and it pushed the number
 * the page exists for from y=222 (where Net worth puts the same kind of number)
 * down to y=350. NN/g's finding on exactly this shape is already quoted in
 * docs/concepts/design.md: readers "did not have the patience to read through everything",
 * and their rule is a truncated pyramid — the claim, then the reasoning behind
 * a follow-up.
 *
 * So `title` is the claim and stays visible, `children` is the reasoning and
 * folds. WITHOUT a title nothing collapses, because a one-line note hidden
 * behind a disclosure is worse than a one-line note.
 */
export function Callout({
  title, children, variant = "info", className, defaultOpen = false,
}: {
  /** The claim, in one line. Supplying it makes the body collapsible. */
  title?: ReactNode;
  children: ReactNode;
  variant?: "info" | "pos" | "warn" | "danger";
  className?: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const tone: Tone = variant === "danger" ? "neg" : variant === "warn" ? "warn" : variant === "pos" ? "pos" : "muted";
  const Icon = variant === "info" ? Info : variant === "pos" ? CheckCircle2 : AlertTriangle;
  /* ---------------------------------------------------------------------
     A QUIET TINTED BLOCK, not a boxed warning.

     THREE OF THESE STACKED IS WHAT BUDGET'S HERO ACTUALLY LOOKED LIKE, each a
     full `rounded-xl border-current/40` outline in amber, and the headline figure the
     page exists to state was buried under them. Three boxes all shouting at the
     same volume is three things a reader learns to skip — which is the exact
     failure `warnings.ts` grades severity to avoid, reappearing as a visual
     problem rather than a copy one.

     THE ICON CARRIES THE TONE, in every variant, and nothing else does. A 2px rule down
     the leading edge used to repeat it on a warning; it was the one coloured edge left on
     the page once the cards lost theirs, and it said nothing the icon did not.
  --------------------------------------------------------------------- */
  return (
    <div
      data-slot="callout" data-variant={variant}
      className={cn(
        "flex items-start gap-3 rounded-lg bg-surface-2 px-4 py-3",
        className,
      )}
    >
      <Icon className={cn("mt-1 size-4 shrink-0", TONE_TEXT[tone])} aria-hidden />
      <div className={cn("min-w-0 flex-1 text-base text-pretty", !title && "max-w-[72ch]")}>
        {title ? (
          <>
            <button
              type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
              className="flex w-full cursor-pointer items-start gap-2 text-left font-semibold"
            >
              <span className="min-w-0 flex-1">{title}</span>
              <ChevronDown
                className={cn("mt-1 size-4 shrink-0 transition-transform", open && "rotate-180")}
                aria-hidden
              />
            </button>
            {open && <div className="mt-1 max-w-[72ch] text-muted-foreground">{children}</div>}
          </>
        ) : children}
      </div>
    </div>
  );
}

/**
 * A summary line that opens to detail.
 *
 * Used by signals, advice actions and findings — anything where the headline is
 * scannable and the reasoning is opt-in. Collapsing by default is the point:
 * four items at three paragraphs each fills a screen and stops being a list.
 */
export function ExpandableRow({
  open, onToggle, icon: Icon, iconColor, title, badges, trailing, summary, actions, children, testId,
}: {
  open: boolean;
  onToggle: () => void;
  icon?: ComponentType<{ className?: string; style?: React.CSSProperties }>;
  iconColor?: string;
  title: ReactNode;
  badges?: ReactNode;
  /** Right-aligned, always visible — the figure that makes the row scannable. */
  trailing?: ReactNode;
  /** One line shown collapsed. Omit when the title says enough. */
  summary?: ReactNode;
  /**
   * A control that belongs to the row but is not its toggle — Revoke, Delete.
   * It sits BESIDE the toggle button, never inside it: a button in a button is
   * invalid HTML and React reports it as a hydration failure at runtime.
   */
  actions?: ReactNode;
  children: ReactNode;
  /** Stable hook for tests, so they do not depend on class names or copy. */
  testId?: string;
}) {
  return (
    <div className="border-t border-border py-3" data-testid={testId}>
      <div className="flex items-start gap-2.5">
      <button
        type="button" onClick={onToggle} aria-expanded={open}
        className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
      >
        {Icon && (
          <Icon className="mt-1 size-4 shrink-0" style={{ color: iconColor ?? TONE_VAR.muted }} />
        )}
        <div className="min-w-0 flex-1">
          {/* The figure outside the wrapping group, so a long title on a phone breaks beside
              it instead of pushing it onto a line of its own. */}
          <div className="flex items-baseline gap-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-base font-semibold">{title}</span>
              {badges}
            </div>
            {trailing && <span className="shrink-0">{trailing}</span>}
          </div>
          {summary && (
            <p className="text-base text-muted-foreground">{summary}</p>
          )}
        </div>
        <ChevronDown
          className={cn(
            "mt-1 size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>
      {actions && <div className="flex shrink-0 items-center">{actions}</div>}
      </div>

      {open && (
        <div className="mt-3 flex flex-col gap-2">
          {children}
        </div>
      )}
    </div>
  );
}

/** The nothing-here state. Lived in the Cashflow view and was imported from it. */
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg bg-surface-2 px-6 py-10 text-center text-base text-pretty text-muted-foreground">
      {children}
    </div>
  );
}
