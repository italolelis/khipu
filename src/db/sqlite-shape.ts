/**
 * What a SQLite database actually is, read back out of it.
 *
 * EXTRACTED FROM `scripts/schema-check.ts` RATHER THAN COPIED, because there
 * are now two questions with the same answer and a third implementation is how
 * they start disagreeing:
 *
 *   - is the real database what `src/db/schema.ts` says?  (`schema:check`)
 *   - is a database built by the migration chain what it says?  (`migrations:check`)
 *
 * That first question exists because `categories.parent_id` was added by
 * `ALTER TABLE ADD COLUMN` — the one column change SQLite makes without
 * rewriting the table, and the one that cannot carry a constraint. The column
 * landed; its foreign key did not, and nothing caught it for an entire feature
 * because the unit tests build their database from the schema and therefore HAD
 * the foreign key. Fifteen hundred tests passing against a shape production did
 * not have.
 *
 * So the comparison includes foreign keys WITH THEIR ACTIONS. A check that
 * compared only column names would have called that bug a match.
 */
import Database from "better-sqlite3";

/**
 * The same index written two ways, reduced to one.
 *
 * drizzle emits `(user_id,category_id)` and SQLite reports back what was
 * actually run, which may have a space after the comma. Comparing the raw text
 * reported every such index as both missing and extra — noise that trains a
 * reader to skim past the line that matters.
 */
export const normalise = (sql: string) => sql
  .replace(/`/g, "")
  .replace(/\s+/g, " ")
  .replace(/\s*([(),])\s*/g, "$1")
  .trim()
  .toLowerCase();

export type TableShape = {
  columns: string[];
  indexes: string[];
  foreignKeys: string[];
};

export function shapeOf(path: string): Map<string, TableShape> {
  const db = new Database(path, { readonly: true });
  const out = new Map<string, TableShape>();

  const tables = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  ).all() as Array<{ name: string }>).map((r) => r.name);

  for (const t of tables) {
    const columns = (db.prepare(`PRAGMA table_info(${t})`).all() as Array<{
      name: string; type: string; notnull: number;
    }>).map((c) => `${c.name} ${c.type}${c.notnull ? " NOT NULL" : ""}`).sort();

    /* Named indexes only. SQLite invents `sqlite_autoindex_*` for primary keys
       and unique columns, and their numbering shifts when a table is rebuilt —
       so comparing them reports churn rather than drift. */
    const indexes = (db.prepare(
      `SELECT name, sql FROM sqlite_master
        WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL`,
    ).all(t) as Array<{ name: string; sql: string }>)
      .map((i) => `${i.name}: ${normalise(i.sql)}`)
      .sort();

    const foreignKeys = (db.prepare(`PRAGMA foreign_key_list(${t})`).all() as Array<{
      from: string; table: string; to: string; on_delete: string; on_update: string;
    }>).map((f) =>
      `${f.from} -> ${f.table}.${f.to} ON DELETE ${f.on_delete} ON UPDATE ${f.on_update}`,
    ).sort();

    out.set(t, { columns, indexes, foreignKeys });
  }

  db.close();
  return out;
}

export type ShapeDifference = {
  table: string;
  /** `missing` is in `want` and not in `have`; `extra` is the reverse. */
  kind: "missing" | "extra";
  what: "table" | "column" | "index" | "fk";
  detail: string;
};

/**
 * Everything one shape has that the other does not, in both directions.
 *
 * BOTH DIRECTIONS ARE REPORTED AND NEITHER IS COUNTED HERE. The two callers
 * disagree about what an extra object means and they are both right:
 * `schema:check` reads a real database that people have touched by hand, where
 * an extra index is usually a leftover worth seeing and not a failure;
 * `migrations:check` reads a database the chain built seconds earlier, where an
 * extra anything means the chain and the declaration disagree. So the policy
 * lives at the call site and this function only observes.
 */
export function diffShapes(
  want: Map<string, TableShape>,
  have: Map<string, TableShape>,
): ShapeDifference[] {
  const out: ShapeDifference[] = [];

  for (const [table, expected] of [...want.entries()].sort()) {
    const actual = have.get(table);
    if (!actual) {
      out.push({ table, kind: "missing", what: "table", detail: "table is missing entirely" });
      continue;
    }

    const compare = (what: ShapeDifference["what"], a: string[], b: string[]) => {
      for (const x of a) if (!b.includes(x)) out.push({ table, kind: "missing", what, detail: x });
      for (const x of b) if (!a.includes(x)) out.push({ table, kind: "extra", what, detail: x });
    };
    compare("column", expected.columns, actual.columns);
    compare("index", expected.indexes, actual.indexes);
    compare("fk", expected.foreignKeys, actual.foreignKeys);
  }

  for (const table of [...have.keys()].sort()) {
    if (!want.has(table)) {
      out.push({ table, kind: "extra", what: "table", detail: "not in the schema at all" });
    }
  }

  return out;
}

/**
 * Differences per table, in table order.
 *
 * Exported because both callers need it and both had written it out: a
 * `Map`-of-lists loop in `schema-check.ts` and an identical one in
 * `migrations-check.ts`, in the module that was extracted to stop exactly
 * that.
 */
export function groupByTable(
  differences: ShapeDifference[],
): Array<[string, ShapeDifference[]]> {
  const byTable = new Map<string, ShapeDifference[]>();
  for (const d of differences) {
    const list = byTable.get(d.table) ?? [];
    list.push(d);
    byTable.set(d.table, list);
  }
  return [...byTable.entries()].sort();
}

/** The house format: `✗` for what is missing, `?` for what is merely extra. */
export function formatShapeDifferences(differences: ShapeDifference[]): string {
  const lines: string[] = [];
  for (const [table, list] of groupByTable(differences)) {
    lines.push(`  ${table}`);
    /* Missing first within a table, because that is the half that fails. */
    for (const d of [...list].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "missing" ? -1 : 1))) {
      lines.push(d.what === "table"
        ? `    ${d.kind === "missing" ? "✗" : "?"} ${d.detail}`
        : `    ${d.kind === "missing" ? `✗ missing ${d.what}` : `? extra ${d.what}  `}  ${d.detail}`);
    }
  }
  return lines.join("\n");
}
