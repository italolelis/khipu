"use client";
import { useId, useState, useTransition, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { Group } from "@/components/ui/group";
import { Info } from "@/components/ui/info";
import { Switch } from "@/components/ui/switch";
import { saveCurrencyAction, savePreferenceAction, type PreferencePatch } from "@/app/profile/actions";
import { COMMON_CURRENCIES } from "@/lib/money/common-currencies";
import type { Preferences } from "@/lib/profile";
import { DATE_FORMATS } from "@/lib/preferences";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";

const TABS: Array<[string, string]> = [
  ["overview", "Overview"], ["cashflow", "Cashflow"], ["networth", "Net worth"],
  ["portfolio", "Portfolio"], ["property", "Property"], ["retirement", "Retirement"],
  ["goals", "Goals"],
];

/* ---------------------------------------------------------------------------
   How the app behaves. Not what it believes about your money.

   These were buried inside a collapsed panel at the bottom of a 367-line form
   that also asked about church tax. The line drawn here is: if changing it
   alters a NUMBER, it belongs in the financial profile; if it only alters how
   that number is drawn, it belongs here.

   ROWS THAT SAVE ON CHANGE, NOT A FORM WITH A SAVE BUTTON. The first version was
   a column of mixed selects and checkboxes with a paragraph under each and Save
   at the bottom, below a paragraph about equity documents. Nothing here changes
   an answer, so nothing needs confirming, and a reader who flipped a switch and
   left found it unchanged. Each row is a name, one line saying what it does, and
   its control on the right; the switch's shape says "this has happened"
   (`ui/switch.tsx`), and the status at the foot says it was written.

   TWO SETTINGS THAT USED TO BE HERE ARE NOT, ON PURPOSE:
   - Privacy mode is the eye in the app bar. Two controls for one setting had to
     share a context to stop disagreeing (khipu-private#376), and the eye is the one you reach
     for as a screen share starts. One control, where it is used.
   - Compact numbers is stored and served by the API, and no formatter reads it
     (ROADMAP § 4). A switch that claims an effect it does not have is the exact
     failure privacy mode was (khipu-private#369). It comes back when the formatter honours it.
--------------------------------------------------------------------------- */

type Status = { state: "saving" } | { state: "saved" } | { state: "error"; message: string } | null;

export function AppPreferences({ preferences, currency: storedCurrency }: {
  preferences: Preferences; currency: string;
}) {
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<Status>(null);
  const [prefs, setPrefs] = useState<Preferences>(preferences);
  const [currency, setCurrency] = useState(storedCurrency);
  const refresh = useRefresh();

  /* THE REPORTING CURRENCY (khipu-private#433) is a profile member, not a preference, so it
     saves through its own action (a `{ currency }` patch to `updateProfile`) and
     not `savePreferenceAction`. Optimistic and put back on a refusal, like `save`. */
  const saveCurrency = (next: string) => {
    const previous = currency;
    setCurrency(next);
    setStatus({ state: "saving" });
    start(async () => {
      const r = await saveCurrencyAction(next);
      if (r.ok) {
        setStatus({ state: "saved" });
        refresh();
      } else {
        setCurrency(previous);
        setStatus({ state: "error", message: r.message });
      }
    });
  };

  /* OPTIMISTIC, AND PUT BACK ON A REFUSAL. The control moves at once, as the eye
     does; if the Operation refuses, the row returns to what is stored rather than
     showing an answer that was never saved. */
  const save = <K extends keyof PreferencePatch>(key: K, value: Preferences[K]) => {
    const previous = prefs[key];
    setPrefs((p) => ({ ...p, [key]: value }));
    setStatus({ state: "saving" });
    start(async () => {
      const r = await savePreferenceAction({ [key]: value } as PreferencePatch);
      if (r.ok) {
        setStatus({ state: "saved" });
        refresh();
      } else {
        setPrefs((p) => ({ ...p, [key]: previous }));
        setStatus({ state: "error", message: r.message });
      }
    });
  };

  return (
    <div className="flex flex-col gap-7">
      <Group label="Display">
        <Rows>
          <Row title="Opening tab" description="The page Khipu opens on." stack>
            {(labelledBy) => (
              <Select labelledBy={labelledBy} value={prefs.defaultTab}
                onChange={(v) => save("defaultTab", v)}>
                {TABS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
            )}
          </Row>
          <Row title="Date format" stack
            description="Every date in the app. Year first sorts correctly and reads the same everywhere.">
            {(labelledBy) => (
              <Select labelledBy={labelledBy} value={prefs.dateFormat}
                onChange={(v) => save("dateFormat", v as Preferences["dateFormat"])}>
                {/* The example IS the label's other half. "Day first" is a rule;
                    "11/05/2026" is what the reader will actually be looking at.
                    `data-format-example` tells the date sweep that the ISO one
                    is a spelling on show, not a date that escaped; no other
                    option has it, so a raw date in one of them is still caught. */}
                {DATE_FORMATS.map((f) => (
                  <option key={f.key} value={f.key} data-format-example={f.key === "iso" ? "" : undefined}>
                    {f.label} — {f.example}
                  </option>
                ))}
              </Select>
            )}
          </Row>
          <Row title="Reporting currency" stack
            description="Changing it changes what every figure in the app is expressed in."
            more={"Everything is converted into the reporting currency at the rate on the date of each "
              + "valuation, not today's, so years of currency movement do not show up as investment performance."}>
            {(labelledBy) => (
              <Select labelledBy={labelledBy} value={currency} onChange={saveCurrency}>
                {/* A stored currency outside the common list stays selectable, so the
                    control never shows a value that is not the saved one. */}
                {(COMMON_CURRENCIES.includes(currency) ? COMMON_CURRENCIES : [currency, ...COMMON_CURRENCIES])
                  .map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            )}
          </Row>
        </Rows>
      </Group>

      <Group label="AI">
        <Rows>
          <Row title="AI analysis"
            description="Every feature that calls a model. Off, nothing leaves this machine.">
            {(labelledBy, describedBy) => (
              <Switch aria-labelledby={labelledBy} aria-describedby={describedBy}
                checked={prefs.aiEnabled} onChange={(v) => save("aiEnabled", v)} />
            )}
          </Row>
          <Row title="Sort by itself" stack
            description="How sure the model must be before it files uncategorised transactions on its own.">
            {(labelledBy) => (
              <Select labelledBy={labelledBy} value={prefs.autoRuleConfidence ?? "high"}
                onChange={(v) => save("autoRuleConfidence", v as Preferences["autoRuleConfidence"])}>
                <option value="high">Only when high</option>
                <option value="medium">When medium or high</option>
                <option value="low">Whenever it proposes one</option>
              </Select>
            )}
          </Row>
        </Rows>
      </Group>

      <p role="status" aria-live="polite" className="-mt-3 min-h-5 text-[12px] text-muted-foreground">
        {status?.state === "saving" || (pending && status?.state !== "error") ? (
          <span className="inline-flex items-center gap-1.5">
            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden /> Saving…
          </span>
        ) : status?.state === "saved" ? (
          <span className="inline-flex items-center gap-1.5 text-[var(--pos)]">
            <Check className="size-3" aria-hidden /> Saved
          </span>
        ) : status?.state === "error" ? (
          <span className="text-[var(--neg)]">{status.message}</span>
        ) : "Changes apply as you make them."}
      </p>
    </div>
  );
}

/** The bordered list the rows sit in, one hairline between each. */
function Rows({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
      {children}
    </div>
  );
}

/**
 * One setting: its name and a line saying what it does, the control on the
 * right. A longer explanation goes behind `Info`, so the row stays one glance.
 * On a phone a select drops under the words rather than squeezing them; a
 * switch is small enough to stay where the thumb expects it.
 */
function Row({ title, description, more, stack = false, children }: {
  title: string;
  description: string;
  /** A wide control (a select) drops under the words on a phone; a switch never does. */
  stack?: boolean;
  /** A paragraph worth keeping and not worth reading every visit. */
  more?: string;
  children: (labelledBy: string, describedBy: string) => ReactNode;
}) {
  const id = useId();
  const titleId = `${id}-title`;
  const descId = `${id}-desc`;
  return (
    <div className={cn("flex gap-3 px-4 py-3.5 sm:gap-6",
      stack ? "flex-col sm:flex-row sm:items-center sm:justify-between" : "items-center justify-between")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <span id={titleId} className="text-[13px] font-medium">{title}</span>
          {more && <Info label={title}>{more}</Info>}
        </div>
        <p id={descId} className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{description}</p>
      </div>
      <div className="shrink-0">{children(titleId, descId)}</div>
    </div>
  );
}

function Select({ labelledBy, value, onChange, children }: {
  labelledBy: string; value: string; onChange: (v: string) => void; children: ReactNode;
}) {
  return (
    <select aria-labelledby={labelledBy} value={value} onChange={(e) => onChange(e.target.value)}
      className={cn(
        "w-full rounded-lg border border-border bg-background px-3 py-1.5 text-[13px] sm:w-56",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      )}>
      {children}
    </select>
  );
}
