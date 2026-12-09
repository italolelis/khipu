import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { OPEN, withTestPack } from "@/services/__tests__/tax-test-pack";
import { startMcp, textOf, unfilteredTools } from "./harness";

/* ---------------------------------------------------------------------------
   `get_tax_pack` (#46). What is proved: a country with no forms says so in the
   page's own words and lists no forms; with no year the tool opens the year being
   prepared; the summary counts lines and states no money; a missing Permission is
   named.
--------------------------------------------------------------------------- */

withTestPack();

async function owner(residence: string) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `mcp-tax-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence });
  return scope;
}

test("A COUNTRY WITH NO FORMS SAYS SO, AND NO OTHER COUNTRY'S FORMS STAND IN", async () => {
  const mcp = await startMcp({ permissions: ["khipu.tax.read"], scope: await owner("PT") });
  try {
    const r = await mcp.callTool("get_tax_pack", { year: OPEN });
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { forms: unknown[]; unavailable?: { reason: string } };
    assert.deepEqual(s.forms, []);
    assert.equal(s.unavailable?.reason, "No tax forms for Portugal yet");
    assert.match(textOf(r), /No tax forms for Portugal yet/);
  } finally { await mcp.close(); }
});

test("WITH NO YEAR IT OPENS THE YEAR BEING PREPARED, AND THE SUMMARY STATES NO MONEY", async () => {
  const mcp = await startMcp({ permissions: ["khipu.tax.read"], scope: await owner("ZZ") });
  try {
    const r = await mcp.callTool("get_tax_pack", {});
    assert.notEqual(r.isError, true, textOf(r));
    const s = r.structuredContent as { year: number; forms: Array<{ lines: Array<{ key: string }> }> };
    assert.equal(s.year, OPEN);
    assert.deepEqual(s.forms[0]!.lines.map((l) => l.key), ["a-known", "a-withheld", "a-year-end"]);
    assert.match(textOf(r), /0 of 3 lines entered/);
    assert.match(textOf(r), /1 needs the owner/);
    assert.doesNotMatch(textOf(r), /€|EUR|\d+\.\d\d/);
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE PERMISSION GETS AN ERROR NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.portfolio.read"], tools: unfilteredTools() });
  try {
    const r = await mcp.callTool("get_tax_pack", { year: OPEN });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /khipu\.tax\.read/);
  } finally { await mcp.close(); }
});
