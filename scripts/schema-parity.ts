#!/usr/bin/env tsx
/**
 * What `src/db/schema.ts` says, against what `src/db/schema.pg.ts` says.
 *
 *   npm run schema:parity
 *
 * WHY THIS EXISTS AND WHY IT IS NOT THE CHECK THAT PROTECTS ANYTHING. The
 * blocking version of this comparison is `src/db/__tests__/schema-parity.test.ts`,
 * which CI already runs as part of `npm run test:unit` — a check somebody has
 * to remember to run is not a check, and this is that. It exists because the
 * failure mode of the test is a thirty-line assertion message inside a test
 * runner's output, and somebody mid-transliteration wants to read the
 * differences directly, without the rest of the suite in the way.
 *
 * IT IS DELIBERATELY A SEPARATE COMMAND FROM `npm run schema:check`, which asks
 * a different question about a different thing: "is the real database what the
 * schema says", which needs the real database, takes a `drizzle-kit push`
 * against a throwaway copy to answer, and exists because a foreign key once
 * silently failed to land. This one compares two declarations and touches no
 * database at all — no Postgres process, no SQLite file, no network. Folding it
 * into `schema:check` would mean a reader with no `data/khipu.db` to hand could
 * not run it, which is most readers and all of CI.
 *
 * Output follows `scripts/schema-check.ts`: one heading per table, `✗` per
 * finding, and a non-zero exit when there is one. There is no `?` tier here —
 * parity is symmetric, so an extra column on either side is a failure and not
 * a remark. See the header of `src/db/schema-parity.ts`.
 */
import { compareSchemas, formatDifferences } from "../src/db/schema-parity";
import * as pgSchema from "../src/db/schema.pg";
import * as sqliteSchema from "../src/db/schema";

const differences = compareSchemas(sqliteSchema, pgSchema);

console.log("src/db/schema.ts vs src/db/schema.pg.ts\n");

if (differences.length === 0) {
  console.log("  everything matches.");
} else {
  console.log(formatDifferences(differences));
  console.log(
    `\n${differences.length} difference${differences.length === 1 ? "" : "s"}. `
    + "Nothing derives one schema from the other, so a column added to one and "
    + "forgotten in the other fails here or it fails in production.",
  );
}

process.exit(differences.length === 0 ? 0 : 1);
