import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { adapterFiles, checkAdapters, importsOf, violationsIn, type Repo } from "./import-graph";
import { DIAGNOSTICS, STORAGE_TOOLS } from "../../../scripts/storage-tools";

/* ---------------------------------------------------------------------------
   EVERY DRIVING ADAPTER IMPORTS ONLY SERVICES. ADR-0009, finished by khipu-private#258.

   Without this the first rushed fix goes straight from an action to
   `scope.store`, and "a mutation is never written twice" stops being true with
   nobody noticing — the file still compiles and every test still passes. The
   mechanism and its choices (syntax tree, refuse what cannot be resolved,
   exemptions that must name a real adapter and a reason) are argued in
   `./import-graph.ts`.

   THE GUARD IS TOTAL: it walks adapters by class (server actions, pages and
   layouts, route handlers, API handlers, scripts), so a feature added tomorrow is
   covered with no edit here. The old per-feature list that grew as features moved
   is gone, and with it the failure mode where a new feature was simply never
   listed. The only way out is `ADAPTER_EXEMPT` below or `scripts/storage-tools.ts`,
   each entry with its reason.

   The rest of this file proves the check can fail, in both directions, against a
   pretend repository, then runs it on the real one and asserts it read what it
   claims to.
--------------------------------------------------------------------------- */

/** Adapters allowed to import what the guard refuses, beyond the storage scripts. */
export const ADAPTER_EXEMPT: Readonly<Record<string, string>> = {
  "scripts/_scope.ts":
    "The one place a script names an Actor: it builds `systemCtx` from `@/lib/scope`, so every other script can call an Operation as SYSTEM without touching a scope.",
};

const EXEMPT: Readonly<Record<string, string>> = { ...STORAGE_TOOLS, ...DIAGNOSTICS, ...ADAPTER_EXEMPT };

/* --------------------------- a pretend repository -------------------------- */

const fake = (files: Record<string, string>): Repo => ({
  files: (dir) => Object.keys(files).filter((f) => f.startsWith(`${dir}/`)),
  read: (p) => files[p],
});

const SERVICE = "export const x = 1;";
const ACTION_OK = `
  "use server";
  import { currentScope } from "@/lib/auth/current";
  import { createAccount } from "@/services/accounts";
  import { sessionContext } from "@/services/operation";
  import type { AccountOverview } from "@/lib/accounts";
  import { cn } from "@/lib/utils";
`;
const GOOD: Record<string, string> = {
  "src/services/accounts.ts": SERVICE,
  "src/app/accounts/actions.ts": ACTION_OK,
  "src/app/(dashboard)/sources/(tabs)/page.tsx": `import { getAccountsOverview } from "@/services/accounts";`,
  "src/app/(dashboard)/layout.tsx": `import { getFrame } from "@/services/system";`,
  "src/app/internal/jobs/route.ts": `import { listJobs } from "@/services/jobs";`,
  "src/api/handlers/accounts.ts": `import { listAccounts } from "@/services/accounts";`,
  "scripts/seed.ts": `import { systemCtx } from "./_scope";\nimport { createAccount } from "@/services/accounts";`,
};

test("A CLEAN REPOSITORY PASSES (the control that gives every failure below its meaning)", () => {
  assert.deepEqual(checkAdapters(fake(GOOD), {}), []);
  assert.equal(adapterFiles(fake(GOOD)).length, 6);
});

test("THE PROXY IS AN ADAPTER: it is walked, and the scope and a hand-built context are refused in it", () => {
  const proxy = `import { scopeFor } from "@/lib/scope";\nimport { sessionContext } from "@/services/operation";`;
  const problems = checkAdapters(fake({ ...GOOD, "src/proxy.ts": proxy }), {});
  assert.deepEqual(problems, ["src/proxy.ts: imports @/lib/scope; go through @/services instead"]);
});

/* ------------------------- the import, in every spelling ------------------- */

for (const [name, line] of [
  ["a value import of domain logic", `import { accountImpact } from "@/lib/accounts";`],
  ["a value import of the scope", `import { transact } from "@/lib/scope";`],
  ["the store's port", `import { adapter } from "@/storage";`],
  ["the database", `import { db } from "@/db";`],
  ["a type from the schema", `import type { accounts } from "@/db/schema";`],
  ["a storage package", `import Database from "better-sqlite3";`],
  ["a relative path that lands in lib", `import { accountImpact } from "../../lib/accounts";`],
  ["a re-export", `export { accountImpact } from "@/lib/accounts";`],
  ["a dynamic import", `const m = await import("@/lib/accounts");`],
  ["a require", `const m = require("@/db");`],
  ["a computed dynamic import", `const m = await import(path);`],
  ["an import() in a type position", `type T = typeof import("@/storage");`],
  ["a mixed import with one value member", `import { type A, accountImpact } from "@/lib/accounts";`],
  ["a comment inside the statement hiding the from clause",
    `import {\n // from "@/services/accounts"\n accountImpact,\n} from "@/lib/accounts";`],
] as const) {
  test(`IT FAILS ON ${name.toUpperCase()}`, () => {
    const v = violationsIn("src/app/accounts/actions.ts", `${ACTION_OK}\n${line}\n`);
    assert.ok(v.length >= 1, `not caught: ${line}`);
  });
}

