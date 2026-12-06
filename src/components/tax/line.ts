"use client";

/* The line helpers the Tax readings share (#46), apart from the components so a
   component file exports components only (fast refresh). */

import { useState } from "react";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { markTaxLine } from "@/app/tax/actions";
import type { PackLine } from "@/lib/tax/pack";

/** "Line 7", or a plain admission when this year's numbering is not declared. */
export function lineLabel(line: PackLine): string {
  return line.line !== null ? `Line ${line.line}` : "Line number not declared for this year";
}

/** One mark on a line, written, then the pack re-read. `problem` is the refusal, if any. */
export function useLineMark(year: number) {
  const refresh = useRefresh();
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const mark = async (key: string, change: Parameters<typeof markTaxLine>[2]) => {
    setPending(key);
    setProblem(null);
    const r = await callAction(() => markTaxLine(year, key, change));
    setPending(null);
    if (r.kind !== "done") setProblem(r.message);
    else if (!r.value.ok) setProblem(r.value.message);
    else refresh();
  };
  return { mark, pending, problem };
}
