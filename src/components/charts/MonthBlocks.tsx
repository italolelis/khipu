import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Months of spending the cash would cover, one block a month.

   BLOCKS AND NOT A BAR because the unit is countable: a reader with a target of six can
   see six. The months up to the target are ink and the ones past it are the colour of
   cash, so "enough" is where the colour changes. A month partly covered is partly filled.

   TWENTY-FOUR AT MOST. Past two years a block is a sliver, and the figure in the heading
   says the rest.
--------------------------------------------------------------------------- */
const MOST = 24;

export function MonthBlocks({ covered, target, className }: { covered: number; target: number; className?: string }) {
  const n = Math.min(MOST, Math.max(Math.ceil(covered), Math.ceil(target), 1));
  return (
    <div data-slot="month-blocks" aria-hidden className={cn("flex h-10 gap-1", className)}>
      {Array.from({ length: n }, (_, i) => {
        const fill = Math.min(1, Math.max(0, covered - i));
        return (
          <span key={i} className="min-w-0 flex-1 overflow-hidden rounded-[4px] bg-surface-2">
            <span className="block h-full" style={{ width: `${fill * 100}%`, background: i < target ? "var(--foreground)" : "var(--own-1)" }} />
          </span>
        );
      })}
    </div>
  );
}