for (const [name, line] of [
  ["a type from lib", `import type { AccountOverview } from "@/lib/accounts";`],
  ["an all-type named import", `import { type A, type B } from "@/lib/accounts";`],
  ["a sibling file", `import { x } from "./helpers";`],
  ["react and next", `import { revalidatePath } from "next/cache"; import { useState } from "react";`],
  ["the views and components it renders", `import { Accounts } from "@/views/Accounts";`],
] as const) {
  test(`AND IT PASSES ${name.toUpperCase()}, so it is a rule and not a ban`, () => {
    assert.deepEqual(violationsIn("src/app/accounts/actions.ts", `${line}\n`), []);
  });
}

test("PROSE ABOUT AN IMPORT IS NOT AN IMPORT", () => {
  const src = `// import { db } from "@/db";\n/* import x from "@/storage" */\nconst s = 'import y from "@/lib/scope"';\n`;
  assert.deepEqual(importsOf(src), []);
});

/* ------------------------------ every adapter class ----------------------- */

const BAD = `import { db } from "@/db";`;
for (const [cls, path] of [
  ["a server action", "src/app/accounts/actions.ts"],
  ["a hyphenated actions file", "src/app/widgets/thing-actions.ts"],
  ["a page", "src/app/(dashboard)/sources/(tabs)/page.tsx"],
  ["a layout", "src/app/(dashboard)/layout.tsx"],
  ["an internal route", "src/app/internal/jobs/route.ts"],
  ["a public route", "src/app/ready/route.ts"],
  ["an API handler", "src/api/handlers/accounts.ts"],
  ["a script", "scripts/seed.ts"],
  /* A folder of modules a script imports is the same driving adapter split into
     files; walking only `scripts/*.ts` let `scripts/demo/` reach past the Service. */
  ["a module in a script's folder", "scripts/demo/load.ts"],
  ["a feature nobody ever listed", "src/app/brand-new/actions.ts"],
] as const) {
  test(`A DIRECT IMPORT IN ${cls.toUpperCase()} FAILS THE GUARD`, () => {
    const problems = checkAdapters(fake({ ...GOOD, [path]: `${GOOD[path] ?? ""}\n${BAD}` }), {});
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.match(problems[0], new RegExp(path.replace(/[()[\]/.]/g, "\\$&")));
  });
}

test("A FILE THAT IS NOT AN ADAPTER IS NOT CHECKED (a view may import what it likes)", () => {
  assert.deepEqual(checkAdapters(fake({ ...GOOD, "src/views/X.tsx": BAD, "src/app/accounts/helper.ts": BAD }), {}), []);
});

/* ------------------------------- the exemptions --------------------------- */

const REASON = "a reason long enough to be a real one";

test("A NAMED EXEMPTION SILENCES ITS FILE, AND ONLY ITS FILE", () => {
  const repo = fake({ ...GOOD, "scripts/seed.ts": BAD, "scripts/other.ts": BAD });
  const problems = checkAdapters(repo, { "scripts/seed.ts": REASON });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /scripts\/other\.ts/);
});

test("AN EXEMPTION CANNOT OUTLIVE ITS FILE, HIDE A NON-ADAPTER, OR LACK A REASON", () => {
  const repo = fake({ ...GOOD, "src/views/X.tsx": BAD });
  assert.match(checkAdapters(repo, { "scripts/gone.ts": REASON }).join("\n"), /does not exist/);
  assert.match(checkAdapters(repo, { "src/views/X.tsx": REASON }).join("\n"), /not an adapter/);
  assert.match(checkAdapters(repo, { "scripts/seed.ts": "because" }).join("\n"), /no real reason/);
});

/* ------------------------------ the real thing ---------------------------- */

const real: Repo = {
  files: (dir) => {
    if (!existsSync(dir)) return [];
    if (statSync(dir).isFile()) return [dir];
    return (readdirSync(dir, { recursive: true }) as string[])
      .map((f) => `${dir}/${f}`).filter((f) => statSync(f).isFile());
  },
  read: (p) => (existsSync(p) && statSync(p).isFile() ? readFileSync(p, "utf8") : undefined),
};

test("EVERY ADAPTER IN THE REPOSITORY IMPORTS ONLY SERVICES", () => {
  assert.deepEqual(checkAdapters(real, EXEMPT), []);
});

test("AND THE CHECK READ THE FILES IT CLAIMS TO, by class and by name", () => {
  const read = adapterFiles(real);
  assert.ok(read.length > 100, `only ${read.length} adapter files found; the walk lost its place`);
  for (const must of [
    "src/app/accounts/actions.ts", "src/app/(dashboard)/sources/(tabs)/page.tsx", "src/app/(dashboard)/layout.tsx",
    "src/app/internal/prices/refresh/route.ts", "src/app/ready/route.ts", "src/app/categories/budget-actions.ts",
    "src/api/handlers/accounts.ts", "scripts/import.ts", "scripts/_scope.ts", "scripts/migrate-data.ts",
    "src/proxy.ts",
  ]) {
    assert.ok(read.includes(must), `${must} was not among the files checked`);
  }
});
