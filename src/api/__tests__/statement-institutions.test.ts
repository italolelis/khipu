import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { ADAPTERS } from "@/lib/sources/registry";
import type { SourceAdapter } from "@/lib/sources/types";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   WHICH STATEMENTS CAN BE IMPORTED (#196), so an app shows what works before an
   upload fails. The list is the adapter registry read back; the expected entries
   below are written out by hand, because a list derived the way the code derives
   it could never disagree with it.
--------------------------------------------------------------------------- */

type Institution = { id: string; name: string; country?: string; formats: string[] };

async function headers(permissions: Permission[]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `inst-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "app", permissions });
  return { authorization: `Bearer ${t.secret}` };
}

async function list() {
  const r = await callApi("GET", "/api/statement-institutions", { headers: await headers(["khipu.imports.read"]) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return (r.body as { items: Institution[] }).items;
}

test("EVERY FILE ADAPTER, WITH ITS COUNTRY AND FORMATS; NO API SOURCE", async () => {
  const by = new Map((await list()).map((i) => [i.id, i]));
  assert.deepEqual([...by.keys()].sort(), [
    "amex", "bunq-crypto", "degiro", "ing", "khipu-pension", "n26", "nubank", "traderepublic", "wise",
  ]);
  assert.deepEqual(by.get("ing"), { id: "ing", name: "ING (DE)", country: "DE", formats: ["CSV"] });
  assert.deepEqual(by.get("nubank"), { id: "nubank", name: "Nubank (BR)", country: "BR", formats: ["CSV", "OFX"] });
});

test("KHIPU'S OWN TEMPLATE NAMES NO COUNTRY RATHER THAN A GUESSED ONE", async () => {
  const own = (await list()).find((i) => i.id === "khipu-pension")!;
  assert.equal("country" in own, false);
});

test("ADDING AN ADAPTER ADDS AN ENTRY WITH NO OTHER CHANGE", async () => {
  const stub: SourceAdapter = {
    id: `stub-${randomUUID().slice(0, 8)}`, name: "Stub Bank", kind: "csv", category: "bank",
    country: "PT", formats: ["ofx"],
    capabilities: {} as SourceAdapter["capabilities"], description: "A stub", setupHint: "",
    parse: async () => ({ accounts: [], transactions: [], holdings: [], warnings: [] }),
  };
  ADAPTERS.push(stub);
  try {
    assert.deepEqual((await list()).find((i) => i.id === stub.id),
      { id: stub.id, name: "Stub Bank", country: "PT", formats: ["OFX"] });
  } finally {
    ADAPTERS.pop();
  }
});

test("IT NEEDS khipu.imports.read", async () => {
  const r = await callApi("GET", "/api/statement-institutions", { headers: await headers(["khipu.jobs.read"]) });
  assert.equal(r.status, 403);
});
