"use client";
import { amountPattern } from "@/lib/format";
import { usePrivacy } from "@/components/ui/privacy";

/* Chart libraries ask formatters for strings, so they cannot draw <Money>.
   Mask currency amounts in axes, node labels and tooltips at that boundary.
   Keep dates, percentages and return indices readable; screen-reader lists
   still use the original formatter. Exempting SVG from the privacy sweep used
   to leave every chart's labels visible on an otherwise masked page. */
export function useChartPrivacy(): (text: string) => string {
  const privateScreen = usePrivacy();
  return (text) => privateScreen ? text.replace(new RegExp(amountPattern().source, "g"), "••••") : text;
}
