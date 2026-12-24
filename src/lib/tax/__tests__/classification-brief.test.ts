import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JURISDICTIONS } from "../jurisdictions";

/* ---------------------------------------------------------------------------
   A TAX CLASSIFICATION'S BRIEF IS THE PACK'S, NOT THE MODEL TASK'S (#47).

   The German fund types and their statute were written into `lib/ai/tasks.ts`,
   with the values repeated in the task's own enum. A second country's pack
   would have had to edit the AI layer, and a value added to the pack but not to
   the enum would have been one the model could never propose. The pack now
   declares the brief beside its values, and the task asks for exactly the
   values it is handed.
--------------------------------------------------------------------------- */

test("EVERY PACK THAT CLASSIFIES DECLARES A BRIEF NAMING EACH OF ITS VALUES", () => {
  const classifying = JURISDICTIONS.filter((j) => j.forms?.classifications?.length);
  assert.ok(classifying.length > 0, "no pack classifies anything: the test reaches nothing");
  for (const j of classifying) {
    const brief = j.forms!.classificationBrief;
    assert.ok(brief && brief.length > 100, `${j.code} declares classifications and no brief for a model`);
    for (const c of j.forms!.classifications!) {
      assert.match(brief, new RegExp(`\\b${c.value}\\b`), `${j.code}'s brief never describes ${c.value}`);
    }
  }
});

test("THE MODEL TASK NAMES NO COUNTRY'S CLASSIFICATION: no statute, no fund type", () => {
  const src = readFileSync(new URL("../../ai/tasks.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /InvStG|EQUITY_FUND|Aktienfonds/);
});
