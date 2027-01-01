"use client";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   One table, used everywhere.

   THE RULE THAT SHAPES IT: totals belong to the FILTERED SET, never the visible
   page. A footer summing page 3 of 12 is worse than no footer — it looks
   authoritative and is meaningless. So filtering and sorting happen over all
   rows and pagination is applied last, purely as a rendering concern.

   The reason this exists at all: an unpaginated payers list made the Portfolio
   tab 9,168px tall on desktop and 30,030px on mobile. No amount of styling
   rescues a page you cannot reach the bottom of.
--------------------------------------------------------------------------- */

export type Column<T> = {
  key: string;
  header: string;
  align?: "left" | "right";
  /** Return a sortable value to make the column sortable. */
  sort?: (row: T) => number | string;
  /** Text the filter box searches. Columns without it are not searched. */
  search?: (row: T) => string;
  render: (row: T) => ReactNode;
  /** Footer cell, computed over every filtered row rather than the page. */
  total?: (rows: T[]) => ReactNode;
  /** Hidden below `sm`, for columns that are context rather than substance. */
  secondary?: boolean;
  width?: string;
  /** On the body cell: what truncates, and what differs on a phone. */
  className?: string;
};

type Props<T> = {
  rows: T[];
  columns: Array<Column<T>>;
  rowKey: (row: T, index: number) => string;
  pageSize?: number;
  /** Column key to sort by initially. */
  initialSort?: { key: string; dir: "asc" | "desc" };
  searchPlaceholder?: string;
  empty?: ReactNode;
  /** Extra controls rendered beside the search box. */
  toolbar?: ReactNode;
  onRowClick?: (row: T) => void;
  /**
   * Hand paging to the caller, for tables whose rows come a page at a time.
   *
   * Without this the component owns everything and slices an array it was
   * given — fine for a hundred holdings, wrong for twelve thousand
   * transactions, where the array would have to exist in the browser first.
   * With it, the same controls drive a SQL query instead.
   */
  server?: {
    /** Zero-based. */
    page: number;
    pageCount: number;
    /** Matching the filter across everything, not the length of `rows`. */
    total: number;
    pageSize: number;
    onPage: (page: number) => void;
    onPageSize?: (size: number) => void;
  };
  /**
   * Detail revealed under a row, which turns the row into a disclosure.
   *
   * HERE RATHER THAN IN A CALLER, because the alternative was a second table.
   * The realised view has to show which lots a sale consumed — the only way
   * first-in-first-out is checkable rather than asserted — and the choices were
   * this or replacing a six-column table with a page of stacked cards, which is worse
   * for scanning the thing the table exists to scan. `ExpandableRow` already does
   * the same job for a LIST; this does it for a ROW.
   *
   * `label` is the caller's because only the caller knows what is behind the
   * chevron. A button whose accessible name is "Expand" tells a screen reader
   * nothing about what it is expanding.
   */
  expand?: {
    label: (row: T) => string;
    render: (row: T) => ReactNode;
  };
  /**
   * Rows gathered under a heading of their own, in the order they arrive: a ledger by day.
   *
   * THE HEADING ROW IS THE TABLE'S STRUCTURE, so the column headings are kept for a screen
   * reader and not drawn. `render` is handed the group's rows ON THIS PAGE and whether the
   * group runs past either edge of it, because a sum over part of a day looks like the day's.
   */
  group?: {
    key: (row: T) => string;
    render: (rows: T[], edge: { before: boolean; after: boolean }) => ReactNode;
  };
};

import { PAGE_SIZES } from "@/lib/page-size";

