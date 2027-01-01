import { RANGE_LABEL, type RangeKey } from "@/lib/time-range";

/** The range control's options for the keys a chart offers, with the shared label. */
export function rangeViews<K extends RangeKey>(keys: readonly K[]) {
  return keys.map((key) => ({ key, label: RANGE_LABEL[key] }));
}
