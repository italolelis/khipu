import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/* ---------------------------------------------------------------------------
   NO AGGREGATOR CODE PERSISTS ANYTHING (#80, ADR-0016 § The port). The importer
   is the one place that writes rows, so the port's implementations may not reach
   a database, the store, the importer, the credential helpers or a Service. A
   type from `@/domain` is fine: it is a shape, not a connection.

   Read from the SOURCE, so a new file under `src/lib/aggregators/` is covered
   with no list to edit. Tests and their helpers are not production code and are
   skipped. The walk asserts its own reach first, so a broken walk cannot pass by
   finding nothing.
--------------------------------------------------------------------------- */

const ROOT = join(process.cwd(), "src/lib/aggregators");

const FORBIDDEN: Array<[RegExp, string]> = [
  [/^@\/db(\/|$)/, "the database"],
  [/^@\/storage(\/|$)/, "a storage adapter"],
  [/^@\/lib\/scope$/, "the scope, and through it the store"],
  [/^@\/lib\/sources\/(importer|credentials|run)$/, "the importer or the credential store"],
  [/^@\/services(\/|$)/, "a Service"],
  [/^(better-sqlite3|pg|drizzle-orm)(\/|$)/, "a database driver"],
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "__tests__" ? [] : files(p);
    return /\.tsx?$/.test(name) ? [p] : [];
  });
}

/** Every `import … from "x"` and `export … from "x"`, with whether it is type-only. */
function imports(src: string): Array<{ spec: string; typeOnly: boolean }> {
  const out: Array<{ spec: string; typeOnly: boolean }> = [];
  for (const m of src.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\sfrom\s+["']([^"']+)["']/gms)) {
    out.push({ spec: m[3], typeOnly: !!m[2] });
  }
  for (const m of src.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) out.push({ spec: m[1], typeOnly: false });
  return out;
}

test("THE WALK REACHES THE PORT, IDENTITY, THE REGISTRY AND ENABLE BANKING", () => {
  const seen = files(ROOT).map((f) => relative(ROOT, f));
  for (const f of ["types.ts", "identity.ts", "registry.ts", "enablebanking/aggregator.ts", "enablebanking/client.ts"]) {
    assert.ok(seen.includes(f), `the walk missed ${f}`);
  }
  const reg = imports(readFileSync(join(ROOT, "registry.ts"), "utf8"));
  assert.ok(reg.some((i) => i.spec === "@/domain/aggregator" && i.typeOnly), "the import reader missed a type-only import");
});

test("NOTHING UNDER src/lib/aggregators REACHES STORAGE, THE IMPORTER OR A SERVICE", () => {
  const found: string[] = [];
  for (const f of files(ROOT)) {
    for (const { spec, typeOnly } of imports(readFileSync(f, "utf8"))) {
      if (typeOnly) continue;
      const hit = FORBIDDEN.find(([re]) => re.test(spec));
      if (hit) found.push(`${relative(ROOT, f)} imports ${spec} (${hit[1]})`);
    }
  }
  assert.deepEqual(found, []);
});
