import type { Config } from "drizzle-kit";

/* ---------------------------------------------------------------------------
   drizzle-kit, pointed at the Postgres schema.

   A SECOND CONFIG BECAUSE THERE ARE TWO DIALECTS AND DRIZZLE-KIT TAKES ONE.
   `drizzle.config.ts` names `src/db/schema.ts` and `dialect: "sqlite"`; nothing
   in a single config can describe both, and per ADR-0004 neither schema is
   derived from the other.

   NO `dbCredentials`, AND THAT IS NOT AN OMISSION. `drizzle-kit generate` is
   the only command this config is for — it diffs a schema against a snapshot
   and writes SQL, touching no database. Everything that would need a
   connection is gone from the Postgres path deliberately: `push` is what
   deleted every transaction in the live database, and per ADR-0004
   golang-migrate is the only applier in production. A config carrying a DSN is
   a config somebody can run `push` with.

   `out` IS FOR AN AD-HOC RUN AND NOT FOR THE BASELINE.
   `scripts/migrations-generate.ts` reads `schema` and `dialect` from here — so
   they are declared once — and overrides the output directory, because a
   whole-schema baseline has to be generated into a directory with no prior
   snapshot in it. It points at `drizzle/postgres/` rather than `drizzle/` so
   that `npx drizzle-kit generate --config=drizzle.config.pg.ts`, run by hand,
   cannot write a Postgres snapshot into the SQLite push history that
   `drizzle/meta/` still holds.
--------------------------------------------------------------------------- */
export default {
  schema: "./src/db/schema.pg.ts",
  out: "./drizzle/postgres",
  dialect: "postgresql",
} satisfies Config;