export function DataTable<T>({
  rows, columns, rowKey, pageSize = 25, initialSort,
  searchPlaceholder = "Filter…", empty = "Nothing to show.", toolbar, onRowClick,
  server, expand, group,
}: Props<T>) {
  const [query, setQuery] = useState("");
  const [size, setSize] = useState(pageSize);
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState(initialSort ?? null);
  /* ONE ROW OPEN AT A TIME, KEYED BY `rowKey` AND BY THE PAGE IT IS ON.
     The key alone is not enough and the reason is data: a caller keying on
     position — as the realised view does, because two sales of one instrument on
     one day are indistinguishable otherwise — produces the SAME key for the first
     row of every page. Open row one, turn the page, and a different sale is
     already open. This database holds instrument-days with more than one fill, so
     the collision is reachable rather than theoretical.
     Held as a pair rather than reset by an effect: an effect would run after the
     new page had already rendered with the wrong row open. */
  const [openRow, setOpenRow] = useState<{ page: number; key: string } | null>(null);

  const searchable = useMemo(() => columns.filter((c) => c.search), [columns]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => searchable.some((c) => c.search!(r).toLowerCase().includes(q)));
  }, [rows, query, searchable]);

  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sort) return filtered;
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const x = col.sort!(a), y = col.sort!(b);
      if (typeof x === "number" && typeof y === "number") return (x - y) * dir;
      return String(x).localeCompare(String(y)) * dir;
    });
  }, [filtered, sort, columns]);

  /* SERVER MODE: the rows handed in ARE the page.
   *
   * Slicing them again would paginate a page, and — worse — searching or
   * sorting them would silently do it over one page while looking like it
   * covered all twelve thousand. That is the "confidently wrong" shape this
   * project exists to avoid, so in server mode the internal search and the
   * sortable headers are off and the caller owns both. The controls below are
   * the same controls; only who answers them changes. */
  const pages = server ? server.pageCount : Math.max(1, Math.ceil(sorted.length / size));
  const current = server ? server.page : Math.min(page, pages - 1);
  const view = server ? rows : sorted.slice(current * size, current * size + size);
  const matched = server ? server.total : sorted.length;
  const perPage = server ? server.pageSize : size;
  const groups = useMemo(() => {
    const by = new Map<string, T[]>();
    if (group) for (const r of view) by.set(group.key(r), [...(by.get(group.key(r)) ?? []), r]);
    return by;
  }, [group, view]);
  const groupKeys = [...groups.keys()];
  const goto = (p: number) => (server ? server.onPage(p) : setPage(p));
  const hasFooter = columns.some((c) => c.total);

  const toggleSort = (key: string) => {
    // Sorting the rows on screen would look like sorting all of them.
    if (server) return;
    setPage(0);
    setSort((s) =>
      s?.key === key
        ? (s.dir === "desc" ? { key, dir: "asc" } : null)
        : { key, dir: "desc" });
  };

  return (
    <div className="flex flex-col gap-4">
      {((searchable.length > 0 && !server) || toolbar) && (
        <div className="flex flex-wrap items-center gap-2.5">
          {searchable.length > 0 && !server && (
            <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
              <Search className="absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input
                value={query}
                onChange={(e) => { setQuery(e.target.value); setPage(0); }}
                placeholder={searchPlaceholder}
                className="w-full rounded-lg border border-border bg-background min-h-11 py-2 pr-3 pl-10 text-base focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              />
            </div>
          )}
          {toolbar}
          <span className="ml-auto text-sm text-muted-foreground tnum">
            {sorted.length === rows.length
              ? `${rows.length.toLocaleString()} ${rows.length === 1 ? "row" : "rows"}`
              : `${sorted.length.toLocaleString()} of ${rows.length.toLocaleString()}`}
          </span>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-base">
          <thead className={cn(group && "sr-only")}>
            <tr className="text-sm text-muted-foreground">
              {expand && (
                <th className="sticky top-0 z-10 w-8 border-b border-border bg-background py-2 pr-2">
                  {/* Named for a screen reader and blank for everyone else: a
                      column of chevrons has no heading worth printing, and an
                      empty `th` is a cell with no accessible name at all. */}
                  <span className="sr-only">Detail</span>
                </th>
              )}
              {columns.map((c) => (
                <th
                  key={c.key}
                  style={{ width: c.width }}
                  className={cn(
                    "sticky top-0 z-10 border-b border-border bg-background px-2 py-2 font-medium first:pl-0 last:pr-0",
                    c.align === "right" ? "text-right" : "text-left",
                    c.secondary && "hidden sm:table-cell",
                  )}
                >
                  {c.sort ? (
                    <button
                      onClick={() => toggleSort(c.key)}
                      className={cn(
                        "inline-flex items-center gap-1 hover:text-foreground",
                        sort?.key === c.key && "text-foreground",
                      )}
                    >
                      {c.header}
                      {sort?.key === c.key && (sort.dir === "desc"
                        ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
                    </button>
                  ) : c.header}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {view.length === 0 && (
              <tr>
                <td
                  colSpan={columns.length + (expand ? 1 : 0)}
                  className="px-2 py-8 text-center text-muted-foreground"
                >
                  {query ? `Nothing matches “${query}”.` : empty}
                </td>
              </tr>
            )}
            {view.map((row, i) => {
              const key = rowKey(row, i);
              const open = expand ? openRow?.page === current && openRow.key === key : false;
              const toggle = () => setOpenRow(open ? null : { page: current, key });
              return (
              <Fragment key={key}>
              {group && groups.get(group.key(row))![0] === row && (
                <tr data-slot="row-group">
                  <th scope="rowgroup" colSpan={columns.length + (expand ? 1 : 0)}
                    className={cn("border-b border-[var(--reference)] pb-2 text-left font-normal", i > 0 && "pt-8")}>
                    {group.render(groups.get(group.key(row))!, {
                      before: current > 0 && groupKeys[0] === group.key(row),
                      after: current < pages - 1 && groupKeys.at(-1) === group.key(row),
                    })}
                  </th>
                </tr>
              )}
              <tr
                onClick={onRowClick ? () => onRowClick(row) : (expand ? toggle : undefined)}
                className={cn((onRowClick || expand) && "cursor-pointer hover:bg-surface-2")}
              >
                {expand && (
                  <td className="border-b border-border py-3 pr-2">
                    <button
                      onClick={(e) => { e.stopPropagation(); toggle(); }}
                      aria-expanded={open}
                      aria-label={expand.label(row)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
                    </button>
                  </td>
                )}
                {columns.map((c) => (
                  <td
                    key={c.key}
                    /* THE COLUMN'S OWN NAME ON THE CELL, so a test can ask for the
                       date column rather than for the second child. It was the
                       second child until a disclosure chevron became the first,
                       and three assertions then silently read a cell of
                       chevrons — one of them comparing two pages of them and
                       concluding the pages were identical. Position is not an
                       identity; `data-slot` exists on the primitives for the same
                       reason. */
                    data-col={c.key}
                    /* The headings hold the widths, and a grouped table's are not laid out. */
                    style={group ? { width: c.width } : undefined}
                    className={cn(
                      "border-b border-border px-2 py-3 first:pl-0 last:pr-0",
                      c.align === "right" ? "text-right tnum" : "",
                      c.secondary && "hidden sm:table-cell",
                      /* A two-line cell on a phone, and the amount belongs to its first line. */
                      group && "align-baseline",
                      c.className,
                    )}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
              {open && expand && (
                <tr>
                  <td
                    colSpan={columns.length + 1}
                    className="border-b border-border bg-surface-2 px-4 py-4"
                  >
                    {expand.render(row)}
                  </td>
                </tr>
              )}
              </Fragment>
              );
            })}
          </tbody>

          {hasFooter && sorted.length > 0 && (
            <tfoot>
              <tr className="font-semibold">
                {/* The footer lines up with the disclosure column or it lines up
                    with nothing: every cell after it would be one column left.
                    WRITTEN AS INSURANCE AGAINST A PAIRING NO CALLER HAD, and the
                    pairing has since arrived: import history totals its new-row
                    column and opens each run's warnings. Without this cell the
                    total would have printed under "When". */}
                {expand && <td className="pt-3" />}
                {columns.map((c) => (
                  <td
                    key={c.key}
                    /* THE COLUMN'S NAME HERE TOO, for the reason the body cell
                       above spells out — and one sharper. A lookup by name
                       returns the FIRST match in document order, so a footer
                       assertion that asked for this cell got row one instead:
                       a plausible figure, silently the wrong one. Hit for real
                       by the test checking that a filtered total is not the
                       visible page's sum, which is exactly the comparison the
                       mix-up makes look correct. */
                    data-col={c.key}
                    className={cn(
                      "px-2 pt-3 first:pl-0 last:pr-0",
                      c.align === "right" ? "text-right tnum" : "",
                      c.secondary && "hidden sm:table-cell",
                    )}
                  >
                    {/* Over `sorted`, not `view`: the total describes what the
                        filter selected, which is the only reading that is true. */}
                    {c.total?.(sorted)}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {(server ? server.pageCount > 1 : sorted.length > size) && (
        /* WHERE THE READER IS, THEN HOW TO MOVE. It was "2 / 37" between two arrows and the
           same thing again in rows at the far end. */
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 text-base text-muted-foreground">
          <span className="tnum" data-slot="page-span">
            Showing {(current * perPage + 1).toLocaleString()} to {Math.min((current + 1) * perPage, matched).toLocaleString()} of {matched.toLocaleString()}
          </span>
          <label className="ml-auto flex items-center gap-2">
            Rows
            <select
              value={perPage}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (server) server.onPageSize?.(next); else { setSize(next); setPage(0); }
              }}
              className="min-h-11 rounded-lg border border-border bg-background px-2 py-1 text-base text-foreground"
            >
              {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <div className="flex gap-2">
            <Button variant="outline" aria-label="Previous page" disabled={current === 0}
              onClick={() => goto(Math.max(0, current - 1))}>Previous</Button>
            <Button variant="outline" aria-label="Next page" disabled={current >= pages - 1}
              onClick={() => goto(Math.min(pages - 1, current + 1))}>Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}
