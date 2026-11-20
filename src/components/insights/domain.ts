import { Award, Banknote, Building2, ChartPie, Database, Landmark, PiggyBank, Receipt, Repeat } from "lucide-react";
import type { Domain } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   A finding's domain → the mark and the word that stand for it.

   A `.ts` OF MAPS RATHER THAN CONSTANTS IN THE COMPONENT FILE, which is the
   shape `ui/tone.ts` already sets: a module that exports both a component and a
   lookup cannot hot-reload, and the lookup is what the next surface wants to
   import on its own.

   `Record<Domain, …>` IS THE POINT. Adding a domain to `signals.ts` fails the
   build here rather than rendering an undefined icon at runtime.
--------------------------------------------------------------------------- */

export const DOMAIN_ICON: Record<Domain, typeof Banknote> = {
  cash: Banknote, portfolio: ChartPie, tax: Landmark, income: Receipt,
  /* The same mark the Subscriptions rail row carries, deliberately: a reader
     who follows one of these rows lands on that page. */
  commitments: Repeat,
  data: Database,
  /* THE MARKS THE RAIL ALREADY GIVES TWO OF THESE PAGES (`Building2`, `Award`), for
     the reason `commitments` borrows Subscriptions': a reader who follows a row
     lands there. Retirement is a reading of Goals, whose mark is `Target`, and
     `Landmark` is Tax's, so it takes `PiggyBank` — distinct from all eight others. */
  property: Building2,
  retirement: PiggyBank,
  equity: Award,
};

export const DOMAIN_LABEL: Record<Domain, string> = {
  cash: "Cash", portfolio: "Portfolio", tax: "Tax", income: "Income",
  commitments: "Commitments", data: "Data",
  property: "Property", retirement: "Retirement", equity: "Equity",
};
