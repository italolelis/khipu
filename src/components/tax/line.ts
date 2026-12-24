"use client";

/* The line helpers the Tax readings share (#46), apart from the components so a
   component file exports components only (fast refresh). */

import { useState } from "react";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { markTaxLine } from "@/app/tax/actions";
import { lineNumberText, type PackLine } from "@/lib/tax/pack";

/**
 * "Line 7"; "Line 7 on the 2025 form" when this year's forms are not published;
 * else nothing. It was "Line number not declared for this year", in monospace, as
 * the loudest text on every drawer of a year whose forms were not out yet.
 */
export function lineLabel(line: Pick<PackLine, "line" | "earlier">): string {
  return lineNumberText(line);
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
