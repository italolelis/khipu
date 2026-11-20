import { createCategory, listCategories, setParent, upsertCategoryByName } from "@/lib/categories";
import type { Scope } from "@/lib/scope";
import { validateStructure, type CheckedStructure } from "@/lib/ai/validate";

/* ---------------------------------------------------------------------------
   Structure the model proposed: what it would do, and doing it.

   TWO FUNCTIONS BECAUSE THERE ARE TWO STEPS, and the split is the acceptance
   criterion rather than a style. `checkStructure` reads and writes nothing, so
   the reader can be shown a Parent category, the Categories that would move
   under it and the Bucket they all already share, and then close the panel with
   the database exactly as they found it. Declining is therefore not a code path
   at all: it is the second call not happening, which is the only version of
   declining that cannot itself go wrong.

   WHY A MODEL IS ALLOWED TO PROPOSE THIS AT ALL. AGENTS.md § Non-negotiables
   draws the line at ASSIGNMENT, not at categories: a Category the model puts on
   a Transaction produces an aggregate nobody can reproduce or audit. A grouping
   assigns nothing — no Transaction changes Category — so that argument does not
   reach it. What a grouping can change is a Bucket, since a Subcategory
   inherits its parent's, and that would restate every past month.
   `validateStructure` refuses exactly that, and `structure` tests count the
   transactions per Bucket before and after to hold it down.

   THE PICK CARRIES NAMES, NEVER IDS AND NEVER A BUCKET. Whatever comes back
   from the browser is re-resolved against the tree as it is at that moment and
   put through the same validator, so a page left open while the categories
   screen was used in another tab cannot post a grouping that is no longer
   legal. It is also why `refused` is returned rather than thrown: three picks
   arriving of which one has gone stale should apply the two that are still
   good and say what happened to the third.

   EVERY WRITE GOES THROUGH THE SAFE HELPERS. `upsertCategoryByName` never edits
   what it finds — its predecessor conflict-updated `bucket` with a value the
   MODEL chose, silently re-bucketing an existing Category's whole history —
   and `createCategory` and `setParent` are the two that keep a Subcategory's
   copy of its parent's Bucket in step. Nothing here writes `categories`
   directly, which is the point.
--------------------------------------------------------------------------- */

/** What the model returns, and what the browser sends back to accept. */
export type StructurePick = { parent: string; children: string[] };

/**
 * What these proposals would do, against the tree as it is now. Reads only.
 *
 * `transactions` comes along on each row so the preview can say how much
 * history a move touches — which is a fact about the reader's data, not an
 * argument, and is the difference between "Coffee moves" and "Coffee, and the
 * 128 transactions filed under it, move".
 */
export async function checkStructure(
  scope: Scope,
  proposals: Array<{
    parent: string;
    children: string[];
    confidence: "high" | "medium" | "low";
    reasoning: string;
  }>,
): Promise<{ checked: CheckedStructure[]; flags: string[] }> {
  return validateStructure(proposals, await listCategories(scope));
}

/**
 * Apply what the reader accepted.
 *
 * ONE TRANSACTION FOR THE WHOLE BATCH. A parent created and its children left
 * behind is a Category the reader never asked for sitting empty at the top of
 * their list, and the failure that produces it — a child that turned illegal
 * between the two writes — is exactly the one the re-check exists to catch.
 */
export async function applyStructure(
  scope: Scope, picks: StructurePick[],
): Promise<{ created: number; moved: number; refused: string[] }> {
  /* Confidence and reasoning are the model's words FOR THE READER and play no
     part in what is written, so they are filled in here rather than accepted
     back from a form post that could say anything. */
  const { checked, flags } = validateStructure(
    picks.map((p) => ({ ...p, confidence: "low" as const, reasoning: "" })),
    await listCategories(scope),
  );

  let created = 0, moved = 0;
  if (checked.length) {
    /* THE SCOPE IS RE-BOUND TO THE TRANSACTION'S STORE, which is how the three
       category functions below join it without taking a repository set as an
       argument. They take a `Scope`, and a `Scope` is exactly `{ userId, db,
       store, shared }` — so swapping `store` for the transactional one is the
       whole of it, and every read and write they make lands inside.

       THE READS INSIDE ARE THE POINT, AND THEY ARE WHY THE PORT'S `transaction`
       HAD TO CARRY THE READ SIDE TOO. `setParent` re-derives the tree to
       validate the move and `createCategory` re-reads it to check for a name
       clash — both after `upsertCategoryByName` may have created the parent in
       this same callback. On a second connection those reads would not see it,
       and the model's grouping would silently do nothing on Postgres with SQLite
       green. `src/storage/postgres/reporting.ts` § ClientRunner is where that is
       arranged.

       `db` IS CARRIED THROUGH UNCHANGED AND IS NOT PART OF THIS UNIT OF WORK.
       Nothing below touches it; it is on the scope until khipu-private#149 deletes it. */
    await scope.store.transaction(async (tx) => {
      const inTx: Scope = { ...scope, store: tx };

      for (const c of checked) {
        /* `upsertCategoryByName` for the parent rather than `createCategory`
           because two accepted proposals can name the same new parent, and the
           second must find the first rather than throw. The bucket handed over
           is the DERIVED one — the Bucket its named children already share —
           and the upsert will not write it over an existing row anyway. */
        const parentId = c.parent.id
          ?? (await upsertCategoryByName(inTx, c.parent.name, c.bucket)).id;
        if (!c.parent.id) created++;

        for (const m of c.moving) {
          /* `setParent` re-derives the bucket from the parent and refuses an
             illegal move itself. Both are already true here; going through it
             anyway means there is one place that knows how to write a parent. */
          await setParent(inTx, m.id, parentId);
          moved++;
        }
        for (const name of c.creating) {
          await createCategory(inTx, name, c.bucket, parentId);
          created++;
        }
      }
    });
  }

  return { created, moved, refused: flags };
}
