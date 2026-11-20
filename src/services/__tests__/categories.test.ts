import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { OperationNotFound, sessionContext } from "@/services/operation";
import {
  createCategory, MergeBlocked, mergeCategories, MoveRefused, updateCategory,
} from "@/services/categories";

/* ---------------------------------------------------------------------------
   CATEGORIES THROUGH THEIR SERVICE: the three previews are the real Operations
   with `dryRun`, a refusal still carries the figures the table shows, and
   nothing a preview did is left behind.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `cat-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

test("THE RE-PARENT PREVIEW SHOWS THE BUCKET MOVE AND LEAVES THE TREE ALONE", async () => {
  const { scope, ctx } = await fresh();
  const p = await createCategory(ctx, { name: "Home", bucket: "fixed" });
  const k = await createCategory(ctx, { name: "Cleaning", bucket: "variable" });

  const preview = await updateCategory(ctx, { id: k.id, patch: { parentId: p.id } }, { dryRun: true });
  assert.deepEqual([preview.move?.from, preview.move?.to], ["variable", "fixed"]);
  assert.equal((await scope.store.reports.categoryRows()).find((c) => c.id === k.id)?.parentId, null);
  assert.deepEqual((await scope.store.audit.list(10)).map((r) => r.operation).sort(),
    ["createCategory", "createCategory"], "a preview leaves no audit row");

  await updateCategory(ctx, { id: k.id, patch: { parentId: p.id } });
  assert.equal((await scope.store.reports.categoryRows()).find((c) => c.id === k.id)?.bucket, "fixed");
});

test("A REFUSED MOVE AND A BLOCKED MERGE CARRY THE FIGURES THE TABLE SHOWS", async () => {
  const { ctx } = await fresh();
  const p = await createCategory(ctx, { name: "Home", bucket: "fixed" });
  const k = await createCategory(ctx, { name: "Cleaning", bucket: "fixed", parentId: p.id });

  await assert.rejects(
    updateCategory(ctx, { id: k.id, patch: { bucket: "income" } }, { dryRun: true }),
    (e) => e instanceof MoveRefused && /follows Home/.test(e.move.refused ?? ""),
  );
  await assert.rejects(
    mergeCategories(ctx, { fromIds: [p.id], intoId: p.id }, { dryRun: true }),
    (e) => e instanceof MergeBlocked && e.impact.blocked && e.impact.warnings.length > 0,
  );
  await assert.rejects(updateCategory(ctx, { id: "nope", patch: { name: "x" } }), OperationNotFound);
});
