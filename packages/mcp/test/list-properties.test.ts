import assert from "node:assert/strict";
import { test } from "node:test";
import { callApi } from "@/api/__tests__/harness";
import { startMcp, textOf, unfilteredTools } from "./harness";

/* ---------------------------------------------------------------------------
   `list_properties` (khipu-private#272): each property with the loans against it. What is proved:
   a property carries cost and value as separate figures; a loan lands under its
   property and one with no property under `unattached_loans`; nothing is a bare null;
   an empty book is an empty list, said so; a missing Permission is named.
--------------------------------------------------------------------------- */

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

test("A PROPERTY CARRIES ITS COST AND VALUE AS FIGURES, AND ITS LOANS UNDER IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.property.read", "khipu.property.write"] });
  try {
    const p = await callApi("POST", "/api/properties", {
      headers: auth(mcp.token),
      json: { name: "Flat", country_code: "DE", purchase_price: 400000, contract_date: "2025-06-01" },
    });
    assert.equal(p.status, 201);
    const id = (p.body as { id: number }).id;
    const own = await callApi("POST", "/api/loans", {
      headers: auth(mcp.token),
      json: { name: "Mortgage", property_id: id, facility: 300000, annual_rate_pct: 3.5, method: "ANNUITY", term_months: 300, first_payment_on: "2026-01-01" },
    });
    assert.equal(own.status, 201, JSON.stringify(own.body));
    const loose = await callApi("POST", "/api/loans", {
      headers: auth(mcp.token),
      json: { name: "Car loan", facility: 10000, annual_rate_pct: 5, method: "ANNUITY", term_months: 48, first_payment_on: "2026-01-01" },
    });
    assert.equal(loose.status, 201, JSON.stringify(loose.body));

    const r = await mcp.callTool("list_properties");
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as {
      items: Array<{ name: string; at_cost: { value?: { amount: number } }; value: { status: string }; loans: Array<{ name: string }> }>;
      unattached_loans: Array<{ name: string }>;
    };
    assert.equal(s.items.length, 1);
    assert.equal(s.items[0]!.name, "Flat");
    assert.equal(s.items[0]!.at_cost.value?.amount, 400000);
    assert.deepEqual(s.items[0]!.loans.map((x) => x.name), ["Mortgage"]);
    assert.deepEqual(s.unattached_loans.map((x) => x.name), ["Car loan"]);
    assert.ok(!textOf(r).includes("\n"));
    assert.match(textOf(r), /1 propert/);
    assert.match(textOf(r), /2 loans/);
  } finally { await mcp.close(); }
});

test("NO PROPERTIES IS AN EMPTY LIST, SAID SO", async () => {
  const mcp = await startMcp({ permissions: ["khipu.property.read"] });
  try {
    const r = await mcp.callTool("list_properties");
    assert.notEqual(r.isError, true, textOf(r));
    assert.deepEqual((r.structuredContent as { items: unknown[] }).items, []);
    assert.match(textOf(r), /no propert/i);
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE PERMISSION GETS AN ERROR NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read"], tools: unfilteredTools() });
  try {
    const r = await mcp.callTool("list_properties");
    assert.equal(r.isError, true);
    assert.match(textOf(r), /khipu\.property\.read/);
  } finally { await mcp.close(); }
});
