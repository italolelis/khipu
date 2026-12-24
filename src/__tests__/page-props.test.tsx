/* ---------------------------------------------------------------------------
   WHAT A ROUTE HANDS ITS CLIENT COMPONENT (#138). Every field of a prop is
   serialised into the page whether or not the component reads it, so two pages
   were mostly data nobody rendered.

   ASSERTED ON THE VALUES, NOT THE TYPES: `Pick` on a prop accepts a wider object
   and still sends all of it. The Services are stubbed with exactly such a wider
   answer, and the element the server page returns is inspected.
--------------------------------------------------------------------------- */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Children, isValidElement, type ElementType, type ReactElement, type ReactNode } from "react";
import { mockNavigation } from "@/views/__tests__/render";

/* `mock.module`'s options key is renamed between Node versions; see `wrapped-share-route.test.ts`. */
const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const asExports = (e: object) => ({ [EXPORTS_KEY]: e }) as unknown as Parameters<typeof mock.module>[1];

mockNavigation("/portfolio/months");

const byMonth = [{ year: 2025, months: [], total: 4 }];
const performance = {
  byMonth, tradesWithheld: "a trade has no rate", points: [{ date: "2025-01-02" }], benchmark: { label: "Index" },
};
const pack = { kind: "PACK", year: 2025, documents: [], forms: [{ key: "A" }], country: "XX" };

/* Each stub keeps the rest of its module, which the views' server actions import. */
const stub = async (path: string, over: object) =>
  mock.module(path, asExports({ ...(await import(path) as object), ...over }));

mock.module("@/lib/auth/current", asExports({ currentScope: async () => ({}) }));
await stub("@/services/portfolio", { getPortfolioPage: async () => ({ data: {}, performance }) });
await stub("@/services/tax", { getTaxPack: async () => pack });

const { default: MonthsPage } = await import("@/app/(dashboard)/portfolio/(tabs)/months/page");
const { Portfolio } = await import("@/views/Portfolio");
const { TaxReading } = await import("@/components/tax/TaxReading");
const { TaxDocuments } = await import("@/views/TaxDocuments");

/** The props of the one `type` element in what a server component returned. */
function propsOf(tree: ReactNode, type: ElementType): Record<string, unknown> {
  const find = (node: ReactNode): ReactElement | undefined => {
    if (Array.isArray(node)) return node.map(find).find(Boolean);
    if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
    return node.type === type ? node : find(Children.toArray(node.props.children));
  };
  const el = find(tree);
  assert.ok(el, "the client component was not rendered");
  return el.props as Record<string, unknown>;
}

test("PORTFOLIO BY MONTH SENDS THE MATRIX AND THE REASON, NOT THE DAILY SERIES", async () => {
  const props = propsOf(await MonthsPage({ searchParams: Promise.resolve({}) }), Portfolio);
  assert.deepEqual(props.performance, { byMonth, tradesWithheld: "a trade has no rate" });
});

test("THE TAX DOCUMENTS READING SENDS THE YEAR AND ITS DOCUMENTS, NOT THE PACK", async () => {
  const props = propsOf(await TaxReading({ year: "2025", reading: "documents" }), TaxDocuments);
  assert.deepEqual(props.pack, { year: 2025, documents: [] });
});
