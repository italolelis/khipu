import type { ComponentType } from "react";
import { Activity, CalendarDays, CalendarRange, Clock } from "lucide-react";
import { RANGE_LABEL, type RangeKey } from "@/lib/time-range";

/* The only icon table for the range control. It sits in the portfolio feature
   folder because `ui/` may import only `lib/utils` and `lib/format`; keeping it
   out of `lib/time-range.ts` lets pure modules import that without React. */
export const RANGE_ICON: Record<RangeKey, ComponentType<{ className?: string }>> = {
  day: Clock,
  week: CalendarDays,
  month: CalendarRange,
  year: Activity,
};

/** The control's options for the keys a chart offers, with the shared label and icon. */
export function rangeViews<K extends RangeKey>(keys: readonly K[]) {
  return keys.map((key) => ({ key, label: RANGE_LABEL[key], icon: RANGE_ICON[key] }));
}
